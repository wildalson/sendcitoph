-- Apply once with dispatch paused. No balance, ledger, or delivery timestamps change.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
-- Only prepaid SMPP submissions with a real provider ID qualify.
-- Older held records, ambiguous writes and pending HTTP sends retain their status.
UPDATE message_records AS m SET send_result = 'accepted'
FROM dispatch_details AS d
JOIN connections AS c ON c.id = d.gateway
JOIN products AS p ON p.user_id = c.owner
WHERE d.record = m.id AND p.id = m.product_id AND c.data->>'protocol' = 'SMPP'
  AND m.send_result = 'submitted' AND NOT m.in_flight AND m.held = 0
  AND m.attempt_id IS NOT NULL AND trim(m.message_id) <> '' AND m.message_id <> m.attempt_id
  AND EXISTS (SELECT 1 FROM billing_records b
              WHERE b.adjustment_key = 'sms:send:' || m.task_id::text
                AND b.product_id = m.product_id AND b.task_id = m.task_id AND b.type = 'sms');
COMMIT;
