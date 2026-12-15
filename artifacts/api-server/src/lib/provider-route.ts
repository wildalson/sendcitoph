import { isIP } from "node:net";
import { gatewaySchema, type Gateway } from "@workspace/api-zod/studio";

export class GatewayError extends Error {}

const settings = gatewaySchema.pick({
  id: true,
  protocol: true,
  host: true,
  port: true,
  enabled: true,
  smppTls: true,
});

type Address = Pick<Gateway, "protocol" | "host" | "port">;

function endpoint(g: Address, primary?: URL) {
  if (g.protocol === "HTTPS" || g.protocol === "HTTP") {
    const scheme = g.protocol.toLowerCase() + ":";
    const full = g.host.includes("://");
    const url = URL.parse(full ? g.host : scheme + "//" + g.host);
    if (
      !url ||
      url.protocol !== scheme ||
      !url.hostname ||
      /[\\\s?#@]/.test(g.host) ||
      g.host.startsWith("/") ||
      (full && !/^https?:\/\/[^/]/i.test(g.host)) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new GatewayError(
        "Enter " +
          g.protocol +
          " hosts or URLs without credentials, queries or fragments.",
      );
    }
    // A bare IP or hostname shares the primary URL's port and submission path.
    if (primary && !full && !g.host.includes("/")) {
      if (!/:\d+$/.test(g.host)) url.port = primary.port;
      url.pathname = primary.pathname;
    }
    return url;
  }
  if (g.protocol !== "SMPP") {
    throw new GatewayError("Choose SMPP, HTTPS or HTTP.");
  }
  const url = URL.parse("smpp://" + g.host + ":" + g.port);
  if (
    !url ||
    !g.host ||
    url.hostname !== g.host ||
    url.port !== String(g.port) ||
    !/^(?:[\w.-]+|\[[a-f\d:]+\])$/i.test(g.host) ||
    g.host.includes("..") ||
    g.host.startsWith(".") ||
    (/^[\d.]+$/.test(g.host) && isIP(g.host) !== 4)
  ) {
    throw new GatewayError(
      "Enter an SMPP hostname or IP address. Enter the port separately.",
    );
  }
  return url;
}

function endpoints(g: Address) {
  const urls: URL[] = [];
  for (const item of g.host.split(",")) {
    const host = item.trim();
    if (!host) throw new GatewayError("Enter one host between each comma.");
    const url = endpoint({ ...g, host }, urls[0]);
    if (
      urls.some((prior) => prior.host.toLowerCase() === url.host.toLowerCase())
    )
      throw new GatewayError("Enter each gateway host only once.");
    urls.push(url);
  }
  return urls;
}

export function verifyHost(g: Gateway) {
  const urls = endpoints(g);
  const allowed = new Set(
    (process.env.ORBIT_GATEWAY_HOSTS || "").split(",").map((s) => s.trim()),
  );
  for (const url of urls) {
    // A bare allowlist entry already means HTTPS on 443. It must never
    // authorize an unencrypted request to the same host on port 80.
    const destination =
      url.protocol === "http:" && !url.port ? url.host + ":80" : url.host;
    if (!allowed.has(destination))
      throw new GatewayError(
        "Allow " + destination + " on the server before enabling this route.",
      );
  }
  return urls;
}

// The operator enters connection details only. The client's retail price is
// stored on the account and never derived from the supplier route.
export function providerRoute(
  input: unknown,
  routes: Gateway[],
  sandboxOnly: boolean,
): Gateway {
  if (!input || typeof input !== "object")
    throw new GatewayError("Enter gateway settings.");
  const values = settings.parse({
    enabled: true,
    ...input,
    ...("protocol" in input && input.protocol !== "SMPP"
      ? { port: input.protocol === "HTTP" ? 80 : 443 }
      : {}),
  });
  values.host = values.host
    .split(",")
    .map((value) => value.trim())
    .join(",");
  const urls = endpoints(values);
  const url = urls[0];
  const previous = routes.find((row) => row.id === values.id);
  const sameEndpoint =
    previous &&
    previous.protocol === values.protocol &&
    previous.host === values.host &&
    (values.protocol !== "SMPP" || previous.port === values.port);
  const g = gatewaySchema.parse({
    ...values,
    port: Number(url.port || values.port),
    name: sameEndpoint
      ? previous.name
      : url.host + (urls.length > 1 ? " (+" + (urls.length - 1) + ")" : ""),
    countries: previous?.countries ?? "PH",
    priority:
      previous?.priority ??
      routes.reduce(
        (last, route) =>
          route.id === "test" ? last : Math.max(last, route.priority),
        0,
      ) + 1,
    sender: sameEndpoint ? previous.sender : "",
    rate: sameEndpoint ? previous.rate : 0,
    smppTls:
      values.protocol === "SMPP"
        ? (values.smppTls ??
          (sameEndpoint ? (previous.smppTls ?? false) : true))
        : undefined,
    enabled: !sandboxOnly && values.enabled,
  });
  // Preview saves are always paused. Live activation and every submission
  // independently require the exact server-approved destination.
  if (g.enabled) verifyHost(g);
  return g;
}
