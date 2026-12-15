import { describe, expect, it } from "vitest";
import {
  readAllowedOrigins,
  validateServerConfig,
} from "../lib/production-config";

const valid: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  PORT: "8080",
  DATABASE_URL: "postgresql://sendcitoph@localhost/sendcitoph",
  ALLOWED_ORIGINS: "https://sms.example.com",
  AUTH_TOKEN_SECRET: "1234567890abcdefghijklmnopqrstuv",
  ORBIT_SANDBOX_ONLY: "true",
};

describe("production configuration checks", () => {
  it("uses loopback and preserves an existing vault key derived from the session secret", () => {
    expect(
      validateServerConfig({
        ...valid,
        AUTH_TOKEN_SECRET: undefined,
        SESSION_SECRET: valid.AUTH_TOKEN_SECRET,
        ORBIT_A2P_ENABLED: "true",
      }),
    ).toEqual({ host: "127.0.0.1", port: 8080, isProduction: true });
  });

  it("requires an explicit staging or live choice and rejects mistyped boolean values", () => {
    expect(() =>
      validateServerConfig({ ...valid, ORBIT_SANDBOX_ONLY: undefined }),
    ).toThrow(/ORBIT_SANDBOX_ONLY/);
    expect(() =>
      validateServerConfig({ ...valid, ORBIT_A2P_ENABLED: "TRUE" }),
    ).toThrow(/ORBIT_A2P_ENABLED/);
  });

  it("rejects unsafe listener addresses, invalid ports and origins that cannot match a browser", () => {
    for (const overrides of [
      { HOST: "0.0.0.0" },
      { PORT: "70000" },
      { PORT: "22x" },
      { ALLOWED_ORIGINS: "http://sms.example.com" },
      { ALLOWED_ORIGINS: "https://sms.example.com/" },
      { ALLOWED_ORIGINS: "*" },
      { DATABASE_URL: "REPLACE_WITH_DATABASE_CONNECTION" },
    ])
      expect(() => validateServerConfig({ ...valid, ...overrides })).toThrow(
        /Invalid server configuration/,
      );
    expect(
      readAllowedOrigins({
        ALLOWED_ORIGINS: " https://a.example.com, https://b.example.com ",
      }),
    ).toEqual(["https://a.example.com", "https://b.example.com"]);
  });

  it("requires service secrets without printing their supplied values", () => {
    const placeholder = "REPLACE_WITH_RANDOM_SECRET_FOR_SENDCITOPH";
    let message = "";
    try {
      validateServerConfig({ ...valid, AUTH_TOKEN_SECRET: placeholder });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("AUTH_TOKEN_SECRET");
    expect(message).not.toContain(placeholder);
  });

  it("rejects partial email OTP and SMPP configuration", () => {
    expect(() =>
      validateServerConfig({ ...valid, ENABLE_PUBLIC_REGISTRATION: "true" }),
    ).toThrow(/RESEND_API_KEY/);
    expect(() =>
      validateServerConfig({ ...valid, ORBIT_SMPP_PORT: "2775" }),
    ).toThrow(/ORBIT_SMPP_TLS_KEY/);
    expect(() =>
      validateServerConfig({ ...valid, ORBIT_SMPP_PORT: valid.PORT }),
    ).toThrow(/distinct from PORT/);
  });
});
