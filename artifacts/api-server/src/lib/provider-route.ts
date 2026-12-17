import { isIP } from "node:net";
import { gatewayDestination, serverGatewayHosts } from "./gateway-ip";
import {
  approvedForGateway,
  gatewaySchema,
  stateSchema,
  type Gateway,
  type State,
} from "@workspace/api-zod/studio";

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

// Keep the existing server syntax, including bare hosts for HTTPS/443.
function serverDestination(url: URL) {
  return url.protocol === "http:" && !url.port ? url.host + ":80" : url.host;
}

function ipDestination(url: URL) {
  return gatewayDestination(
    url.hostname,
    Number(url.port || (url.protocol === "https:" ? 443 : 80)),
  );
}

export function requiredGatewayIps(g: Gateway) {
  const configured = serverGatewayHosts();
  return endpoints(g).flatMap((url) => {
    if (configured.has(serverDestination(url))) return [];
    const key = ipDestination(url);
    return key ? [key] : [];
  });
}

export function verifyHost(g: Gateway, approved?: ReadonlySet<string>) {
  const urls = endpoints(g);
  const allowed = serverGatewayHosts();
  for (const url of urls) {
    const destination = serverDestination(url);
    if (allowed.has(destination)) continue;
    const ip = ipDestination(url);
    if (ip && approved?.has(ip)) continue;
    throw new GatewayError(
      ip
        ? "Add " +
            ip +
            " to Admin → Gateway IP whitelist before enabling this route."
        : "Allow " + destination + " on the server before enabling this route.",
    );
  }
  return urls;
}

// Only the administrator can update a client label and assigned SID. The
// gateway credentials and provider connection settings are left untouched.
export function assignGatewaySender(
  routes: Gateway[],
  state: State,
  input: {
    id: string;
    clientLabel: string;
    sender: string;
    confirmApproved?: boolean;
  },
) {
  const gateway = routes.find((g) => g.id !== "test" && g.id === input?.id);
  if (!gateway)
    throw new GatewayError("Choose a gateway assigned to this client.");
  if (typeof input.sender !== "string")
    throw new GatewayError("Choose a Sender ID or aggregator default.");
  const sender = input.sender.trim();
  const clientLabel = gatewaySchema.shape.clientLabel.parse(input.clientLabel);
  const label = clientLabel || `Gateway ${gateway.priority}`;
  if (
    routes.some(
      (other) =>
        other.id !== "test" &&
        other.id !== gateway.id &&
        (other.clientLabel || `Gateway ${other.priority}`).toLowerCase() ===
          label.toLowerCase(),
    )
  )
    throw new GatewayError("Choose a different client gateway name.");
  const today = new Date().toLocaleDateString("sv-SE", {
    timeZone: state.timezone,
  });
  // Each route has its own approval. A global approval also covers this route.
  const existing = state.senders.find(
    (s) => s.name === sender && (!s.gateway || s.gateway === gateway.id),
  );
  let senders = state.senders;
  if (sender && existing && !approvedForGateway(existing, gateway, today))
    throw new GatewayError(
      "This SID needs current approval for this gateway. Check Manage Sender IDs.",
    );
  if (sender && !existing) {
    if (input.confirmApproved !== true)
      throw new GatewayError(
        "Confirm aggregator approval before assigning a new SID.",
      );
    senders = stateSchema.shape.senders.parse([
      ...state.senders,
      {
        name: sender,
        gateway: gateway.id,
        status: "Approved",
        countries: gateway.countries,
        expiry: "",
        notes: "",
        reference: "",
      },
    ]);
  }
  return {
    gateway: gatewaySchema.parse({ ...gateway, sender, clientLabel }),
    senders,
  };
}

// The operator enters connection details only. The client's retail price is
// stored on the account and never derived from the supplier route.
export function providerRoute(
  input: unknown,
  routes: Gateway[],
  sandboxOnly: boolean,
  approved?: ReadonlySet<string>,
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
    clientLabel: previous?.clientLabel,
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
  if (g.enabled) verifyHost(g, approved);
  return g;
}
