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
import { sql } from "drizzle-orm";
import { getClientPermissions } from "@workspace/api-zod/permissions";
import { Router, type Request, type Response } from "express";
import { db, loginAuditTable, usersTable } from "@workspace/db";
import { and, eq, or } from "drizzle-orm";
import { LoginBody, RegisterBody } from "@workspace/api-zod";
import {
  generateToken,
  getAuthUserFromRequest,
  getAuthSessionFromRequest,
  revokeUserSessions,
  getClientIp,
  hashPassword,
  isLegacyPasswordHash,
  verifyPassword,
} from "../lib/auth";

const router = Router();

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;
const MAX_RATE_KEYS = 20_000;
let nextRateCleanup = 0;
router.use(["/auth", "/profile", "/security"], (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

function formatUser(user: typeof usersTable.$inferSelect) {
  return {
    id: user.id,
    username: user.username,
    email: user.email ?? "",
    phone: user.phone,
    companyName: user.companyName,
    role: user.role,
    status: user.status,
    smsRate: Number(user.smsRate),
    permissions: getClientPermissions(user.permissions),
    balance: Number(user.balance),
    emailVerified: user.emailVerified ?? false,
    phoneVerified: user.phoneVerified ?? false,
    createdAt: user.createdAt,
  };
}

function checkLoginRateLimit(key: string, max = MAX_LOGIN_ATTEMPTS) {
  const now = Date.now();
  if (now >= nextRateCleanup) {
    for (const [tracked, entry] of loginAttempts) {
      if (entry.resetAt <= now) loginAttempts.delete(tracked);
    }
    nextRateCleanup = now + 60_000;
  }
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    if (!entry && loginAttempts.size >= MAX_RATE_KEYS) return false;
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}

async function auditLogin(
  req: Request,
  username: string,
  success: boolean,
  user: typeof usersTable.$inferSelect | null,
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
  if (
    !username ||
    username.length > 254 ||
    Buffer.byteLength(password) > 4096
  ) {
    res.status(400).json({ error: "Invalid credentials" });
    return;
  }
  const ip = getClientIp(req);
  if (
    !checkLoginRateLimit("login-ip:" + ip, 32) ||
    !checkLoginRateLimit(`login:${ip}:${username.toLowerCase()}`)
  ) {
    await auditLogin(req, username, false, null, "rate_limited");
    res
      .status(429)
      .json({ error: "Too many login attempts. Please try again later." });
    return;
  }

  const account = await lookup(username);
  const user = account?.user;
  const settings = account?.settings ?? undefined;
  if (!user || !(await verifyPassword(password, user.password))) {
    await auditLogin(req, username, false, user ?? null, "invalid_credentials");
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  if (user.status !== "active") {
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
  if (
    isLegacyPasswordHash(user.password) &&
    Buffer.byteLength(password) <= 72
  ) {
    await db
      .update(usersTable)
      .set({ password: await hashPassword(password) })
      .where(
        and(eq(usersTable.id, user.id), eq(usersTable.password, user.password)),
      );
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
    res.status(result === "rate" ? 429 : 503).json({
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
    res.status(403).json({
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
    res.status(400).json({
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
  res.status(201).json({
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
  const session = await getAuthSessionFromRequest(req);
  if (!session) {
    res.sendStatus(401);
    return;
  }
  const { user, settings } = session;
  const { companyName, email, phone, currentPassword, newPassword, code } =
    req.body ?? {};
  const updates: Partial<typeof usersTable.$inferInsert> = {};
  if (companyName !== undefined) {
    if (typeof companyName !== "string" || companyName.length > 160) {
      res
        .status(400)
        .json({ error: "Enter a company name of up to 160 characters" });
      return;
    }
    updates.companyName = companyName.trim() || null;
  }
  if (email !== undefined) {
    const normalized = normalizeEmail(email);
    if (!normalized) {
      res.status(400).json({ error: "Enter a valid email address" });
      return;
    }
    if (normalized !== normalizeEmail(user.email)) {
      const [existing] = await db
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(sql`lower(${usersTable.email}) = ${normalized}`)
        .limit(1);
      if (existing) {
        res.status(409).json({ error: "Email already in use" });
        return;
      }
      updates.email = normalized;
      updates.emailVerified = false;
    }
  }
  if (phone !== undefined) {
    const cleaned =
      typeof phone === "string" && phone.replace(/\s+/g, "").replace(/^\+/, "");
    if (cleaned === false || (cleaned && !/^63\d{10}$/.test(cleaned))) {
      res.status(400).json({
        error: "Phone must be a valid Philippine number (e.g. 639171234567)",
      });
      return;
    }
    if (cleaned !== (user.phone ?? "").replace(/^\+/, "")) {
      updates.phone = cleaned || null;
      updates.phoneVerified = false;
    }
  }
  if (newPassword !== undefined && !validNewPassword(newPassword)) {
    res.status(400).json({ error: "New password must be 10–72 UTF-8 bytes" });
    return;
  }
  const credentialsChanged =
    updates.email !== undefined || newPassword !== undefined;
  if (
    credentialsChanged &&
    (!checkLoginRateLimit("profile-auth:" + user.id) ||
      !(await verifyPassword(currentPassword, user.password)) ||
      !(await secondFactor(user.id, settings ?? undefined, code)))
  ) {
    res.status(403).json({
      error: settings?.totp
        ? "Confirm your current password and authenticator code"
        : "Confirm your current password",
      mfa: !!settings?.totp,
    });
    return;
  }
  if (newPassword !== undefined)
    updates.password = await hashPassword(newPassword);
  if (Object.keys(updates).length === 0) {
    res.json(formatUser(user));
    return;
  }

  try {
    const result = await db.transaction(async (tx) => {
      const [account] = await tx
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, user.id))
        .for("update");
      const current = await policy(user.id, tx);
      if (
        !account ||
        account.status !== "active" ||
        (current?.version ?? 0) !== (settings?.version ?? 0)
      )
        return null;
      const [updated] = await tx
        .update(usersTable)
        .set(updates)
        .where(eq(usersTable.id, user.id))
        .returning();
      const refreshed = credentialsChanged
        ? await revokeUserSessions(tx, user.id)
        : null;
      return { updated, refreshed };
    });
    if (!result) {
      res.status(409).json({
        error: "Account changed. Sign in again before making changes.",
      });
      return;
    }
    res.json({
      ...formatUser(result.updated),
      ...(result.refreshed
        ? { token: await generateToken(user.id, result.refreshed) }
        : {}),
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    res.status(409).json({ error: "Email already in use" });
  }
});

function isUniqueViolation(error: unknown): boolean {
  const postgres = error as { code?: string; cause?: { code?: string } } | null;
  return postgres?.code === "23505" || postgres?.cause?.code === "23505";
}

function profileOtpKey(
  session: NonNullable<Awaited<ReturnType<typeof getAuthSessionFromRequest>>>,
) {
  return `profile:${session.user.id}:${session.settings?.version ?? 0}:${normalizeEmail(session.user.email)}`;
}
router.post("/profile/send-otp", async (req, res) => {
  const session = await getAuthSessionFromRequest(req);
  if (!session) {
    res.sendStatus(401);
    return;
  }
  if (req.body?.type !== "email") {
    res
      .status(503)
      .json({ error: "Phone verification provider not configured" });
    return;
  }
  const email = normalizeEmail(session.user.email);
  if (!email || session.user.emailVerified) {
    res.status(400).json({ error: "No unverified email address" });
    return;
  }
  if (!checkLoginRateLimit("profile-otp:" + session.user.id)) {
    res.sendStatus(429);
    return;
  }
  const result = await issueEmailOtp(profileOtpKey(session), email);
  if (result !== "sent") {
    res
      .status(result === "rate" ? 429 : 503)
      .json({ error: "Email verification unavailable or recently requested" });
    return;
  }
  res.json({ message: "Verification code sent" });
});

router.post("/profile/verify-otp", async (req, res) => {
  const session = await getAuthSessionFromRequest(req);
  if (!session) {
    res.sendStatus(401);
    return;
  }
  if (req.body?.type !== "email") {
    res
      .status(503)
      .json({ error: "Phone verification provider not configured" });
    return;
  }
  const { user, settings } = session;
  const result = await db.transaction(async (tx) => {
    const [account] = await tx
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, user.id))
      .for("update");
    const current = await policy(user.id, tx);
    if (
      !account ||
      account.status !== "active" ||
      account.email !== user.email ||
      (current?.version ?? 0) !== (settings?.version ?? 0)
    )
      return null;
    if (!(await consumeEmailOtp(tx, profileOtpKey(session), req.body.otp)))
      return null;
    const [updated] = await tx
      .update(usersTable)
      .set({ emailVerified: true })
      .where(eq(usersTable.id, user.id))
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
  const accountQuery = () =>
    db
      .select({ user: usersTable, settings: security })
      .from(usersTable)
      .leftJoin(security, eq(security.owner, usersTable.id));
  const [account] = await accountQuery().where(eq(usersTable.username, value));
  if (account) return account;
  const email = normalizeEmail(value);
  if (!email) return;
  const candidates = await accountQuery()
    .where(sql`lower(${usersTable.email}) = ${email}`)
    .limit(2);
  return candidates.length === 1 ? candidates[0] : undefined;
}
async function secondFactor(
  id: number,
  settings: Awaited<ReturnType<typeof policy>>,
  code: unknown,
) {
  if (!settings?.totp) return true;
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return false;
  const now = Date.now();
  const offset = new TOTP({ secret: open(settings.totp) }).validate({
    token: code,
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
            sql`coalesce(${security.lastStep}, 0) < ${step}`,
          ),
        )
        .returning()
    ).length > 0
  );
}
const googleKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs"),
);
async function googleIdentity(token: unknown) {
  if (
    !process.env.GOOGLE_CLIENT_ID ||
    typeof token !== "string" ||
    token.length > 8192
  )
    return;
  try {
    const { payload } = await jwtVerify(token, googleKeys, {
      issuer: ["accounts.google.com", "https://accounts.google.com"],
      audience: process.env.GOOGLE_CLIENT_ID,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub", "iat"],
      maxTokenAge: "10m",
    });
    return payload;
  } catch {
    return;
  }
}
const googleSignInPath = "/api/auth/google";
const googleLinkPath = "/api/security";
function writeGoogleNonce(res: Response, name: string, path: string) {
  if (!process.env.GOOGLE_CLIENT_ID) return;
  const nonce = randomBytes(24).toString("base64url");
  res.cookie(name, nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path,
    maxAge: 10 * 60 * 1000,
  });
  return nonce;
}
function readGoogleNonce(req: Request, name: string) {
  const prefix = name + "=";
  return req.headers.cookie
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}
router.get("/auth/options", (_, res) => {
  const nonce = writeGoogleNonce(res, "orbit_google_nonce", googleSignInPath);
  res.json({
    google: process.env.GOOGLE_CLIENT_ID,
    register:
      process.env.ENABLE_PUBLIC_REGISTRATION === "true" && emailConfigured(),
    googleNonce: nonce,
  });
});
router.post("/auth/google", async (req, res) => {
  if (!checkLoginRateLimit("google-ip:" + getClientIp(req), 32)) {
    res.sendStatus(429);
    return;
  }
  const nonce = readGoogleNonce(req, "orbit_google_nonce");
  const identity = nonce
    ? await googleIdentity(req.body?.credential)
    : undefined;
  const sub = identity ? identity.sub : undefined;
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
  const settings = row.security;
  if (
    settings?.google !== sub ||
    !(await secondFactor(row.users.id, settings, req.body.code))
  ) {
    res
      .status(401)
      .json({ error: "Enter a fresh authenticator code", mfa: true });
    return;
  }
  res.clearCookie("orbit_google_nonce", { path: googleSignInPath });
  await auditLogin(req, row.users.username, true, row.users);
  res.json({
    token: await generateToken(row.users.id, settings),
    user: formatUser(row.users),
  });
});
router.post("/auth/reset", async (req, res) => {
  const { username, password, recovery } = req.body ?? {};
  if (
    typeof username !== "string" ||
    !username.trim() ||
    username.length > 254 ||
    !validNewPassword(password) ||
    typeof recovery !== "string" ||
    !/^[a-f0-9]{48}$/.test(recovery)
  ) {
    res
      .status(400)
      .json({ error: "Enter your username, a new password, and recovery key" });
    return;
  }
  const ip = getClientIp(req);
  if (
    !checkLoginRateLimit("reset-ip:" + ip, 16) ||
    !checkLoginRateLimit(`reset:${ip}:${username.trim().toLowerCase()}`)
  ) {
    res.sendStatus(429);
    return;
  }
  const account = await lookup(username.trim());
  const ok =
    account &&
    (await db.transaction(async (tx) => {
      const { user } = account;
      const [current] = await tx
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, user.id))
        .for("update");
      if (!current || current.status !== "active") return false;
      const [changed] = await tx
        .update(security)
        .set({ recovery: null, version: sql`${security.version} + 1` })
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
    googleLinkNonce: !settings?.google
      ? writeGoogleNonce(res, "orbit_google_link_nonce", googleLinkPath)
      : undefined,
    mfa: !!settings?.totp,
    linked: !!settings?.google,
    minutes: settings?.minutes ?? 720,
    recovery: !!settings?.recovery,
    google: process.env.GOOGLE_CLIENT_ID,
    secret: new Secret({ size: 20 }).base32,
  });
});
router.post("/security", async (req, res) => {
  const session = await getAuthSessionFromRequest(req);
  if (!session) {
    res.sendStatus(401);
    return;
  }
  const { user, settings } = session;
  const { action, password, code, secret, minutes, credential } =
    req.body ?? {};
  const current = settings ?? undefined;
  if (
    !checkLoginRateLimit("security:" + user.id) ||
    !(await verifyPassword(password, user.password)) ||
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
    if (current?.totp) {
      change.totp = null;
      change.lastStep = 0;
    } else {
      const now = Date.now();
      const valid = typeof secret === "string" && /^[A-Z2-7]{32}$/.test(secret);
      const offset =
        valid && typeof code === "string" && /^\d{6}$/.test(code)
          ? new TOTP({ secret }).validate({
              token: code,
              timestamp: now,
              window: 1,
            })
          : null;
      if (offset === null) {
        res.status(400).json({ error: "Check authenticator setup" });
        return;
      }
      change.totp = seal(secret);
      change.lastStep = Math.floor(now / 30000) + offset;
    }
  } else if (action === "google") {
    if (current?.google) {
      change.google = null;
    } else {
      const nonce = readGoogleNonce(req, "orbit_google_link_nonce");
      const identity = await googleIdentity(credential);
      if (!identity?.sub || !nonce || identity.nonce !== nonce) {
        res.status(400).json({
          error:
            "Google linking expired. Refresh Account security and try again.",
        });
        return;
      }
      change.google = identity.sub;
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
  const saved = await db
    .transaction(async (tx) => {
      const [account] = await tx
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, user.id))
        .for("update");
      const latest = await policy(user.id, tx);
      if (
        !account ||
        account.status !== "active" ||
        (latest?.version ?? 0) !== (current?.version ?? 0)
      )
        return null;
      const [updated] = await tx
        .insert(security)
        .values({ owner: user.id, ...change })
        .onConflictDoUpdate({
          target: security.owner,
          set: change,
          setWhere: eq(security.version, current?.version ?? 0),
        })
        .returning();
      return updated;
    })
    .catch((error) => {
      if (isUniqueViolation(error)) return null;
      throw error;
    });
  if (!saved) {
    res.sendStatus(409);
    return;
  }
  if (action === "google") {
    res.clearCookie("orbit_google_link_nonce", { path: googleLinkPath });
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
