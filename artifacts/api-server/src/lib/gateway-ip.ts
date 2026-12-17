import { BlockList, isIP } from "node:net";

// Admins can grant individual public IPs only. Keep private networks, DNS
// names and infrastructure exceptions in operator-controlled configuration.
// Exclude the IANA IPv4/IPv6 special-purpose registries, including transition
// networks and the suballocations within the protocol assignment ranges.
const excluded = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.31.196.0/24",
  "192.52.193.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "192.175.48.0/24",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "2620:4f:8000::/48",
  "3fff::/20",
]) {
  const [ip, bits] = cidr.split("/");
  excluded.addSubnet(ip, Number(bits), ip.includes(":") ? "ipv6" : "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function publicGatewayIp(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const host = value.trim();
  const ip =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (ip.includes("%")) return null;
  if (isIP(ip) === 4 && host === ip && !excluded.check(ip)) return ip;
  if (
    isIP(ip) === 6 &&
    globalV6.check(ip, "ipv6") &&
    !excluded.check(ip, "ipv6")
  )
    return new URL("https://[" + ip + "]").hostname;
  return null;
}

export function gatewayDestination(address: unknown, port: unknown) {
  const ip = publicGatewayIp(address);
  if (
    !ip ||
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return null;
  return ip + ":" + port;
}

export function serverGatewayHosts() {
  return new Set(
    (process.env.ORBIT_GATEWAY_HOSTS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
