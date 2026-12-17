import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";

export class GatewayError extends Error {}

// These messages reach customer reports. Never copy socket errors, endpoints,
// certificates or provider response bodies into them.
export function connectionFailure(error: unknown, tcpConnected: boolean) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  switch (code) {
    case "ETIMEOUT":
    case "ETIMEDOUT":
    case "ABORT_ERR":
      return tcpConnected
        ? "The gateway’s secure connection (TLS) timed out before the SMS was sent."
        : "The gateway connection timed out before the SMS was sent.";
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "The gateway address could not be resolved (DNS).";
    case "ECONNREFUSED":
      return "The gateway refused the connection.";
    case "ENETUNREACH":
    case "EHOSTUNREACH":
      return "The gateway could not be reached.";
    case "ERR_TLS_CERT_ALTNAME_INVALID":
    case "CERT_HAS_EXPIRED":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      return "The gateway’s TLS certificate could not be verified.";
    default:
      return tcpConnected
        ? "The gateway’s secure connection (TLS) failed before the SMS was sent."
        : "Could not connect to the SMS gateway.";
  }
}

// Public supplier endpoints only. Cover special-purpose and transition ranges
// as well as this machine's own public addresses. No per-provider configuration.
const blocked = new BlockList();
for (const subnet of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [address, prefix] = subnet.split("/");
  blocked.addSubnet(
    address,
    Number(prefix),
    isIP(address) === 6 ? "ipv6" : "ipv4",
  );
}
blocked.addAddress("168.63.129.16");
for (const rows of Object.values(networkInterfaces())) {
  for (const { address, family } of rows ?? [])
    blocked.addAddress(address, family === "IPv6" ? "ipv6" : "ipv4");
}

function publicAddress(address: string) {
  switch (isIP(address)) {
    case 4:
      return !blocked.check(address, "ipv4");
    case 6:
      // Only global unicast. This excludes mapped IPv4, local, link-local
      // and NAT64 addresses, even when written using compressed notation.
      return (
        /^[23][0-9a-f]{3}:/i.test(address) &&
        !address.includes("%") &&
        !blocked.check(address, "ipv6")
      );
    default:
      return false;
  }
}

// Node bypasses lookup for literal IPs. Check them before opening the socket.
export function requirePublicHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (publicAddress(host)) return;
  } else if (
    host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i.test(
      host,
    ) &&
    !/\.(?:localhost|local|internal|lan|home\.arpa)$/i.test(host)
  )
    return;
  throw new GatewayError(
    "Enter the aggregator’s public hostname or public IP address.",
  );
}

// Validate the actual DNS answers handed to the socket in one lookup. Keep
// the original hostname for SNI and certificate checks, including on failover.
export const gatewayLookup: LookupFunction = (host, options, callback) => {
  lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    if (
      !addresses.length ||
      addresses.some((row) => !publicAddress(row.address))
    )
      return callback(
        Object.assign(
          new GatewayError(
            "The aggregator hostname must resolve only to public addresses.",
          ),
          { code: "ERR_GATEWAY_ADDRESS" },
        ),
        "",
      );
    if (options.all) return callback(null, addresses);
    const { address, family } = addresses[0];
    callback(null, address, family);
  });
};

// Only the server can select a deployment-wide transport. Exact match so
// adding a malformed entry to an existing pin list cannot downgrade TLS.
export function plainSmppForAll() {
  return process.env.SENDCITO_PLAIN_SMPP_ROUTES === "all";
}

// Also used for restored routes and receipt queries, which can carry a
// transport flag from before the server policy changed.
export function useSmppTls(route: {
  id?: string;
  host: string;
  port: number;
  smppTls?: boolean;
}): boolean {
  if (plainSmppForAll()) return false;
  if (route.smppTls === true) return true;
  if (
    route.smppTls === false &&
    route.id &&
    /^[a-f0-9-]{36}$/i.test(route.id) &&
    isIP(route.host) === 4 &&
    Number.isInteger(route.port) &&
    route.port > 0 &&
    route.port <= 65535 &&
    process.env.SENDCITO_PLAIN_SMPP_ROUTES?.split(",").includes(
      `${route.id}@${route.host}:${route.port}`,
    )
  ) {
    requirePublicHost(route.host);
    return false;
  }
  throw new GatewayError("This gateway requires an SMPP TLS endpoint.");
}

export const gatewayTls = {
  lookup: gatewayLookup,
  minVersion: "TLSv1.2",
  rejectUnauthorized: true,
} as const;
