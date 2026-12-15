import { randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { TOTP, Secret } from "otpauth";
import { seal, open, digest } from "../lib/vault";
import { policy, requireAuth } from "../lib/auth";
import { security } from "@workspace/db";
import { lt, sql } from "drizzle-orm";
import { can, getClientPermissions } from "@workspace/api-zod/permissions";
import { Router } from "express";
import { db, loginAuditTable, otpCodesTable, usersTable } from "@workspace/db";
import { and, eq, gt } from "drizzle-orm";
import { LoginBody, RegisterBody } from "@workspace/api-zod";
import {
  generateToken,
  getAuthUserFromRequest,
  getClientIp,
  hashPassword,
  isLegacyPasswordHash,
  verifyPassword,
} from "../lib/auth";

const router = Router();

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;

function formatUser(user: any) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    phone: user.phone,
    companyName: user.companyName,
    role: user.role,
    status: user.status,
    smsRate: Number(user.smsRate),
    permissions: getClientPermissions(user.permissions),
    balance: Number(user.balance),
    emailVerified: user.emailVerified ?? false,
    phoneVerified: user.phoneVerified ?? false,
    smppHost: user.smppHost ? "configured" : null,
    smppPort: user.smppPort ?? null,
    smppSystemId: user.smppSystemId ? "configured" : null,
    smppPassword: user.smppPassword ? "configured" : null,
    httpApiKey: user.httpApiKey
      ? can(user, "accessApiCredentials")
        ? user.httpApiKey
        : "configured"
      : null,
    createdAt: user.createdAt,
  };
}

function checkLoginRateLimit(key: string) {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_LOGIN_ATTEMPTS;
}

async function auditLogin(
  req: any,
  username: string,
  success: boolean,
  user: any | null,
  reason?: string,
) {
  await db.insert(loginAuditTable).values({
    userId: user?.id ?? null,
    username,
    success,
    role: user?.role ?? null,
    ipAddress: getClientIp(req),
    userAgent: req.headers["user-agent"] ?? null,
    reason: reason ?? null,
  });
}

const OTP_TTL_MS = 10 * 60 * 1000;

router.post("/auth/login", async (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const username = parsed.data.username.trim();
  const { password } = parsed.data;
  const rateKey = `${getClientIp(req)}:${username.toLowerCase()}`;
  if (!checkLoginRateLimit(rateKey)) {
    await auditLogin(req, username, false, null, "rate_limited");
    res
      .status(429)
      .json({ error: "Too many login attempts. Please try again later." });
    return;
  }

  const user = await lookup(username);
  const settings = user && (await policy(user.id));
  if (!user || !(await verifyPassword(password, user.password))) {
    await auditLogin(req, username, false, user ?? null, "invalid_credentials");
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  if (user.status === "suspended") {
    await auditLogin(req, username, false, user, "suspended");
    res
      .status(403)
      .json({ error: "Account suspended. Please contact your administrator." });
    return;
  }
  if (!(await secondFactor(user.id, settings, req.body.code))) {
    await auditLogin(req, username, false, user, "mfa");
    res
      .status(401)
      .json({ error: "Enter a fresh authenticator code", mfa: true });
    return;
  }
  if (isLegacyPasswordHash(user.password)) {
    await db
      .update(usersTable)
      .set({ password: await hashPassword(password) })
      .where(eq(usersTable.id, user.id));
  }
  await auditLogin(req, username, true, user);
  const token = await generateToken(user.id, settings);
  res.json({ token, user: formatUser(user) });
});

router.post("/auth/register", async (req, res) => {
  if (process.env.ENABLE_PUBLIC_REGISTRATION !== "true") {
    res.status(403).json({
      error:
        "Public registration is disabled. Please contact the administrator.",
    });
    return;
  }
  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const { username, password, email, phone } = parsed.data;
  const existing = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.username, username));
  if (existing.length > 0) {
    res.status(400).json({ error: "Username already taken" });
    return;
  }
  const [user] = await db
    .insert(usersTable)
    .values({
      username,
      password: await hashPassword(password),
      email,
      phone: phone ?? null,
      role: "client",
      status: "active",
      balance: "1000",
    })
    .returning();
  const token = await generateToken(user.id);
  res.status(201).json({ token, user: formatUser(user) });
});

router.get("/auth/me", async (req, res) => {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json(formatUser(user));
});

// Profile routes
router.get("/profile", async (req, res) => {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json(formatUser(user));
});

router.put("/profile", async (req, res) => {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { companyName, email, phone, currentPassword, newPassword } = req.body;
  const updates: Record<string, any> = {};

  if (companyName !== undefined) updates.companyName = companyName || null;

  if (email !== undefined && email !== user.email) {
    const exists = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, email));
    if (exists.length > 0 && exists[0].id !== user.id) {
      res.status(400).json({ error: "Email already in use" });
      return;
    }
    updates.email = email;
    updates.emailVerified = false;
  }

  if (phone !== undefined) {
    const cleaned = phone.replace(/\s+/g, "").replace(/^\+/, "");
    if (cleaned && !/^63\d{10}$/.test(cleaned)) {
      res.status(400).json({
        error: "Phone must be a valid Philippine number (e.g. 639171234567)",
      });
      return;
    }
    if (cleaned !== (user.phone ?? "").replace(/^\+/, "")) {
      updates.phone = cleaned ? cleaned : null;
      updates.phoneVerified = false;
    }
  }

  if (newPassword) {
    if (!currentPassword) {
      res.status(400).json({ error: "Current password is required" });
      return;
    }
    if (!(await verifyPassword(currentPassword, user.password))) {
      res.status(400).json({ error: "Current password is incorrect" });
      return;
    }
    if (newPassword.length < 10) {
      res
        .status(400)
        .json({ error: "New password must be at least 10 characters" });
      return;
    }
    updates.password = await hashPassword(newPassword);
  }

  if (Object.keys(updates).length === 0) {
    res.json(formatUser(user));
    return;
  }

  const [updated] = await db
    .update(usersTable)
    .set(updates)
    .where(eq(usersTable.id, user.id))
    .returning();
  res.json(formatUser(updated));
});

router.post("/profile/send-otp", async (req, res) => {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { type } = req.body;
  if (type !== "email" && type !== "phone") {
    res.status(400).json({ error: "type must be 'email' or 'phone'" });
    return;
  }
  if (type === "email" && !user.email) {
    res.status(400).json({ error: "No email on file" });
    return;
  }
  if (type === "phone" && !user.phone) {
    res.status(400).json({ error: "Add a phone number first" });
    return;
  }

  const code = String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  await db
    .delete(otpCodesTable)
    .where(
      and(eq(otpCodesTable.userId, user.id), eq(otpCodesTable.type, type)),
    );
  await db
    .insert(otpCodesTable)
    .values({ userId: user.id, type, code, expiresAt });

  // TODO: send via email/SMS service
  const destination = type === "email" ? user.email : user.phone;
  res.json({ message: `Verification code sent to ${destination}` });
});

router.post("/profile/verify-otp", async (req, res) => {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const { type, otp } = req.body;
  if (!type || !otp) {
    res.status(400).json({ error: "type and otp are required" });
    return;
  }

  const now = new Date();
  const [stored] = await db
    .select()
    .from(otpCodesTable)
    .where(
      and(
        eq(otpCodesTable.userId, user.id),
        eq(otpCodesTable.type, type),
        gt(otpCodesTable.expiresAt, now),
      ),
    );

  if (!stored) {
    res
      .status(400)
      .json({ error: "No valid OTP found. Please request a new code." });
    return;
  }
  if (stored.code !== String(otp).trim()) {
    res.status(400).json({ error: "Incorrect code. Please try again." });
    return;
  }

  await db.delete(otpCodesTable).where(eq(otpCodesTable.id, stored.id));

  const field =
    type === "email" ? { emailVerified: true } : { phoneVerified: true };
  const [updated] = await db
    .update(usersTable)
    .set(field)
    .where(eq(usersTable.id, user.id))
    .returning();
  res.json(formatUser(updated));
});

async function lookup(value: string) {
  const [account] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.username, value));
  if (account) return account;
  const [byEmail] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.email, value));
  return byEmail;
}
async function secondFactor(
  id: number,
  settings: Awaited<ReturnType<typeof policy>>,
  code: string,
) {
  if (!settings?.totp) return true;
  const now = Date.now();
  const offset = new TOTP({ secret: open(settings.totp) }).validate({
    token: String(code),
    window: 1,
    timestamp: now,
  });
  if (offset === null) return false;
  const step = Math.floor(now / 30000) + offset;
  return (
    (
      await db
        .update(security)
        .set({ lastStep: step })
        .where(
          and(
            eq(security.owner, id),
            eq(security.version, settings.version),
            lt(security.lastStep, step),
          ),
        )
        .returning()
    ).length > 0
  );
}
const googleKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs"),
);
async function googleSubject(token: string) {
  if (!process.env.GOOGLE_CLIENT_ID) return;
  try {
    const { payload } = await jwtVerify(token, googleKeys, {
      issuer: ["accounts.google.com", "https://accounts.google.com"],
      audience: process.env.GOOGLE_CLIENT_ID,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub"],
    });
    return payload.sub;
  } catch {
    return;
  }
}
router.get("/auth/options", (_, res) => {
  res.json({
    google: process.env.GOOGLE_CLIENT_ID,
    register: process.env.ENABLE_PUBLIC_REGISTRATION === "true",
  });
});
router.post("/auth/google", async (req, res) => {
  const sub = await googleSubject(req.body.credential);
  if (!sub || !checkLoginRateLimit("google:" + sub)) {
    res.sendStatus(401);
    return;
  }
  const [row] = await db
    .select()
    .from(security)
    .innerJoin(usersTable, eq(usersTable.id, security.owner))
    .where(eq(security.google, sub));
  if (!row || row.users.status !== "active") {
    res.status(401).json({ error: "Link Google in Account security first" });
    return;
  }
  const settings = await policy(row.users.id);
  if (
    settings?.google !== sub ||
    !(await secondFactor(row.users.id, settings, req.body.code))
  ) {
    res
      .status(401)
      .json({ error: "Enter a fresh authenticator code", mfa: true });
    return;
  }
  await auditLogin(req, row.users.username, true, row.users);
  res.json({
    token: await generateToken(row.users.id, settings),
    user: formatUser(row.users),
  });
});
router.post("/auth/reset", async (req, res) => {
  const { username, password, recovery } = req.body;
  if (
    typeof username !== "string" ||
    typeof password !== "string" ||
    password.length < 10 ||
    Buffer.byteLength(password) > 72 ||
    !recovery ||
    !checkLoginRateLimit("reset:" + username)
  ) {
    res.sendStatus(400);
    return;
  }
  const user = await lookup(username);
  const ok =
    user &&
    (await db.transaction(async (tx) => {
      const [changed] = await tx
        .update(security)
        .set({ recovery: null, version: sql`version+1` })
        .where(
          and(
            eq(security.owner, user.id),
            eq(security.recovery, digest(String(recovery))),
          ),
        )
        .returning();
      if (!changed) return false;
      await tx
        .update(usersTable)
        .set({ password: await hashPassword(password) })
        .where(eq(usersTable.id, user.id));
      return true;
    }));
  if (!ok) {
    res.status(401).json({ error: "Invalid account or recovery key" });
    return;
  }
  res.json({ ok });
});
router.get("/security", requireAuth, async (req, res) => {
  const settings = await policy((req as any).user.id);
  res.json({
    mfa: !!settings?.totp,
    linked: !!settings?.google,
    minutes: settings?.minutes ?? 720,
    recovery: !!settings?.recovery,
    google: process.env.GOOGLE_CLIENT_ID,
    secret: new Secret({ size: 20 }).base32,
  });
});
router.post("/security", requireAuth, async (req, res) => {
  const user = (req as any).user;
  const { action, password, code, secret, minutes, credential } = req.body;
  const current = await policy(user.id);
  if (
    !checkLoginRateLimit("security:" + user.id) ||
    !(await verifyPassword(String(password), user.password)) ||
    !(await secondFactor(user.id, current, code))
  ) {
    res
      .status(403)
      .json({ error: "Check your password and authenticator code" });
    return;
  }
  const change: Partial<typeof security.$inferInsert> = {
    version: (current?.version ?? 0) + 1,
  };
  let recovery;
  if (action === "recovery") {
    recovery = randomBytes(24).toString("hex");
    change.recovery = digest(recovery);
  } else if (action === "mfa") {
    if (current?.totp) change.totp = null;
    else if (
      /^[A-Z2-7]{32}$/.test(String(secret)) &&
      new TOTP({ secret }).validate({ token: String(code), window: 1 }) !== null
    )
      change.totp = seal(secret);
    else {
      res.status(400).json({ error: "Check authenticator setup" });
      return;
    }
  } else if (action === "google") {
    change.google = current?.google ? null : await googleSubject(credential);
    if (change.google === undefined) {
      res.sendStatus(400);
      return;
    }
  } else if (
    action === "sessions" &&
    Number.isInteger(minutes) &&
    minutes >= 5 &&
    minutes <= 1440
  )
    change.minutes = minutes;
  else {
    res.sendStatus(400);
    return;
  }
  const [saved] = await db
    .insert(security)
    .values({ owner: user.id, ...change })
    .onConflictDoUpdate({
      target: security.owner,
      set: change,
      setWhere: eq(security.version, current?.version ?? 0),
    })
    .returning();
  if (!saved) {
    res.sendStatus(409);
    return;
  }
  res.json({
    recovery,
    token: await generateToken(user.id, {
      minutes: saved.minutes,
      version: saved.version,
    }),
  });
});
export default router;
