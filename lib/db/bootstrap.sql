-- Fresh database only. Generated using Drizzle Kit export from lib/db/src/schema/index.ts.
-- Follow with b2b-migration.sql for release constraints and its migration marker.
BEGIN;
SET LOCAL search_path = public;

CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"company_name" text,
	"role" text DEFAULT 'client' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"sms_rate" numeric(10, 6) DEFAULT '0.250000' NOT NULL,
	"permissions" text DEFAULT '{"sendSms":true,"sendBulkSms":true,"uploadContacts":false,"viewDeliveryReports":true,"accessApiCredentials":false,"useSenderId":true,"exportReports":true}' NOT NULL,
	"balance" numeric(20, 6) DEFAULT '0' NOT NULL,
	"reserved_balance" numeric(20, 6) DEFAULT '0' NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"phone_verified" boolean DEFAULT false NOT NULL,
	"smpp_host" text,
	"smpp_port" text,
	"smpp_system_id" text,
	"smpp_password" text,
	"http_api_key" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);

CREATE TABLE "products" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" serial NOT NULL,
	"name" text NOT NULL,
	"spid" text NOT NULL,
	"type" text NOT NULL,
	"balance" numeric(20, 6) DEFAULT '0' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "channels" (
	"id" serial PRIMARY KEY NOT NULL,
	"product_id" integer,
	"name" text NOT NULL,
	"protocol" text NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"max_bindings" integer DEFAULT 5 NOT NULL,
	"channel_type" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"product_id" integer NOT NULL,
	"name" text NOT NULL,
	"message_content" text NOT NULL,
	"sender_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"total_recipients" integer DEFAULT 0 NOT NULL,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"delivered_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"cost" numeric(18, 6) DEFAULT '0' NOT NULL,
	"scheduled_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "message_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"task_id" integer NOT NULL,
	"product_id" integer NOT NULL,
	"recipient" text NOT NULL,
	"send_result" text DEFAULT 'submitted' NOT NULL,
	"fail_reason" text,
	"delivered_at" timestamp,
	"sending_at" timestamp,
	"finished_at" timestamp,
	"operator" text,
	"mnc" text,
	"delivery_latency" integer,
	"attempt_id" text,
	"in_flight" boolean DEFAULT false NOT NULL,
	"held" numeric(18, 6) DEFAULT '0' NOT NULL,
	"segments" integer DEFAULT 1 NOT NULL,
	"next_poll_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cost" numeric(18, 6) DEFAULT '0.250000' NOT NULL,
	"message_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "message_records_attempt_id_unique" UNIQUE("attempt_id")
);

CREATE TABLE "billing_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"product_id" integer NOT NULL,
	"task_id" integer,
	"adjustment_key" text,
	"message_record_id" integer,
	"balance_after" numeric(20, 6),
	"type" text NOT NULL,
	"amount" numeric(18, 6) NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "billing_records_adjustment_key_unique" UNIQUE("adjustment_key"),
	CONSTRAINT "billing_records_message_record_id_unique" UNIQUE("message_record_id")
);

CREATE TABLE "login_audit" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"username" text NOT NULL,
	"success" boolean NOT NULL,
	"role" text,
	"ip_address" text,
	"user_agent" text,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "otp_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"type" text NOT NULL,
	"code" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "archives" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner" integer NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"payload" text NOT NULL,
	"digest" text NOT NULL
);

CREATE TABLE "connections" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" integer NOT NULL,
	"data" jsonb NOT NULL,
	"secret" text NOT NULL
);

CREATE TABLE "dispatch_details" (
	"record" integer PRIMARY KEY NOT NULL,
	"gateway" text NOT NULL,
	"content" text NOT NULL,
	"sender" text NOT NULL,
	"estimate" text NOT NULL
);

CREATE TABLE "studio_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner" integer NOT NULL,
	"created" timestamp with time zone DEFAULT now(),
	"action" text NOT NULL
);

CREATE TABLE "inbound_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner" integer NOT NULL,
	"gateway" text NOT NULL,
	"provider_id" text,
	"phone" text NOT NULL,
	"body" text NOT NULL,
	"opt_out" boolean NOT NULL,
	"received" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed" timestamp with time zone
);

CREATE TABLE "jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" integer NOT NULL,
	"task" integer NOT NULL,
	"data" jsonb NOT NULL,
	"unit_rate" numeric(10, 6),
	"unallocated" numeric(20, 6) DEFAULT '0' NOT NULL,
	"due" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"error" text
);

CREATE TABLE "security" (
	"owner" integer PRIMARY KEY NOT NULL,
	"totp" text,
	"google" text,
	"recovery" text,
	"version" integer DEFAULT 0 NOT NULL,
	"minutes" integer DEFAULT 720 NOT NULL,
	"lastStep" integer DEFAULT 0,
	CONSTRAINT "security_google_unique" UNIQUE("google")
);

CREATE TABLE "studio" (
	"owner" integer PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"data" jsonb NOT NULL
);

CREATE TABLE "a2p_accounts" (
	"owner" integer NOT NULL,
	"product" integer NOT NULL,
	"system_id" text PRIMARY KEY NOT NULL,
	"name" text DEFAULT 'Legacy integration' NOT NULL,
	"account_type" text DEFAULT 'BOTH' NOT NULL,
	"product_type" text DEFAULT 'SMS' NOT NULL,
	"http_hash" text NOT NULL,
	"smpp_hash" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"allowed_ips" text DEFAULT '' NOT NULL,
	"tps" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "a2p_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" integer NOT NULL,
	"task" integer NOT NULL,
	"app_id" text,
	"request_key" text,
	"fingerprint" text NOT NULL,
	"protocol" text NOT NULL,
	"receipt_mode" integer DEFAULT 0 NOT NULL,
	"receipt_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "a2p_requests_task_unique" UNIQUE("task")
);

CREATE TABLE "registration_otps" (
	"email" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL
);

ALTER TABLE "products" ADD CONSTRAINT "products_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "message_records" ADD CONSTRAINT "message_records_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "message_records" ADD CONSTRAINT "message_records_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "billing_records" ADD CONSTRAINT "billing_records_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "billing_records" ADD CONSTRAINT "billing_records_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "billing_records" ADD CONSTRAINT "billing_records_message_record_id_message_records_id_fk" FOREIGN KEY ("message_record_id") REFERENCES "public"."message_records"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "login_audit" ADD CONSTRAINT "login_audit_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "otp_codes" ADD CONSTRAINT "otp_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "archives" ADD CONSTRAINT "archives_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "connections" ADD CONSTRAINT "connections_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "dispatch_details" ADD CONSTRAINT "dispatch_details_record_message_records_id_fk" FOREIGN KEY ("record") REFERENCES "public"."message_records"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "studio_events" ADD CONSTRAINT "studio_events_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_task_tasks_id_fk" FOREIGN KEY ("task") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "security" ADD CONSTRAINT "security_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "studio" ADD CONSTRAINT "studio_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "a2p_accounts" ADD CONSTRAINT "a2p_accounts_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "a2p_accounts" ADD CONSTRAINT "a2p_accounts_product_products_id_fk" FOREIGN KEY ("product") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "a2p_requests" ADD CONSTRAINT "a2p_requests_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "a2p_requests" ADD CONSTRAINT "a2p_requests_task_tasks_id_fk" FOREIGN KEY ("task") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "idx_products_user_id" ON "products" USING btree ("user_id");
CREATE INDEX "idx_tasks_product_id" ON "tasks" USING btree ("product_id");
CREATE INDEX "idx_tasks_created_at" ON "tasks" USING btree ("created_at");
CREATE INDEX "records_due_poll" ON "message_records" USING btree ("send_result","next_poll_at","id");
CREATE INDEX "records_provider_id" ON "message_records" USING btree ("message_id");
CREATE INDEX "idx_message_records_product_id" ON "message_records" USING btree ("product_id");
CREATE INDEX "idx_message_records_task_id" ON "message_records" USING btree ("task_id");
CREATE INDEX "idx_message_records_send_result" ON "message_records" USING btree ("send_result");
CREATE INDEX "idx_message_records_created_at" ON "message_records" USING btree ("created_at");
CREATE INDEX "idx_login_audit_user_id" ON "login_audit" USING btree ("user_id");
CREATE INDEX "idx_login_audit_created_at" ON "login_audit" USING btree ("created_at");
CREATE INDEX "idx_otp_codes_user_type" ON "otp_codes" USING btree ("user_id","type");
CREATE INDEX "orbit_archives_owner" ON "archives" USING btree ("owner","id");
CREATE INDEX "orbit_events_owner" ON "studio_events" USING btree ("owner","id");
CREATE INDEX "orbit_inbound_owner" ON "inbound_messages" USING btree ("owner","id");
CREATE UNIQUE INDEX "orbit_inbound_provider" ON "inbound_messages" USING btree ("gateway","provider_id");
CREATE INDEX "orbit_jobs_due" ON "jobs" USING btree ("status","due");
CREATE INDEX "orbit_jobs_task" ON "jobs" USING btree ("task");
CREATE INDEX "a2p_accounts_owner" ON "a2p_accounts" USING btree ("owner");
CREATE UNIQUE INDEX "a2p_app_request_key" ON "a2p_requests" USING btree ("app_id","request_key");
CREATE INDEX "a2p_owner_created" ON "a2p_requests" USING btree ("owner","created_at");

ALTER TABLE "a2p_accounts" ADD CONSTRAINT "a2p_accounts_tps_check" CHECK ("tps" BETWEEN 1 AND 10);

COMMIT;
