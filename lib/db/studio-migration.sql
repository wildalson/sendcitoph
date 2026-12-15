BEGIN;

CREATE TABLE IF NOT EXISTS "archives" (
  "id" serial PRIMARY KEY NOT NULL,
  "owner" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "name" text NOT NULL,
  "created" timestamp with time zone DEFAULT now() NOT NULL,
  "payload" text NOT NULL,
  "digest" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "connections" (
  "id" text PRIMARY KEY NOT NULL,
  "owner" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "data" jsonb NOT NULL,
  "secret" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "dispatch_details" (
  "record" integer PRIMARY KEY NOT NULL REFERENCES "message_records"("id") ON DELETE CASCADE,
  "gateway" text NOT NULL,
  "content" text NOT NULL,
  "sender" text NOT NULL,
  "estimate" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "studio_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "owner" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "created" timestamp with time zone DEFAULT now(),
  "action" text NOT NULL
);
CREATE TABLE IF NOT EXISTS "jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "owner" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "task" integer NOT NULL REFERENCES "tasks"("id") ON DELETE CASCADE,
  "data" jsonb NOT NULL,
  "due" timestamp with time zone NOT NULL,
  "status" text NOT NULL,
  "error" text
);
CREATE TABLE IF NOT EXISTS "security" (
  "owner" integer PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "totp" text,
  "google" text,
  "recovery" text,
  "version" integer DEFAULT 0 NOT NULL,
  "minutes" integer DEFAULT 720 NOT NULL,
  "lastStep" integer DEFAULT 0,
  CONSTRAINT "security_google_unique" UNIQUE("google")
);
CREATE TABLE IF NOT EXISTS "studio" (
  "owner" integer PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "revision" integer NOT NULL,
  "data" jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS orbit_jobs_due ON jobs (status, due);
CREATE INDEX IF NOT EXISTS orbit_jobs_task ON jobs (task);
CREATE INDEX IF NOT EXISTS orbit_archives_owner ON archives (owner, id);
CREATE INDEX IF NOT EXISTS orbit_events_owner ON studio_events (owner, id);

CREATE TABLE IF NOT EXISTS inbound_messages (
  id serial PRIMARY KEY,
  owner integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gateway text NOT NULL,
  provider_id text,
  phone text NOT NULL,
  body text NOT NULL,
  opt_out boolean NOT NULL,
  received timestamptz NOT NULL DEFAULT now(),
  reviewed timestamptz
);
CREATE INDEX IF NOT EXISTS orbit_inbound_owner ON inbound_messages (owner, id);
CREATE UNIQUE INDEX IF NOT EXISTS orbit_inbound_provider ON inbound_messages (gateway, provider_id);

COMMIT;
