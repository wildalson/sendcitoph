import type { Request } from "express";
import { describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";

const { db, accounts } = vi.hoisted(() => {
  const accounts = vi.fn();
  return {
    accounts,
    db: {
      select: () => ({
        from: () => ({ leftJoin: () => ({ where: accounts }) }),
      }),
    },
  };
});

vi.mock("@workspace/db", () => ({
  db,
  security: { owner: "owner" },
  usersTable: { id: "id" },
}));

import { generateToken, getAuthSessionFromRequest } from "../lib/auth";

const secret = "test-signing-key-for-session-revocation-checks";
const request = (token: string) =>
  ({ headers: { authorization: `Bearer ${token}` } }) as Request;

describe("session verification", () => {
  it("rejects old tokens after the database session version changes", async () => {
    vi.stubEnv("AUTH_TOKEN_SECRET", secret);
    const first = await generateToken(7, { version: 1, minutes: 15 });
    const second = await generateToken(7, { version: 2, minutes: 15 });
    const user = { id: 7, status: "active" };
    accounts.mockResolvedValue([{ user, settings: { version: 2 } }]);
    await expect(getAuthSessionFromRequest(request(first))).resolves.toBeNull();
    await expect(
      getAuthSessionFromRequest(request(second)),
    ).resolves.toMatchObject({ user });
    accounts.mockResolvedValue([
      { user: { ...user, status: "suspended" }, settings: { version: 2 } },
    ]);
    await expect(
      getAuthSessionFromRequest(request(second)),
    ).resolves.toBeNull();
    vi.unstubAllEnvs();
  });

  it("rejects a signed token with no expiration or an unexpected algorithm", async () => {
    vi.stubEnv("AUTH_TOKEN_SECRET", secret);
    accounts.mockClear();
    const key = new TextEncoder().encode(secret);
    const noExpiration = await new SignJWT({ sub: "7", version: 0 })
      .setProtectedHeader({ alg: "HS256" })
      .sign(key);
    const wrongAlgorithm = await new SignJWT({ sub: "7", version: 0 })
      .setProtectedHeader({ alg: "HS384" })
      .setExpirationTime("15m")
      .sign(key);
    await expect(
      getAuthSessionFromRequest(request(noExpiration)),
    ).resolves.toBeNull();
    await expect(
      getAuthSessionFromRequest(request(wrongAlgorithm)),
    ).resolves.toBeNull();
    expect(accounts).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
