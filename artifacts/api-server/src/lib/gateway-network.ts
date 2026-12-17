import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";

export class GatewayError extends Error {}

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

export const gatewayTls = {
  lookup: gatewayLookup,
  minVersion: "TLSv1.2",
  rejectUnauthorized: true,
} as const;
