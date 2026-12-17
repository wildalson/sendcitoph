# SendcitoPH studio

The studio shares the SendcitoPH PostgreSQL database and account system. Follow the [database setup and upgrade instructions](../../deploy/README.md#apply-the-schema) before starting the API.


- Keep the API running for scheduled campaigns, automation, and scheduled backups.
- Set a persistent `AUTH_TOKEN_SECRET` (or `SESSION_SECRET`). Set a persistent `ORBIT_VAULT_KEY` before storing live gateway credentials or backups. Changing the vault key prevents existing data from being decrypted.
- For Google sign-in, configure `GOOGLE_CLIENT_ID` and authorize the frontend origin in the Google web application. The account security screen is for password changes. Existing linked accounts can still use Google sign-in.
- Sandbox sends use no carrier credits. Live usage depends on the provider contract. The client composer estimates charges using the configured customer rate per segment. Operator billing tracks provider costs using destination rates and personalized segments. The account reserves funds at enqueue time and posts a debit only on confirmed delivery. Failed attempts release the hold.
- Open a workspace to send a campaign, view recent tasks, or review that project’s message records and net charges. Workspaces share a client wallet, contacts and assigned gateways. A workspace is for reporting and organization within a client account. Use separate client accounts for access isolation.
- An approved sender is available for assignment. Only the SID assigned to the gateway is used. When blank, the upstream provider supplies a generic SID. The final sender seen by the handset may be unavailable.
- SMPP success is a positive submission acknowledgement with a provider ID. No delivery receipt is requested or polled. Failed submissions are refunded once. A missing or ambiguous response needs reconciliation before any retry.
- Admins configure outgoing aggregator endpoints directly in the gateway editor. Studio supports single-segment SMPP messages.
- Existing providers with a configured receipt token can post delivery updates to `/api/receipts/{gateway-id}` with the configured Bearer receipt token and JSON `messageId` and `status` (delivered or failed). To forward an incoming SMS, send JSON `recipient` (the phone number that sent the reply), `body` and a unique provider `messageId` to the same endpoint. SendcitoPH suppresses STOP requests and deduplicates repeat opt-outs carrying the same message ID.
- You can reschedule or cancel a campaign until the worker claims it. A rescheduled paused campaign stays paused until resumed.
- A campaign interrupted after handoff may have an unknown provider outcome. Check provider records before sending it again.
- Studio backups include custom gateways and workspace settings. Use an off-site PostgreSQL backup for account and transaction recovery. Keep encrypted exports and the vault key in separate storage.


## Operator and client accounts

Operators use the admin console to manage client access, balances, routes, Sender ID requests, provider billing and backups. Open a client account and choose **Manage Sender IDs** to record an approval. Set the client's SMS rate per segment in **Account Details**. Under **Configure provider routes**, choose the transport and enter the primary address first. Separate backup addresses with commas. Use one route per aggregator account, with the same credentials across all its hosts. Sandbox saves stay paused.

- **SMPP** accepts public hosts such as `smpp.example.com, backup.example.com`, one shared port, a system ID and a password. Enter a system type if the aggregator specifies one. The adapter binds as a transceiver. The aggregator controls its bind and throughput limits.
- **SMPP plaintext** in the admin editor means the gateway sends login credentials, phone numbers and message content without encryption. Use the aggregator’s plain SMPP port. Setting `SENDCITO_PLAIN_SMPP_ROUTES=all` on the API server applies this to existing and new outbound routes, including backup hosts. Without this setting, new routes use TLS. Deployments can also restrict plain SMPP to specific routes with comma-separated `routeUUID@IPv4:port` entries and a saved `smppTls` value of `false`. These individual exceptions require one public IPv4 address per route.
- **HTTP API** accepts public HTTPS URLs or hosts, an API key, a secret and an optional App ID. A bare host uses HTTPS. In `api.example.test:8443/send, backup.example.test` the backup inherits port 8443 and the path `/send`. To use a different path, supply the complete HTTPS backup URL.
- SendcitoPH checks public IPs and DNS answers on all connections. For TLS connections, use a hostname or IP address that matches the aggregator’s certificate. Saving a route does not test credentials. Client API source IP restrictions are separate.
- The server tries backups in order on connection failure. It stops after an explicit rejection or an uncertain submission. Check provider records before retrying an uncertain outcome. Operator edits are recorded on the client’s activity history.

In the **SID** column, select **Set SID** or click the existing SID. Give the gateway an optional client-facing name, then choose an approved Sender ID or keep the aggregator default. Use **Add approved SID** only after confirming the aggregator approved it for that gateway. If the same SID is approved for two gateways, confirm the approval separately on each gateway. Manage the approval's coverage or expiry in **Manage Sender IDs**.

In Compose, clients can keep **Automatic** routing or select a gateway assigned to their account. The Sender ID is read-only. A specific gateway stays selected for drafts and scheduled messages. If that gateway becomes unavailable, the send fails without switching to a different gateway. The gateway's own backup hosts remain available. Sandbox clients can simulate a saved gateway without a provider submission or charge.

Live SMS requires an active gateway. Clients can type or import authorized numbers directly in Compose without creating contacts first. Saved lists use subscribed contacts. The system skips pending and blocked contacts and checks their status again at dispatch. Send Now deducts the client rate for all segments immediately. Scheduled messages reserve funds until dispatch. Pending messages remain charged. If a message fails, the wallet refunds its segments at the original rate. To run a test environment that never sends live SMS, set `ORBIT_SANDBOX_ONLY=true` on the API. The permissions on the client account control sending, bulk sending, contact imports, automation, delivery reports, exports and Sender ID access.

## Sending messages

- Enter numbers separated by commas, such as `+639171234567, 9281234567`. Clients with bulk sending can load the first column from a file directly into Compose. This does not add anyone to Audience or change their consent.
- Download the CSV template and replace all example rows. Enter one mobile number per row in column A without a header. Importing contacts into Audience requires **Upload Contacts** permission. Existing contact files with a phone header and named profile columns are still supported.
- Submit SMS copy for approval before sending. The portal reminds the sender and enforces a maximum of 160 characters including personalization. Encoding may still require multiple segments.
- Schedule and reschedule in Philippine time (UTC+8). Reports export to CSV. Amounts are displayed to two decimal places. The ledger retains its original precision.
