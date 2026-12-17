import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { describe, it, expect, vi } from "vitest";
import { callRoute } from "./route-request";
import { providerRoute } from "../lib/provider-route";

describe.skipIf(process.env.SENDCITO_TEST_DB !== "1")(
  "administrator gateway IP whitelist",
  () => {
    it("protects, audits and rechecks approvals, including concurrent and stale requests", async () => {
      if (
        new URL(process.env.DATABASE_URL ?? "").pathname !== "/sendcitoph_test"
      )
        throw Error("Expected a disposable database");
      const { db, pool, usersTable, events, gatewayIpAllowlist } =
        await import("@workspace/db");
      const ids: number[] = [];
      try {
        expect(
          (await pool.query("select current_database() as name")).rows[0].name,
        ).toBe("sendcitoph_test");
        vi.stubEnv("AUTH_TOKEN_SECRET", randomUUID());
        vi.stubEnv("ORBIT_GATEWAY_HOSTS", "example.test, 8.8.8.8:8001");
        const { default: router } = await import("../routes/gateway-ips");
        const { approvedGatewayIps, verifyOutboundGateway } =
          await import("../lib/gateway-approvals");
        const { generateToken } = await import("../lib/auth");
        const actor = async (role: "admin" | "client") => {
          const username = "gateway-" + randomUUID();
          const [user] = await db
            .insert(usersTable)
            .values({
              username,
              email: username + "@example.invalid",
              password: "disabled",
              role,
            })
            .returning();
          ids.push(user.id);
          return generateToken(user.id);
        };
        const admin = await actor("admin"),
          client = await actor("client");
        const path = "/admin/gateway-ips";
        const body = { address: "1.1.1.1", port: 8001 };
        const add = () =>
          callRoute(router, "POST", path, { token: admin, body });
        const remove = (id: number) =>
          callRoute(router, "POST", path + "/" + id + "/remove", {
            token: admin,
          });
        for (const [method, url] of [
          ["GET", path],
          ["POST", path],
          ["POST", path + "/1/remove"],
        ] as const) {
          expect((await callRoute(router, method, url, { body })).status).toBe(
            401,
          );
          expect(
            (await callRoute(router, method, url, { token: client, body }))
              .status,
          ).toBe(403);
        }
        expect(
          (
            await callRoute(router, "POST", path, {
              token: admin,
              body: { ...body, address: "127.0.0.1" },
            })
          ).status,
        ).toBe(400);
        expect(
          (
            await callRoute(router, "POST", path, {
              token: admin,
              body: { ...body, address: "8.8.8.8" },
            })
          ).status,
        ).toBe(409);
        expect(
          (await Promise.all([add(), add()])).map((r) => r.status).sort(),
        ).toEqual([201, 409]);
        const list = await callRoute(router, "GET", path, { token: admin });
        expect(list.body).toMatchObject({
          server: ["8.8.8.8:8001", "example.test"],
        });
        const row = (
          list.body as { entries: { id: number; destination: string }[] }
        ).entries.find((r) => r.destination === "1.1.1.1:8001")!;
        const route = providerRoute(
          {
            id: randomUUID(),
            protocol: "SMPP",
            host: body.address,
            port: body.port,
          },
          [],
          false,
          await approvedGatewayIps(db),
        );
        expect((await verifyOutboundGateway(route))[0].host).toBe(
          row.destination,
        );
        expect((await remove(row.id)).status).toBe(200);
        await expect(verifyOutboundGateway(route)).rejects.toThrow(/whitelist/);
        expect((await add()).status).toBe(201);
        expect((await remove(row.id)).status).toBe(404);
        await expect(verifyOutboundGateway(route)).resolves.toHaveLength(1);
        const audit = await db
          .select()
          .from(events)
          .where(eq(events.owner, ids[0]))
          .orderBy(events.id);
        expect(audit.map((e) => e.action)).toEqual([
          "Allowed provider destination 1.1.1.1:8001",
          "Removed provider destination 1.1.1.1:8001",
          "Allowed provider destination 1.1.1.1:8001",
        ]);
      } finally {
        vi.unstubAllEnvs();
        if (ids.length) {
          await db
            .delete(gatewayIpAllowlist)
            .where(inArray(gatewayIpAllowlist.createdBy, ids));
          await db.delete(events).where(inArray(events.owner, ids));
          await db.delete(usersTable).where(inArray(usersTable.id, ids));
        }
        await pool.end();
      }
    });
  },
);
