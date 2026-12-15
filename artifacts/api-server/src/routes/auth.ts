import { randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { TOTP, Secret } from "otpauth";
import { seal, open, digest } from "../lib/vault";
import { policy, requireAuth, validNewPassword } from "../lib/auth";
import {
  emailConfigured,
  normalizeEmail,
  issueEmailOtp,
  consumeEmailOtp,
} from "../lib/email-otp";
import { security } from "@workspace/db";
import { lt, sql } from "drizzle-orm";
import { can, getClientPermissions } from "@workspace/api-zod/permissions";
import { Router } from "express";
import { db, loginAuditTable, usersTable } from "@workspace/db";
import { and, eq, or } from "drizzle-orm";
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

router.post("/auth/register/send-otp", async (req, res) => {
  if (process.env.ENABLE_PUBLIC_REGISTRATION !== "true") {
    res.sendStatus(403);
    return;
  }
  const email = normalizeEmail(req.body?.email);
  if (!email) {
    res.status(400).json({ error: "Enter a valid email" });
    return;
  }
  if (!checkLoginRateLimit("register-ip:" + getClientIp(req))) {
    res.status(429).json({ error: "Too many verification attempts" });
    return;
  }
  const result = await issueEmailOtp("registration:" + email, email);
  if (result !== "sent") {
    res
      .status(result === "rate" ? 429 : 503)
      .json({
        error:
          result === "rate"
            ? "Wait one minute before resending"
            : "Email delivery unavailable",
      });
    return;
  }
  res.json({ message: "Verification code sent" });
});
router.post("/auth/register", async (req, res) => {
  if (process.env.ENABLE_PUBLIC_REGISTRATION !== "true") {
    res
      .status(403)
      .json({
        error:
          "Public registration is disabled. Please contact the administrator.",
      });
    return;
  }
  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid registration" });
    return;
  }
  const { password, phone } = parsed.data,
    username = parsed.data.username.trim(),
    email = normalizeEmail(parsed.data.email);
  if (
    !/^[A-Za-z0-9_.-]{3,40}$/.test(username) ||
    !email ||
    !validNewPassword(password)
  ) {
    res
      .status(400)
      .json({
        error:
          "Use a valid email, username (3–40 characters), and password of 10–72 UTF-8 bytes",
      });
    return;
  }
  if (!checkLoginRateLimit("register-confirm:" + getClientIp(req))) {
    res.sendStatus(429);
    return;
  }
  const result = await db.transaction(async (tx) => {
    if (!(await consumeEmailOtp(tx, "registration:" + email, req.body.otp)))
      return { error: "Invalid or expired email verification code" };
    const [existing] = await tx
      .select()
      .from(usersTable)
      .where(
        or(
          sql`lower(${usersTable.username})=${username.toLowerCase()}`,
          sql`lower(${usersTable.email})=${email}`,
        ),
      );
    if (existing) return { error: "Account already exists. Sign in instead." };
    const [user] = await tx
      .insert(usersTable)
      .values({
        username,
        password: await hashPassword(password),
        email,
        phone: phone || null,
        role: "client",
        status: "active",
        balance: "0",
        emailVerified: true,
        permissions: JSON.stringify({
          ...getClientPermissions({}),
          sendSms: false,
          sendBulkSms: false,
          accessApiCredentials: false,
        }),
      })
      .onConflictDoNothing()
      .returning();
    return user ? { user } : { error: "Account already exists" };
  });
  if (!result.user) {
    res.status(400).json({ error: result.error });
    return;
  }
  res
    .status(201)
    .json({
      token: await generateToken(result.user.id),
      user: formatUser(result.user),
    });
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
    if (!validNewPassword(newPassword)) {
      res.status(400).json({ error: "New password must be 10–72 UTF-8 bytes" });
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
    res.sendStatus(401);
    return;
  }
  if (req.body.type !== "email") {
    res
      .status(503)
      .json({ error: "Phone verification provider not configured" });
    return;
  }
  const email = normalizeEmail(user.email);
  if (!email) {
    res.sendStatus(400);
    return;
  }
  const result = await issueEmailOtp(`profile:${user.id}:${email}`, email);
  if (result !== "sent") {
    res
      .status(result === "rate" ? 429 : 503)
      .json({ error: "Email verification unavailable or recently requested" });
    return;
  }
  res.json({ message: "Verification code sent" });
});
router.post("/profile/verify-otp", async (req, res) => {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    res.sendStatus(401);
    return;
  }
  if (req.body.type !== "email") {
    res.sendStatus(503);
    return;
  }
  const result = await db.transaction(async (tx) => {
    if (
      !(await consumeEmailOtp(
        tx,
        `profile:${user.id}:${normalizeEmail(user.email)}`,
        req.body.otp,
      ))
    )
      return null;
    const [updated] = await tx
      .update(usersTable)
      .set({ emailVerified: true })
      .where(and(eq(usersTable.id, user.id), eq(usersTable.email, user.email)))
      .returning();
    return updated;
  });
  if (!result) {
    res.status(400).json({ error: "Invalid or expired code" });
    return;
  }
  res.json({ message: "Email verified", user: formatUser(result) });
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
async function googleIdentity(token: string) {
  if (!process.env.GOOGLE_CLIENT_ID) return;
  try {
    const { payload } = await jwtVerify(token, googleKeys, {
      issuer: ["accounts.google.com", "https://accounts.google.com"],
      audience: process.env.GOOGLE_CLIENT_ID,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub"],
    });
    return payload;
  } catch {
    return;
  }
}
async function googleSubject(token: string) {
  return (await googleIdentity(token))?.sub;
}
router.get("/auth/options", (_, res) => {
  const nonce = randomBytes(24).toString("base64url");
  res.cookie("orbit_google_nonce", nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth/google",
    maxAge: 10 * 60 * 1000,
  });
  res.set("Cache-Control", "no-store");
  res.json({
    google: process.env.GOOGLE_CLIENT_ID,
    register:
      process.env.ENABLE_PUBLIC_REGISTRATION === "true" && emailConfigured(),
    googleNonce: nonce,
  });
});
router.post("/auth/google", async (req, res) => {
  const identity = await googleIdentity(req.body.credential);
  const nonce = req.headers.cookie
    ?.split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith("orbit_google_nonce="))
    ?.split("=")[1];
  const sub = identity?.sub;
  if (!nonce || identity?.nonce !== nonce) {
    res
      .status(401)
      .json({ error: "Google sign-in expired; reload and try again" });
    return;
  }
  if (!sub || !checkLoginRateLimit("google:" + sub)) {
    res.sendStatus(401);
    return;
  }
  let [row] = await db
    .select()
    .from(security)
    .innerJoin(usersTable, eq(usersTable.id, security.owner))
    .where(eq(security.google, sub));
  if (
    !row &&
    process.env.ENABLE_PUBLIC_REGISTRATION === "true" &&
    identity?.email_verified === true
  ) {
    const email = normalizeEmail(identity.email);
    const authoritative =
      email.endsWith("@gmail.com") || typeof identity.hd === "string";
    if (email && authoritative) {
      const created = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(usersTable)
          .where(sql`lower(${usersTable.email})=${email}`);
        if (existing) return null;
        const [u] = await tx
          .insert(usersTable)
          .values({
            username: "google_" + randomBytes(8).toString("hex"),
            email,
            password: await hashPassword(randomBytes(32).toString("base64url")),
            emailVerified: true,
            role: "client",
            balance: "0",
            permissions: JSON.stringify({
              ...getClientPermissions({}),
              sendSms: false,
              sendBulkSms: false,
              accessApiCredentials: false,
            }),
          })
          .onConflictDoNothing()
          .returning();
        if (!u) return null;
        await tx.insert(security).values({ owner: u.id, google: sub });
        return u;
      });
      if (created) {
        const [linked] = await db
          .select()
          .from(security)
          .innerJoin(usersTable, eq(usersTable.id, security.owner))
          .where(eq(security.google, sub));
        row = linked;
      }
    }
  }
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
  res.clearCookie("orbit_google_nonce", { path: "/api/auth/google" });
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
