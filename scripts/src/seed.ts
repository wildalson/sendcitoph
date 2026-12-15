import bcrypt from "bcryptjs";

class BootstrapError extends Error {}

const bootstrapVersion = "initial-admin-v1";

async function readPassword() {
  if (process.stdin.isTTY)
    throw new BootstrapError(
      "Supply the admin password on stdin using the setup in deploy/README.md.",
    );

  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    chunks.push(bytes);
    length += bytes.length;
    if (length > 72)
      throw new BootstrapError(
        "The admin password must fit within 72 UTF-8 bytes.",
      );
  }
  const password = Buffer.concat(chunks).toString("utf8");
  if (
    [...password].length < 16 ||
    new Set(password).size < 8 ||
    /[\r\n\0]/.test(password)
  )
    throw new BootstrapError(
      "Use a unique admin password of at least 16 characters without line breaks.",
    );
  return password;
}

async function provisionAdmin() {
  const username =
    process.env.SENDCITO_ADMIN_USERNAME?.trim().toLowerCase() ?? "";
  const email = process.env.SENDCITO_ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  if (!/^[a-z0-9_.-]{3,40}$/.test(username))
    throw new BootstrapError(
      "Set SENDCITO_ADMIN_USERNAME to a username of 3 to 40 valid characters.",
    );
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new BootstrapError(
      "Set SENDCITO_ADMIN_EMAIL to the operator's email address.",
    );
  if (!process.env.DATABASE_URL)
    throw new BootstrapError(
      "Set DATABASE_URL to the intended SendcitoPH database.",
    );

  const password = await readPassword();
  if (password.toLowerCase().includes(username))
    throw new BootstrapError(
      "The admin password must not include the username.",
    );
  const hash = await bcrypt.hash(password, 12);

  const { pool } = await import("@workspace/db");
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL search_path = public");
      await client.query("SET LOCAL statement_timeout = '10s'");
      const { rows } = await client.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_xact_lock(1396920320, 1) AS acquired",
      );
      if (!rows[0]?.acquired)
        throw new BootstrapError(
          "Stop the SendcitoPH worker and retry admin provisioning.",
        );

      const migration = await client.query(
        "SELECT 1 FROM sendcito_migrations WHERE version = 'b2b-v1'",
      );
      if (!migration.rowCount)
        throw new BootstrapError(
          "Apply the SendcitoPH B2B migration before provisioning an administrator.",
        );

      const existing = await client.query(
        `SELECT 1 FROM users WHERE role = 'admin' OR lower(username) = $1 OR lower(email) = $2
         UNION ALL SELECT 1 FROM sendcito_migrations WHERE version = $3
         LIMIT 1`,
        [username, email, bootstrapVersion],
      );
      if (existing.rowCount)
        throw new BootstrapError(
          "Administrator provisioning already completed or the supplied identity is in use.",
        );

      await client.query(
        `INSERT INTO users (username, email, password, role, status, permissions)
         VALUES ($1, $2, $3, 'admin', 'active', '{}')`,
        [username, email, hash],
      );
      await client.query(
        "INSERT INTO sendcito_migrations (version) VALUES ($1)",
        [bootstrapVersion],
      );
      await client.query("COMMIT");
      console.log(
        "Initial administrator created. Sign in and configure an authenticator.",
      );
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

try {
  await provisionAdmin();
} catch (error) {
  console.error(
    error instanceof BootstrapError
      ? error.message
      : "Administrator provisioning failed. Check the database target, migrations, and access permissions.",
  );
  process.exitCode = 1;
}
