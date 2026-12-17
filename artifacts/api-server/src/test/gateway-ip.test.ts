import { afterEach, describe, expect, it, vi } from "vitest";
import { gatewayDestination } from "../lib/gateway-ip";
import {
  providerRoute,
  requiredGatewayIps,
  verifyHost,
} from "../lib/provider-route";

const input = {
  id: "00000000-0000-4000-8000-000000000001",
  protocol: "SMPP",
  host: "1.1.1.1",
  port: 8001,
};
afterEach(() => vi.unstubAllEnvs());

describe("outbound IP approvals", () => {
  it("requires a literal public IP and a precise numeric port", () => {
    for (const address of [
      "localhost",
      "api.example.com",
      "*",
      "1.1.1.1/24",
      "1.1.1.1:80",
      "https://1.1.1.1",
      "1.1.1.1,8.8.8.8",
      "1.1.1.1\n8.8.8.8",
      "0x7f000001",
      "127.1",
      "127.0.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "10.0.0.1",
      "172.31.0.1",
      "192.168.0.1",
      "192.0.2.55",
      "224.1.2.3",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "fe80::1%ens3",
      "::ffff:127.0.0.1",
      "64:ff9b::7f00:1",
      "2002:7f00:1::",
      "2001:db8::1",
      "2606:4700:4700::1111%lo",
      "[1.1.1.1]",
      null,
      {},
      ["1.1.1.1"],
    ])
      expect(gatewayDestination(address, 443)).toBeNull();
    for (const port of [0, -1, null, undefined, 1.5, 65536, "443", true, NaN])
      expect(gatewayDestination(input.host, port)).toBeNull();
    expect(gatewayDestination(" 1.1.1.1 ", 1)).toBe("1.1.1.1:1");
    expect(gatewayDestination("2606:4700:4700:0:0:0:0:1111", 65535)).toBe(
      "[2606:4700:4700::1111]:65535",
    );
  });

  it("accepts mixed server and admin approvals, and checks each backup again on send", () => {
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "smpp.example.test:8001");
    const approved = new Set(["1.1.1.1:8001"]);
    const route = providerRoute(
      { ...input, host: "smpp.example.test,1.1.1.1" },
      [],
      false,
      approved,
    );
    expect(requiredGatewayIps(route)).toEqual(["1.1.1.1:8001"]);
    expect(verifyHost(route, approved)).toHaveLength(2);
    expect(() => verifyHost(route, new Set(["1.1.1.1:8002"]))).toThrow(
      /1\.1\.1\.1:8001/,
    );
    expect(() =>
      providerRoute({ ...input, host: "1.1.1.1,8.8.8.8" }, [], false, approved),
    ).toThrow(/8\.8\.8\.8:8001/);
    expect(providerRoute(input, [], true, approved).enabled).toBe(false);
    expect(() =>
      providerRoute({ ...input, approved: [...approved] }, [], false),
    ).toThrow(/whitelist/);
  });

  it("keeps implicit HTTPS and HTTP ports distinct and canonicalizes IPv6", () => {
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "");
    const approved = new Set(["1.1.1.1:443", "[2606:4700:4700::1111]:443"]);
    const route = providerRoute(
      {
        ...input,
        protocol: "HTTPS",
        host: "1.1.1.1/send,[2606:4700:4700::1111]",
      },
      [],
      false,
      approved,
    );
    expect(verifyHost(route, approved).map((e) => e.pathname)).toEqual([
      "/send",
      "/send",
    ]);
    expect(() =>
      providerRoute({ ...input, protocol: "HTTP" }, [], false, approved),
    ).toThrow(/1\.1\.1\.1:80/);
    expect(() =>
      providerRoute(
        { ...input, protocol: "HTTPS", host: "1.1.1.1:8080" },
        [],
        false,
        approved,
      ),
    ).toThrow(/8080/);
    expect(() =>
      providerRoute(
        { ...input, host: "127.0.0.1" },
        [],
        false,
        new Set(["127.0.0.1:8001"]),
      ),
    ).toThrow(/server/);
    vi.stubEnv("ORBIT_GATEWAY_HOSTS", "127.0.0.1:8001");
    expect(
      providerRoute({ ...input, host: "127.0.0.1" }, [], false).enabled,
    ).toBe(true);
  });
});
