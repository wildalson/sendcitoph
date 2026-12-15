/** Validate ordinary decimal input before sending it to PostgreSQL numeric.
 * Monetary arithmetic is performed by PostgreSQL under the client row lock. */
export function decimalAmount(
  value: unknown,
  scale: number,
  limit: number,
  signed = false,
) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value);
  if (
    !new RegExp(
      `^${signed ? "-?" : ""}(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,${scale}})?$`,
    ).test(raw)
  )
    return null;
  if (Math.abs(Number(raw)) > limit) return null;
  const [whole, fraction = ""] = raw.split(".");
  const fixed = `${whole}.${fraction.padEnd(scale, "0")}`;
  return Number(fixed) === 0 ? (0).toFixed(scale) : fixed;
}

export function adjustmentKey(clientId: number, key: unknown) {
  return typeof key === "string" && /^[a-zA-Z0-9._-]{1,100}$/.test(key)
    ? `wallet:${clientId}:${key}`
    : null;
}
