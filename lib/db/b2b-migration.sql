-- Run after client-self-service-migration.sql with workers stopped, including on existing b2b-v1 databases.
-- Re-running never resets balances or re-establishes released reservations.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL search_path = public;
SELECT pg_advisory_xact_lock(1396920320, 1);
CREATE TABLE IF NOT EXISTS sendcito_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM sendcito_migrations WHERE version = 'b2b-v1') THEN RETURN; END IF;
 IF EXISTS (SELECT 1 FROM jobs WHERE status IN ('Scheduled','Paused','Sending')) THEN
   RAISE EXCEPTION 'Drain or cancel pre-upgrade jobs, including paused jobs. Reconcile interrupted Sending jobs with the provider first.';
 END IF;
 IF EXISTS (SELECT 1 FROM users WHERE sms_rate < 0 OR balance < 0) THEN
   RAISE EXCEPTION 'Review negative legacy rates and balances before migrating prepaid clients.';
 END IF;
 ALTER TABLE users ALTER COLUMN balance TYPE numeric(20,6), ADD COLUMN IF NOT EXISTS reserved_balance numeric(20,6) NOT NULL DEFAULT 0;
 ALTER TABLE products ALTER COLUMN balance TYPE numeric(20,6);
 ALTER TABLE jobs ADD COLUMN IF NOT EXISTS unit_rate numeric(10,6), ADD COLUMN IF NOT EXISTS unallocated numeric(20,6) NOT NULL DEFAULT 0;
 ALTER TABLE message_records ADD COLUMN IF NOT EXISTS attempt_id text UNIQUE,
   ADD COLUMN IF NOT EXISTS in_flight boolean NOT NULL DEFAULT false,
   ADD COLUMN IF NOT EXISTS held numeric(18,6) NOT NULL DEFAULT 0,
   ADD COLUMN IF NOT EXISTS segments integer NOT NULL DEFAULT 1,
   ADD COLUMN IF NOT EXISTS next_poll_at timestamptz NOT NULL DEFAULT now();
 ALTER TABLE billing_records ADD COLUMN IF NOT EXISTS message_record_id integer UNIQUE REFERENCES message_records(id),
   ADD COLUMN IF NOT EXISTS adjustment_key text UNIQUE, ADD COLUMN IF NOT EXISTS balance_after numeric(20,6);
 -- Link only unambiguous historical charges. Never replay them or manufacture a debit.
 WITH candidates AS (
   SELECT b.id AS bill_id, m.id AS record_id, count(*) over (partition by b.id) AS per_bill, count(*) over (partition by m.id) AS per_record
   FROM billing_records b JOIN message_records m ON b.task_id=m.task_id AND b.product_id=m.product_id
   AND b.description='Delivered SMS: '||m.message_id WHERE b.type='sms' AND b.message_record_id IS NULL
 )
 UPDATE billing_records b SET message_record_id=c.record_id FROM candidates c WHERE b.id=c.bill_id AND c.per_bill=1 AND c.per_record=1;
 UPDATE message_records SET held=cost WHERE send_result IN ('submitted','unknown') AND cost>0 AND attempt_id IS NULL;
 UPDATE users u SET reserved_balance=r.amount FROM (
   SELECT p.user_id,sum(m.held) amount FROM message_records m JOIN products p ON p.id=m.product_id WHERE m.held>0 GROUP BY p.user_id
 ) r WHERE r.user_id=u.id;
 IF EXISTS (SELECT 1 FROM users WHERE balance < reserved_balance) THEN
   RAISE EXCEPTION 'Outstanding pre-upgrade submissions exceed funded credit. Reconcile or top up before migrating.';
 END IF;
 ALTER TABLE users ADD CONSTRAINT sendcito_positive_credit CHECK (balance >= reserved_balance AND reserved_balance >= 0 AND sms_rate >= 0);
 ALTER TABLE jobs ADD CONSTRAINT sendcito_job_credit CHECK (unallocated>=0 AND unit_rate>=0);
 ALTER TABLE message_records ADD CONSTRAINT sendcito_record_credit CHECK (held>=0 AND segments>0);
 CREATE INDEX IF NOT EXISTS records_due_poll ON message_records(send_result,next_poll_at,id);
 CREATE INDEX IF NOT EXISTS dispatch_details_by_gateway ON dispatch_details(gateway,record);
 CREATE INDEX IF NOT EXISTS records_provider_id ON message_records(message_id);
 CREATE INDEX IF NOT EXISTS billing_by_product ON billing_records(product_id,created_at);
 CREATE INDEX IF NOT EXISTS jobs_by_owner ON jobs(owner,status);
 INSERT INTO sendcito_migrations(version) VALUES ('b2b-v1');
END $$;
-- Applies to existing b2b-v1 installations too. Never re-seed revoked IPs.
CREATE TABLE IF NOT EXISTS gateway_ip_allowlist (
  id serial PRIMARY KEY,
  destination text NOT NULL UNIQUE,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
