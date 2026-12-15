import { Router } from "express";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import billing from "../routes/billing";
import { generateToken, requireAuth } from "../lib/auth";
import { callRoute } from "./route-request";

const { select } = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@workspace/db", async () => ({
  ...(await import("@workspace/db/schema")),
  db: { select },
}));

const router = Router().use(requireAuth, billing);
const actor = { id: 7, status: "active", role: "client" };
const billingRow = {
  id: 1,
  productId: 5,
  productName: "Product A",
  clientName: "testuser",
  taskId: 1,
  taskName: "Task 1",
  type: "sms",
  amountExact: "2.500000",
  balanceAfter: "12.500000",
  messageCount: 10,
  description: "internal supplier reference",
  createdAt: new Date(),
};
const filters: SQL[] = [];

beforeEach(() => {
  vi.stubEnv("AUTH_TOKEN_SECRET", "unit-test-signing-key-for-billing-routes");
  filters.length = 0;
  select.mockReset().mockImplementation((fields: Record<string, unknown>) => {
    if ("user" in fields)
      return {
        from: () => ({
          leftJoin: () => ({
            where: async () => [{ user: actor, settings: null }],
          }),
        }),
      };
    return {
      from: () => ({
        innerJoin() {
          return this;
        },
        leftJoin() {
          return this;
        },
        where(filter: SQL) {
          filters.push(filter);
          if ("count" in fields) return [{ count: "1" }];
          return {
            orderBy: () => ({ limit: () => ({ offset: () => [billingRow] }) }),
          };
        },
      }),
    };
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/billing", () => {
  it.each(["/billing", "/billing/summary"])(
    "rejects requests without a token for %s",
    async (path) => {
      const response = await callRoute(router, "GET", path);
      expect(response).toEqual({
        status: 401,
        body: { error: "Unauthorized" },
      });
      expect(select).not.toHaveBeenCalled();
    },
  );

  it("returns 401 and a structured error for an invalid bearer token", async () => {
    const response = await callRoute(router, "GET", "/billing", {
      token: "invalid-but-present",
    });
    expect(response).toEqual({ status: 401, body: { error: "Unauthorized" } });
    expect(select).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid page numbers after authentication", async () => {
    const token = await generateToken(actor.id);
    const response = await callRoute(router, "GET", "/billing", {
      token,
      query: { page: "-1" },
    });
    expect(response.status).toBe(400);
    expect(response.body).toHaveProperty("error");
    expect(filters).toHaveLength(0);
  });

  it("returns paginated billing records and scopes both records and totals to the client", async () => {
    const token = await generateToken(actor.id);
    const response = await callRoute(router, "GET", "/billing", {
      token,
      query: { page: "1", pageSize: "10" },
    });
    expect(response).toEqual({
      status: 200,
      body: {
        data: [{ ...billingRow, description: "SMS usage charge", amount: 2.5 }],
        total: 1,
        page: 1,
        pageSize: 10,
      },
    });
    expect(filters).toHaveLength(2);
    const dialect = new PgDialect();
    for (const condition of filters) {
      const query = dialect.sqlToQuery(condition);
      expect(query.sql).toContain('"products"."user_id" = $1');
      expect(query.params).toEqual([actor.id]);
    }
  });
});
