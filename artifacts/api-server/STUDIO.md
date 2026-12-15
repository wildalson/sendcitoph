# SendcitoPH studio

The studio uses the existing PostgreSQL database and account system. Apply [studio-migration.sql](../../lib/db/studio-migration.sql) to an existing SendcitoPH database before starting the new server. The migration adds tables and indexes. New databases can use the complete Drizzle schema.

- Keep the API running for scheduled campaigns, automation, and scheduled backups.
- Set a persistent `AUTH_TOKEN_SECRET` (or `SESSION_SECRET`). Set a persistent `ORBIT_VAULT_KEY` before storing live gateway credentials or backups. Changing the vault key prevents existing data from being decrypted.
- For Google sign-in, configure `GOOGLE_CLIENT_ID` and authorize the frontend origin in the Google web application. Link Google to an existing account from Settings → Account security.
- Sandbox sends use no carrier credits. Live usage depends on the provider contract. The client composer estimates charges using the configured customer rate per segment. Operator billing tracks provider costs using destination rates and personalized segments. The account reserves funds at enqueue time and posts a debit only on confirmed delivery. Failed attempts release the hold.
- Add only trusted HTTPS hosts or SMPP host:port pairs to the comma-separated `ORBIT_GATEWAY_HOSTS` allowlist. Laaffic uses its fixed endpoint. SMPP supports single-segment messages in Studio.
- Custom providers can post delivery updates to `/api/receipts/{gateway-id}` with the configured Bearer receipt token and JSON `messageId` and `status` (delivered or failed). To forward an incoming SMS, send JSON `recipient` (the phone number that sent the reply), `body` and a unique provider `messageId` to the same endpoint. SendcitoPH suppresses STOP requests and deduplicates repeat opt-outs carrying the same message ID. Laaffic routes also poll delivery reports.
- You can reschedule or cancel a campaign until the worker claims it. A rescheduled paused campaign stays paused until resumed.
- A campaign interrupted after handoff may have an unknown provider outcome. Check provider records before sending it again.
- Studio backups include custom gateways and workspace settings. Use an off-site PostgreSQL backup for account and transaction recovery. Keep encrypted exports and the vault key in separate storage.


## Operator and client accounts

Operators use the admin console to manage client access, balances, routes, Sender ID requests, provider billing, support and backups. Open a client’s account and choose **Manage messaging** to configure that client’s routes or review campaigns and reports. Operator edits are recorded on the client’s activity history.

Clients use their own messaging portal. The server selects routes by priority, and the default sender comes from the assigned gateway. Only operators can change Sender IDs. Live SMS requires subscribed audience contacts. To run a test environment that never sends live SMS, set `ORBIT_SANDBOX_ONLY=true` on the API. The permissions on the client account control sending, bulk sending, contact imports, automation, delivery reports, exports and Sender ID access.
