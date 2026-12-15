import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { measure, phone } from "@workspace/api-zod/studio";
export class A2pError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const integrationEnabled = () =>
  process.env.ORBIT_A2P_ENABLED === "true";
export function hashCredential(secret: string) {
  const key =
    process.env.ORBIT_A2P_SECRET ||
    process.env.AUTH_TOKEN_SECRET ||
    process.env.SESSION_SECRET;
  if (!key) throw new Error("Configure ORBIT_A2P_SECRET");
  return createHmac("sha256", key).update(secret).digest("hex");
}
export function equalCredential(a: string, b: string) {
  return (
    a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}
export const generateCredentials = () => ({
  http: randomBytes(32).toString("base64url"),
  smpp: randomBytes(6).toString("base64url"),
});
export const canonicalIp = (ip: string) => ip.replace(/^::ffff:/, "");
export function parseIps(input: string) {
  const result = [
    ...new Set(
      input
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(canonicalIp),
    ),
  ];
  if (result.length > 30 || result.some((ip) => !isIP(ip)))
    throw new A2pError(400, "Use up to 30 exact IP addresses");
  return result.join(",");
}
export function allowedIp(list: string, ip: string, required = false) {
  return list ? list.split(",").includes(canonicalIp(ip)) : !required;
}
export function validateSubmit(recipient: unknown, body: unknown) {
  const number =
    typeof recipient === "string" ? phone(recipient)?.number : undefined;
  if (!number) throw new A2pError(422, "Invalid recipient number");
  if (
    typeof body !== "string" ||
    !body.trim() ||
    body.length > 5000 ||
    body.includes("{{") ||
    measure(body).segments !== 1
  )
    throw new A2pError(422, "A single complete SMS segment is required");
  return { number, body };
}

// Customer API applications are provisioned exclusively by the operator.
export function mayProvisionApplication(
  actor: { role?: string } | null | undefined,
) {
  return actor?.role === "admin";
}
