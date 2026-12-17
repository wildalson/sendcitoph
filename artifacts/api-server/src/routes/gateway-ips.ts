import { Router } from "express";
import { db, events, gatewayIpAllowlist, usersTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import { requireAdmin } from "../lib/auth";
import { gatewayDestination, serverGatewayHosts } from "../lib/gateway-ip";

const router = Router();
const path = "/admin/gateway-ips";

router.get(path, async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const { id, destination, createdAt, createdBy } = gatewayIpAllowlist;
  const entries = await db
    .select({ id, destination, createdAt, addedBy: usersTable.username })
    .from(gatewayIpAllowlist)
    .leftJoin(usersTable, eq(createdBy, usersTable.id))
    .orderBy(desc(id));
  res.json({ entries, server: [...serverGatewayHosts()].sort() });
});

router.post(path, async (req, res) => {
  const owner = await requireAdmin(req, res);
  if (!owner) return;
  const destination = gatewayDestination(req.body?.address, req.body?.port);
  if (!destination) {
    res
      .status(400)
      .json({
        error:
          "Enter one public IPv4 or IPv6 address and a port from 1 to 65535.",
      });
    return;
  }
  if (serverGatewayHosts().has(destination)) {
    res
      .status(409)
      .json({ error: "This destination is already allowed by the server." });
    return;
  }
  const entry = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(gatewayIpAllowlist)
      .values({ destination, createdBy: owner })
      .onConflictDoNothing({ target: gatewayIpAllowlist.destination })
      .returning();
    if (saved)
      await tx
        .insert(events)
        .values({
          owner,
          action: "Allowed provider destination " + destination,
        });
    return saved;
  });
  if (!entry) {
    res
      .status(409)
      .json({ error: "That IP and port are already on the whitelist." });
    return;
  }
  res.status(201).json(entry);
});

// The unique row ID prevents a stale screen removing a later re-approval.
router.post(path + "/:id/remove", async (req, res) => {
  const owner = await requireAdmin(req, res);
  if (!owner) return;
  if (
    typeof req.params.id !== "string" ||
    !/^[1-9]\d{0,9}$/.test(req.params.id) ||
    Number(req.params.id) > 2147483647
  ) {
    res.status(400).json({ error: "Invalid approval ID." });
    return;
  }
  const entry = await db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(gatewayIpAllowlist)
      .where(eq(gatewayIpAllowlist.id, Number(req.params.id)))
      .returning();
    if (removed)
      await tx
        .insert(events)
        .values({
          owner,
          action: "Removed provider destination " + removed.destination,
        });
    return removed;
  });
  if (!entry) {
    res
      .status(404)
      .json({ error: "This approval no longer exists. Refresh the list." });
    return;
  }
  res.json({ ok: true });
});

export default router;
