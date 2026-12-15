# SendcitoPH studio

The studio shares the SendcitoPH PostgreSQL database and account system. Follow the [database setup and upgrade instructions](../../deploy/README.md#apply-the-schema) before starting the API.


- Keep the API running for scheduled campaigns, automation, and scheduled backups.
- Set a persistent `AUTH_TOKEN_SECRET` (or `SESSION_SECRET`). Set a persistent `ORBIT_VAULT_KEY` before storing live gateway credentials or backups. Changing the vault key prevents existing data from being decrypted.
- For Google sign-in, configure `GOOGLE_CLIENT_ID` and authorize the frontend origin in the Google web application. The account security screen is for password changes. Existing linked accounts can still use Google sign-in.
- Sandbox sends use no carrier credits. Live usage depends on the provider contract. The client composer estimates charges using the configured customer rate per segment. Operator billing tracks provider costs using destination rates and personalized segments. The account reserves funds at enqueue time and posts a debit only on confirmed delivery. Failed attempts release the hold.
- Add only trusted HTTPS hosts or SMPP host:port pairs to the comma-separated `ORBIT_GATEWAY_HOSTS` allowlist. New SMPP connections use verified TLS. Confirm the host and TLS port with the aggregator before activation. Studio supports single-segment SMPP messages.
- Existing providers with a configured receipt token can post delivery updates to `/api/receipts/{gateway-id}` with the configured Bearer receipt token and JSON `messageId` and `status` (delivered or failed). To forward an incoming SMS, send JSON `recipient` (the phone number that sent the reply), `body` and a unique provider `messageId` to the same endpoint. SendcitoPH suppresses STOP requests and deduplicates repeat opt-outs carrying the same message ID.
- You can reschedule or cancel a campaign until the worker claims it. A rescheduled paused campaign stays paused until resumed.
- A campaign interrupted after handoff may have an unknown provider outcome. Check provider records before sending it again.
- Studio backups include custom gateways and workspace settings. Use an off-site PostgreSQL backup for account and transaction recovery. Keep encrypted exports and the vault key in separate storage.


## Operator and client accounts

Operators use the admin console to manage client access, balances, routes, Sender ID requests, provider billing and backups. Open a client account and choose **Manage Sender IDs** to record an approval. Set the client's SMS rate per segment in **Account Details**. Under **Configure provider routes**, enter the SMPP host, port, system ID and password. Enter an App ID only if required by the aggregator. The HTTPS option accepts an endpoint URL, API key and secret. Sandbox saves stay paused. Operator edits are recorded on the client’s activity history.

Clients use their own messaging portal. The server selects the route automatically. For new routes the aggregator supplies the default sender. Only operators can change Sender IDs. Live SMS requires subscribed audience contacts. To run a test environment that never sends live SMS, set `ORBIT_SANDBOX_ONLY=true` on the API. The permissions on the client account control sending, bulk sending, contact imports, automation, delivery reports, exports and Sender ID access.

## Sending messages

- Enter numbers separated by commas, such as `+639171234567, 9281234567`. Clients with bulk sending can load the first column from a file directly into Compose. This does not add anyone to Audience or change their consent.
- Download the CSV template and replace all example rows. Enter one mobile number per row in column A without a header. Importing contacts into Audience requires **Upload Contacts** permission. Existing contact files with a phone header and named profile columns are still supported.
- Submit SMS copy for approval before sending. The portal reminds the sender and enforces a maximum of 160 characters including personalization. Encoding may still require multiple segments.
- Schedule and reschedule in Philippine time (UTC+8). Reports export to CSV. Amounts are displayed to two decimal places. The ledger retains its original precision.
