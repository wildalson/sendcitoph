import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { db, registrationOtps } from "@workspace/db";
import { and, eq, lt } from "drizzle-orm";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const emailConfigured = () =>
  !!(
    process.env.RESEND_API_KEY &&
    process.env.ORBIT_EMAIL_FROM &&
    (process.env.ORBIT_EMAIL_OTP_SECRET || process.env.AUTH_TOKEN_SECRET)
  );
export function normalizeEmail(value: unknown) {
  if (typeof value !== "string") return "";
  const s = value.trim().toLowerCase();
  return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : "";
}
export function otpHash(key: string, code: string) {
  const secret =
    process.env.ORBIT_EMAIL_OTP_SECRET || process.env.AUTH_TOKEN_SECRET;
  if (!secret) throw Error("Email OTP secret not configured");
  return createHmac("sha256", secret)
    .update(key + "\0" + code)
    .digest("hex");
}
export async function issueEmailOtp(key: string, email: string) {
  if (!emailConfigured()) return "unavailable";
  const code = String(randomInt(100000, 1000000)),
    hash = otpHash(key, code),
    now = new Date();
  const [row] = await db
    .insert(registrationOtps)
    .values({
      email: key,
      codeHash: hash,
      sentAt: now,
      expiresAt: new Date(now.getTime() + 600000),
      attempts: 0,
    })
    .onConflictDoUpdate({
      target: registrationOtps.email,
      set: {
        codeHash: hash,
        sentAt: now,
        expiresAt: new Date(now.getTime() + 600000),
        attempts: 0,
      },
      setWhere: lt(registrationOtps.sentAt, new Date(now.getTime() - 60000)),
    })
    .returning();
  if (!row) return "rate";
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.ORBIT_EMAIL_FROM,
        to: [email],
        subject: "SendcitoPH verification code",
        text: `Your SendcitoPH verification code is ${code}. It expires in 10 minutes. Do not share this code.`,
      }),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!response.ok) throw Error("Email provider rejected request");
    return "sent";
  } catch {
    // Keep the resend cooldown when the mail provider times out or rejects the request.
    await db
      .update(registrationOtps)
      .set({ expiresAt: new Date() })
      .where(
        and(
          eq(registrationOtps.email, key),
          eq(registrationOtps.codeHash, hash),
        ),
      );
    return "unavailable";
  }
}
// Call under a transaction and commit failed attempts. Never log or return the OTP.
export async function consumeEmailOtp(tx: Tx, key: string, code: unknown) {
  if (
    !(process.env.ORBIT_EMAIL_OTP_SECRET || process.env.AUTH_TOKEN_SECRET) ||
    typeof code !== "string" ||
    !/^\d{6}$/.test(code)
  )
    return false;
  const [row] = await tx
    .select()
    .from(registrationOtps)
    .where(eq(registrationOtps.email, key))
    .for("update");
  if (!row || row.expiresAt <= new Date() || row.attempts >= 5) return false;
  const hash = otpHash(key, code);
  if (
    row.codeHash.length !== hash.length ||
    !timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(hash))
  ) {
    await tx
      .update(registrationOtps)
      .set({ attempts: row.attempts + 1 })
      .where(eq(registrationOtps.email, key));
    return false;
  }
  await tx.delete(registrationOtps).where(eq(registrationOtps.email, key));
  return true;
}
