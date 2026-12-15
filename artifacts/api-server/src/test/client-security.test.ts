import { describe, expect, it, vi } from "vitest";
vi.mock("@workspace/db", () => ({
  db: {},
  usersTable: {},
  registrationOtps: {},
}));
import {
  BCRYPT_ROUNDS,
  hashPassword,
  verifyPassword,
  validNewPassword,
} from "../lib/auth";
import { normalizeEmail, otpHash } from "../lib/email-otp";
describe("Client security primitives (no server or database)", () => {
  it("uses bcrypt 12 and unique salts and enforces the byte limit", async () => {
    const password = "example-test-password";
    const a = await hashPassword(password),
      b = await hashPassword(password);
    expect(BCRYPT_ROUNDS).toBe(12);
    expect(a).toMatch(/^\$2[aby]\$12\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword(password, a)).toBe(true);
    expect(await verifyPassword("wrong password", a)).toBe(false);
    expect(validNewPassword("short")).toBe(false);
    expect(validNewPassword("界".repeat(25))).toBe(false);
    await expect(hashPassword("a".repeat(73))).rejects.toThrow();
  });
  it("normalizes email and scopes OTP digests to a specific verification purpose", () => {
    vi.stubEnv("ORBIT_EMAIL_OTP_SECRET", "unit-test-only-secret");
    expect(normalizeEmail("  Example@Example.com ")).toBe(
      "example@example.com",
    );
    expect(normalizeEmail("invalid")).toBe("");
    const digest = otpHash("registration:example@example.com", "123456");
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toBe(
      otpHash("registration:example@example.com", "123457"),
    );
    expect(digest).not.toBe(otpHash("profile:example@example.com", "123456"));
    vi.unstubAllEnvs();
  });
});
