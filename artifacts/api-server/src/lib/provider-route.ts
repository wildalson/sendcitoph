import { isIP } from "node:net";
import {
  approvedForGateway,
  gatewaySchema,
  stateSchema,
  type Gateway,
  type State,
} from "@workspace/api-zod/studio";

import {
  GatewayError,
  plainSmppForAll,
  requirePublicHost,
  useSmppTls,
} from "./gateway-network";
export { GatewayError };

const settings = gatewaySchema.pick({
  id: true,
  clientLabel: true,
  protocol: true,
  host: true,
  port: true,
  enabled: true,
  smppTls: true,
});

// Use the effective transport consistently for the editor, credential reuse
// checks and persistence, even when loading a pre-policy gateway.
export function readGateway(data: unknown): Gateway {
  const gateway = gatewaySchema.parse(data);
  if (gateway.protocol === "SMPP" && plainSmppForAll()) gateway.smppTls = false;
  return gateway;
}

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
  if (g.protocol === "HTTP")
    throw new GatewayError("Use the aggregator’s HTTPS URL for live delivery.");
  if (g.protocol === "SMPP") useSmppTls(g);
  for (const url of urls) requirePublicHost(url.hostname);
  return urls;
}

// Automatic names share the same client-visible namespace as custom ones.
export function checkGatewayLabel(
  routes: Gateway[],
  gateway: Pick<Gateway, "id" | "priority">,
  value: unknown,
) {
  const clientLabel = gatewaySchema.shape.clientLabel.parse(value);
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
  return clientLabel;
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
  const clientLabel = checkGatewayLabel(
    routes,
    gateway,
    input.clientLabel ?? gateway.clientLabel,
  );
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

// The operator sets the display name and connection details. The retail price is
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
  const g = readGateway({
    ...values,
    port: Number(url.port || values.port),
    name: sameEndpoint
      ? previous.name
      : url.host + (urls.length > 1 ? " (+" + (urls.length - 1) + ")" : ""),
    clientLabel: values.clientLabel ?? previous?.clientLabel,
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
  if (!previous || g.clientLabel !== previous.clientLabel)
    checkGatewayLabel(routes, g, g.clientLabel);
  // Recheck live endpoints at dispatch and receipt polling, including restored routes.
  if (g.enabled) verifyHost(g);
  return g;
}
