import { afterEach, describe, it, expect, vi } from "vitest";
import auth from "../routes/auth";
import health from "../routes/health";
import { callRoute } from "./route-request";

const { selectAccount, audit, probe } = vi.hoisted(() => ({
  selectAccount: vi.fn(),
  audit: vi.fn(),
  probe: vi.fn(),
}));

vi.mock("@workspace/db", async () => ({
  ...(await import("@workspace/db/schema")),
  db: {
    select: () => ({
      from: () => ({ leftJoin: () => ({ where: selectAccount }) }),
    }),
    insert: () => ({ values: audit }),
  },
  pool: { query: probe },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("POST /api/auth/login", () => {
  it("returns 400 for missing fields without a database lookup", async () => {
    const res = await callRoute(auth, "POST", "/auth/login", { body: {} });
    expect(res.status).toBe(400);
    expect(res.body).toHaveProperty("error");
    expect(selectAccount).not.toHaveBeenCalled();
  });

  it("rejects invalid logins and rate-limits further attempts", async () => {
    selectAccount.mockResolvedValue([]);
    const login = () =>
      callRoute(auth, "POST", "/auth/login", {
        body: { username: "bruteforce", password: "wrong" },
      });
    for (let attempt = 0; attempt < 8; attempt++) {
      expect((await login()).status).toBe(401);
    }
    expect((await login()).status).toBe(429);
    expect(selectAccount).toHaveBeenCalledTimes(8);
    expect(audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        username: "bruteforce",
        success: false,
        reason: "rate_limited",
      }),
    );
  });
});

describe("GET /api/auth/me", () => {
  it.each([undefined, "not-a-real-token"])(
    "rejects an absent or malformed token (%s)",
    async (token) => {
      vi.stubEnv(
        "AUTH_TOKEN_SECRET",
        "unit-test-signing-key-for-invalid-tokens",
      );
      const res = await callRoute(auth, "GET", "/auth/me", { token });
      expect(res.status).toBe(401);
      expect(res.body).toHaveProperty("error");
      expect(selectAccount).not.toHaveBeenCalled();
    },
  );
});

describe("POST /api/auth/register", () => {
  it("returns 403 when public registration is disabled", async () => {
    vi.stubEnv("ENABLE_PUBLIC_REGISTRATION", "false");
    const res = await callRoute(auth, "POST", "/auth/register", {
      body: {
        username: "new",
        password: "password123!",
        email: "new@example.com",
      },
    });
    expect(res.status).toBe(403);
    expect(res.body).toHaveProperty("error");
  });
});

describe("GET /api/health", () => {
  it("returns structured health status when the database probe succeeds", async () => {
    probe.mockResolvedValue({ rows: [{ ready: 1 }], rowCount: 1 });
    expect(await callRoute(health, "GET", "/health")).toEqual({
      status: 200,
      body: { status: "ok" },
    });
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
