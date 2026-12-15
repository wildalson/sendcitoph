const cataloguedBooleanSettings = [
  "ORBIT_SANDBOX_ONLY",
  "ORBIT_A2P_ENABLED",
  "ENABLE_PUBLIC_REGISTRATION",
] as const;

const affectedSecrets = [
  "AUTH_TOKEN_SECRET",
  "ORBIT_VAULT_KEY",
  "ORBIT_A2P_SECRET",
  "ORBIT_EMAIL_OTP_SECRET",
] as const;

export function readAllowedOrigins(env: NodeJS.ProcessEnv): string[] {
  return (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function parseUrl(value: string | undefined) {
  try {
    return value ? new URL(value) : undefined;
  } catch {
    return undefined;
  }
}

function isPort(value: string | undefined) {
  return (
    !!value &&
    /^\d{1,5}$/.test(value) &&
    Number(value) > 0 &&
    Number(value) <= 65535
  );
}

function isSecret(value: string | undefined) {
  return (
    !!value &&
    Buffer.byteLength(value) >= 32 &&
    new Set(value).size >= 12 &&
    !/^(?:replace[_ -]|change[_ -]?me|example[_ -]|placeholder|<)/i.test(value)
  );
}

export function validateServerConfig(env: NodeJS.ProcessEnv) {
  const isProduction = env.NODE_ENV === "production";
  const host = env.HOST || (isProduction ? "127.0.0.1" : "0.0.0.0");
  const errors: string[] = [];
  if (!isPort(env.PORT)) errors.push("PORT must be between 1 and 65535");
  if (isProduction) {
    if (host !== "127.0.0.1" && host !== "::1")
      errors.push("HOST must be loopback for the production reverse proxy");
    const databaseUrl = parseUrl(env.DATABASE_URL);
    if (
      !databaseUrl ||
      !["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
      databaseUrl.pathname.length < 2
    )
      errors.push("DATABASE_URL must be a PostgreSQL URL with a database name");
    const origins = readAllowedOrigins(env);
    if (
      !origins.length ||
      origins.some((origin) => {
        const url = parseUrl(origin);
        return url?.protocol !== "https:" || url.origin !== origin;
      })
    )
      errors.push(
        "ALLOWED_ORIGINS must list exact HTTPS origins without trailing slashes",
      );

    if (env.ORBIT_SANDBOX_ONLY === undefined)
      errors.push("ORBIT_SANDBOX_ONLY must explicitly be true or false");
    for (const key of cataloguedBooleanSettings) {
      if (env[key] !== undefined && !["true", "false"].includes(env[key]!))
        errors.push(`${key} must be true or false`);
    }

    // Match existing secret selection exactly so upgrades can retain encrypted data and keys.
    const authSecret = env.AUTH_TOKEN_SECRET || env.SESSION_SECRET;
    const effectiveSecrets = {
      AUTH_TOKEN_SECRET: authSecret,
      ORBIT_VAULT_KEY: env.ORBIT_VAULT_KEY || authSecret,
      ORBIT_A2P_SECRET: env.ORBIT_A2P_SECRET || authSecret,
      ORBIT_EMAIL_OTP_SECRET:
        env.ORBIT_EMAIL_OTP_SECRET || env.AUTH_TOKEN_SECRET,
    };
    for (const key of affectedSecrets) {
      const required =
        key === "AUTH_TOKEN_SECRET" ||
        key === "ORBIT_VAULT_KEY" ||
        (key === "ORBIT_A2P_SECRET" && env.ORBIT_A2P_ENABLED === "true") ||
        (key === "ORBIT_EMAIL_OTP_SECRET" &&
          (env.RESEND_API_KEY || env.ENABLE_PUBLIC_REGISTRATION === "true"));
      if ((required || env[key]) && !isSecret(effectiveSecrets[key]))
        errors.push(`${key} must use a strong secret of at least 32 bytes`);
    }
    if (
      (env.RESEND_API_KEY ||
        env.ORBIT_EMAIL_FROM ||
        env.ENABLE_PUBLIC_REGISTRATION === "true") &&
      (!env.RESEND_API_KEY?.trim() || !env.ORBIT_EMAIL_FROM?.trim())
    )
      errors.push(
        "Email OTP requires both RESEND_API_KEY and ORBIT_EMAIL_FROM",
      );

    if (env.ORBIT_SMPP_PORT) {
      if (
        !isPort(env.ORBIT_SMPP_PORT) ||
        Number(env.ORBIT_SMPP_PORT) === Number(env.PORT)
      )
        errors.push(
          "ORBIT_SMPP_PORT must be a valid TCP port distinct from PORT",
        );
      if (!env.ORBIT_SMPP_TLS_KEY || !env.ORBIT_SMPP_TLS_CERT)
        errors.push(
          "ORBIT_SMPP_PORT requires ORBIT_SMPP_TLS_KEY and ORBIT_SMPP_TLS_CERT",
        );
    }
  }
  if (errors.length)
    throw new Error(`Invalid server configuration: ${errors.join("; ")}`);
  return { host, port: Number(env.PORT), isProduction };
}
