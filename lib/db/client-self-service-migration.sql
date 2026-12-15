BEGIN;
ALTER TABLE a2p_accounts ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT 'Legacy integration';
ALTER TABLE a2p_accounts ADD COLUMN IF NOT EXISTS account_type text NOT NULL DEFAULT 'BOTH';
ALTER TABLE a2p_accounts ADD COLUMN IF NOT EXISTS product_type text NOT NULL DEFAULT 'SMS';
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) WHERE c.conrelid='a2p_accounts'::regclass AND c.contype='p' AND a.attname='owner') THEN
  ALTER TABLE a2p_accounts DROP CONSTRAINT a2p_accounts_pkey;
  ALTER TABLE a2p_accounts ADD PRIMARY KEY (system_id);
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS a2p_accounts_owner ON a2p_accounts(owner);
ALTER TABLE a2p_requests ADD COLUMN IF NOT EXISTS app_id text;
UPDATE a2p_requests r SET app_id=a.system_id FROM a2p_accounts a WHERE r.app_id IS NULL AND a.owner=r.owner AND a.product=(SELECT product_id FROM tasks WHERE id=r.task);
DROP INDEX IF EXISTS a2p_owner_request_key;
CREATE UNIQUE INDEX IF NOT EXISTS a2p_app_request_key ON a2p_requests(app_id,request_key);
ALTER TABLE message_records ADD COLUMN IF NOT EXISTS sending_at timestamp;
ALTER TABLE message_records ADD COLUMN IF NOT EXISTS finished_at timestamp;
ALTER TABLE message_records ADD COLUMN IF NOT EXISTS operator text;
ALTER TABLE message_records ADD COLUMN IF NOT EXISTS mnc text;
CREATE TABLE IF NOT EXISTS registration_otps (email text PRIMARY KEY, code_hash text NOT NULL, expires_at timestamptz NOT NULL, sent_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0);
COMMIT;
