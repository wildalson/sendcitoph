import { db, gatewayIpAllowlist } from "@workspace/db";
import type { Gateway } from "@workspace/api-zod/studio";
import { inArray } from "drizzle-orm";
import { requiredGatewayIps, verifyHost } from "./provider-route";

export async function approvedGatewayIps(
  executor: Pick<typeof db, "select">,
  keys?: string[],
) {
  if (keys && !keys.length) return new Set<string>();
  const { destination } = gatewayIpAllowlist;
  const rows = await executor
    .select({ destination })
    .from(gatewayIpAllowlist)
    .where(keys ? inArray(destination, keys) : undefined);
  return new Set(rows.map((row) => row.destination));
}

// No process cache. A revocation applies to the next submission or report poll.
// Server-only routes do not incur a database lookup.
export async function verifyOutboundGateway(g: Gateway) {
  const approved = await approvedGatewayIps(db, requiredGatewayIps(g));
  return verifyHost(g, approved);
}
