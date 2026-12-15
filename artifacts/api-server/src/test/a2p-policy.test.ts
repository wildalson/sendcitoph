import { describe, it, expect } from "vitest";
import {
  allowedIp,
  mayProvisionApplication,
  equalCredential,
  generateCredentials,
  hashCredential,
  parseIps,
  validateSubmit,
} from "../lib/a2p-policy";
import { createRequire } from "node:module";
const smpp = createRequire(import.meta.url)("smpp");
describe("A2P integration policy (no app or network)", () => {
  it("permits only administrators to provision or change client applications", () => {
    expect(mayProvisionApplication({ role: "admin" })).toBe(true);
    expect(mayProvisionApplication({ role: "client" })).toBe(false);
    expect(mayProvisionApplication(undefined)).toBe(false);
    expect(mayProvisionApplication({ role: "operator" })).toBe(false);
  });
  it("creates separate random HTTP and SMPP secrets of compatible length", () => {
    const a = generateCredentials(),
      b = generateCredentials();
    expect(a.http).toHaveLength(43);
    expect(a.smpp).toHaveLength(8);
    expect(a.http).not.toBe(b.http);
    expect(a.smpp).not.toBe(b.smpp);
  });
  it("hashes credentials and compares them without persisting plaintext", () => {
    process.env.ORBIT_A2P_SECRET = "unit-test-only-secret";
    const h = hashCredential("secret");
    expect(h).not.toBe("secret");
    expect(equalCredential(h, hashCredential("secret"))).toBe(true);
    expect(equalCredential(h, hashCredential("different"))).toBe(false);
  });
  it("requires allowlisted IP for SMPP and normalizes IPv4 mapped IPv6", () => {
    expect(parseIps("192.0.2.1, ::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(allowedIp("192.0.2.1", "::ffff:192.0.2.1", true)).toBe(true);
    expect(allowedIp("", "192.0.2.1", true)).toBe(false);
    expect(allowedIp("192.0.2.1", "192.0.2.2")).toBe(false);
    expect(() => parseIps("0.0.0.0/0")).toThrow();
  });
  it("normalizes valid numbers and rejects malformed and multipart messages", () => {
    expect(validateSubmit("09171234567", "Your authorized OTP").number).toBe(
      "+639171234567",
    );
    expect(() => validateSubmit("invalid", "hello")).toThrow();
    expect(() => validateSubmit("09171234567", "a".repeat(161))).toThrow();
    expect(() => validateSubmit("09171234567", "{{name}}")).toThrow();
    expect(() => validateSubmit("09171234567", "好".repeat(71))).toThrow();
  });
  it("decodes a serialized SMPP submit PDU without opening a socket", () => {
    const sent = new smpp.PDU("submit_sm", {
      source_addr: "",
      destination_addr: "639171234567",
      short_message: "Your authorized OTP",
      registered_delivery: 1,
    });
    const decoded = new smpp.PDU(sent.toBuffer());
    expect(decoded.short_message.message).toBe("Your authorized OTP");
    expect(decoded.registered_delivery).toBe(1);
    expect(decoded.source_addr).toBe("");
    expect(decoded.isResponse()).toBe(false);
  });
});
