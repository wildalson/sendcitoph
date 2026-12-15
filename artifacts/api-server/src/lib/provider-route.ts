import { gatewaySchema, type Gateway } from "@workspace/api-zod/studio";

export class GatewayError extends Error {}

const settings = gatewaySchema.pick({
  id: true,
  protocol: true,
  host: true,
  port: true,
  enabled: true,
});

function endpoint(g: Pick<Gateway, "protocol" | "host" | "port">) {
  if (g.protocol === "HTTPS") {
    const url = URL.parse(g.host);
    if (
      !/^https:\/\//i.test(g.host) ||
      !url ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new GatewayError(
        "Enter a full HTTPS URL, or choose SMPP for a host and port.",
      );
    }
    return url;
  }
  if (g.protocol !== "SMPP") {
    throw new GatewayError("Choose SMPP or HTTPS.");
  }
  const url = URL.parse("smpp://" + g.host + ":" + g.port);
  if (
    !url ||
    !g.host ||
    url.hostname !== g.host ||
    url.port !== String(g.port) ||
    /[\s%\\/?#@]/.test(g.host)
  ) {
    throw new GatewayError(
      "Enter an SMPP hostname or IP address. Enter the port separately.",
    );
  }
  return url;
}

export function verifyHost(g: Gateway) {
  const url = endpoint(g);
  if (!(process.env.ORBIT_GATEWAY_HOSTS || "").split(",").includes(url.host)) {
    throw new GatewayError(
      "Allow this gateway host and port on the server before enabling it.",
    );
  }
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
    ...("protocol" in input && input.protocol === "HTTPS" ? { port: 443 } : {}),
  });
  values.host = values.host.trim();
  const url = endpoint(values);
  const previous = routes.find((row) => row.id === values.id);
  const sameEndpoint =
    previous &&
    previous.protocol === values.protocol &&
    previous.host === values.host &&
    (values.protocol === "HTTPS" || previous.port === values.port);
  const g = gatewaySchema.parse({
    ...values,
    port: values.protocol === "HTTPS" ? Number(url.port || 443) : values.port,
    name: sameEndpoint ? previous.name : url.host,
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
        ? sameEndpoint
          ? (previous.smppTls ?? false)
          : true
        : undefined,
    enabled: !sandboxOnly && values.enabled,
  });
  // Preview saves are always paused. Live activation and every submission
  // independently require the exact server-approved destination.
  if (g.enabled) verifyHost(g);
  return g;
}
