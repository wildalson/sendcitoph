import type { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { SignJWT, jwtVerify } from "jose";
import { db, security, usersTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const LEGACY_PASSWORD_SALT = "sms_gateway_salt";
const TOKEN_TTL = "12h";
export const BCRYPT_ROUNDS = 12;
export const validNewPassword = (password: unknown): password is string =>
  typeof password === "string" &&
  password.length >= 10 &&
  Buffer.byteLength(password) <= 72;

function tokenSecret() {
  const secret = process.env.AUTH_TOKEN_SECRET || process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("AUTH_TOKEN_SECRET environment variable is required");
  }
  return new TextEncoder().encode(secret);
}

export function legacyHashPassword(password: string) {
  return crypto
    .createHash("sha256")
    .update(password + LEGACY_PASSWORD_SALT)
    .digest("hex");
}

export async function hashPassword(password: string) {
  if (Buffer.byteLength(password) > 72)
    throw Error("Password exceeds bcrypt limit");
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: unknown, storedHash: string) {
  if (typeof password !== "string" || Buffer.byteLength(password) > 4096)
    return false;
  if (!isLegacyPasswordHash(storedHash)) {
    return (
      Buffer.byteLength(password) <= 72 && bcrypt.compare(password, storedHash)
    );
  }
  return (
    /^[a-f0-9]{64}$/.test(storedHash) &&
    crypto.timingSafeEqual(
      Buffer.from(storedHash, "hex"),
      Buffer.from(legacyHashPassword(password), "hex"),
    )
  );
}

export function isLegacyPasswordHash(storedHash: string) {
  return (
    !storedHash.startsWith("$2a$") &&
    !storedHash.startsWith("$2b$") &&
    !storedHash.startsWith("$2y$")
  );
}

export async function policy(
  id: number,
  executor: Tx | typeof db = db,
): Promise<typeof security.$inferSelect | undefined> {
  const [settings] = await executor
    .select()
    .from(security)
    .where(eq(security.owner, id));
  return settings;
}

type SessionPolicy = Pick<typeof security.$inferSelect, "version" | "minutes">;

// The caller must guard and update the account row in this same transaction.
export async function revokeUserSessions(tx: Tx, userId: number) {
  const [settings] = await tx
    .insert(security)
    .values({ owner: userId, version: 1 })
    .onConflictDoUpdate({
      target: security.owner,
      set: { version: sql`${security.version} + 1` },
    })
    .returning({ version: security.version, minutes: security.minutes });
  return settings;
}

export async function generateToken(
  userId: number,
  settings?: SessionPolicy | null,
) {
  return new SignJWT({ sub: String(userId), version: settings?.version ?? 0 })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(settings ? settings.minutes + "m" : TOKEN_TTL)
    .sign(tokenSecret());
}

export async function getAuthSessionFromRequest(req: Request) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return null;

  const token = authHeader.slice(7);
  if (token.length > 2048) return null;
  try {
    const { payload } = await jwtVerify(token, tokenSecret(), {
      algorithms: ["HS256"],
      requiredClaims: ["sub", "exp"],
    });
    const userId = Number(payload.sub);
    const version = payload.version ?? 0;
    if (
      !Number.isSafeInteger(userId) ||
      userId < 1 ||
      !Number.isSafeInteger(version)
    )
      return null;
    const [account] = await db
      .select({ user: usersTable, settings: security })
      .from(usersTable)
      .leftJoin(security, eq(security.owner, usersTable.id))
      .where(eq(usersTable.id, userId));
    if (!account || account.user.status !== "active") return null;
    if (version !== (account.settings?.version ?? 0)) return null;
    return account;
  } catch {
    return null;
  }
}

export async function getAuthUserFromRequest(req: Request) {
  return (await getAuthSessionFromRequest(req))?.user ?? null;
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  (req as any).user = user;
  next();
}

export async function requireAdmin(
  req: Request,
  res: Response,
  next?: NextFunction,
): Promise<number | null> {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  if (user.role !== "admin") {
    res.status(403).json({ error: "Forbidden: admin only" });
    return null;
  }
  (req as any).user = user;
  if (next) next();
  return user.id;
}

export function getClientIp(req: Request) {
  return req.ip || req.socket.remoteAddress || "";
}
