import { afterEach, describe, expect, it, vi } from "vitest";
import {
  gatewayLookup,
  GatewayError,
  requirePublicHost,
} from "../lib/gateway-network";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns", () => ({ lookup }));
afterEach(() => {
  lookup.mockReset();
});

describe("outgoing aggregator addresses", () => {
  it.each([
    "127.0.0.1",
    "169.254.169.254",
    "100.100.100.200",
    "192.168.1.1",
    "203.0.113.3",
    "224.0.0.1",
    "[::1]",
    "::ffff:7f00:1",
    "fc00::2",
    "fe80::1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "2001:db8::1",
    "localhost",
    "metadata.google.internal",
  ])("refuses %s", (host) => {
    expect(() => requirePublicHost(host)).toThrow(GatewayError);
  });

  it("passes the checked IPs directly to the socket and checks again on reconnect", () => {
    const records = [
      { address: "8.8.8.8", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];
    lookup.mockImplementation((_host, opts, done) => {
      expect(opts.all).toBe(true);
      done(null, records.slice());
    });
    const callback = vi.fn();
    gatewayLookup("sms.example.test", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, records);
    gatewayLookup("sms.example.test", {}, callback);
    expect(callback).toHaveBeenLastCalledWith(null, "8.8.8.8", 4);
    records.push({ address: "10.10.10.1", family: 4 });
    gatewayLookup("sms.example.test", { all: true }, callback);
    expect(callback).toHaveBeenLastCalledWith(expect.any(GatewayError), "");
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it("propagates a DNS error without a fallback lookup", () => {
    const err = new Error("DNS error");
    lookup.mockImplementation((_host, _opts, done) => done(err));
    const callback = vi.fn();
    gatewayLookup("sms.example.test", {}, callback);
    expect(callback).toHaveBeenCalledWith(err, "");
    expect(lookup).toHaveBeenCalledOnce();
  });
});
