BEGIN;
CREATE TABLE IF NOT EXISTS a2p_accounts (
 owner integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 product integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
 system_id text NOT NULL UNIQUE,
 http_hash text NOT NULL,
 smpp_hash text NOT NULL,
 enabled boolean NOT NULL DEFAULT false,
 allowed_ips text NOT NULL DEFAULT '',
 tps integer NOT NULL DEFAULT 1 CHECK(tps BETWEEN 1 AND 10),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS a2p_requests (
 id text PRIMARY KEY,
 owner integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 task integer NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
 request_key text,
 fingerprint text NOT NULL,
 protocol text NOT NULL,
 receipt_mode integer NOT NULL DEFAULT 0,
 receipt_sent_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE a2p_requests ADD COLUMN IF NOT EXISTS receipt_mode integer NOT NULL DEFAULT 0;
ALTER TABLE a2p_requests ADD COLUMN IF NOT EXISTS receipt_sent_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS a2p_owner_request_key ON a2p_requests(owner,request_key);
CREATE INDEX IF NOT EXISTS a2p_owner_created ON a2p_requests(owner,created_at);
COMMIT;
