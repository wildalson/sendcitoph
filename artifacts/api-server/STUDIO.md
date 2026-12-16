# SendcitoPH studio

The studio shares the SendcitoPH PostgreSQL database and account system. Follow the [database setup and upgrade instructions](../../deploy/README.md#apply-the-schema) before starting the API.


- Keep the API running for scheduled campaigns, automation, and scheduled backups.
- Set a persistent `AUTH_TOKEN_SECRET` (or `SESSION_SECRET`). Set a persistent `ORBIT_VAULT_KEY` before storing live gateway credentials or backups. Changing the vault key prevents existing data from being decrypted.
- For Google sign-in, configure `GOOGLE_CLIENT_ID` and authorize the frontend origin in the Google web application. The account security screen is for password changes. Existing linked accounts can still use Google sign-in.
- Sandbox sends use no carrier credits. Live usage depends on the provider contract. The client composer estimates charges using the configured customer rate per segment. Operator billing tracks provider costs using destination rates and personalized segments. The account reserves funds at enqueue time and posts a debit only on confirmed delivery. Failed attempts release the hold.
- Add every primary and backup server to `ORBIT_GATEWAY_HOSTS`. Use a host for HTTPS on port 443 and a host with an explicit port for SMPP, plain HTTP or other HTTPS ports. Studio supports single-segment SMPP messages.
- Existing providers with a configured receipt token can post delivery updates to `/api/receipts/{gateway-id}` with the configured Bearer receipt token and JSON `messageId` and `status` (delivered or failed). To forward an incoming SMS, send JSON `recipient` (the phone number that sent the reply), `body` and a unique provider `messageId` to the same endpoint. SendcitoPH suppresses STOP requests and deduplicates repeat opt-outs carrying the same message ID.
- You can reschedule or cancel a campaign until the worker claims it. A rescheduled paused campaign stays paused until resumed.
- A campaign interrupted after handoff may have an unknown provider outcome. Check provider records before sending it again.
- Studio backups include custom gateways and workspace settings. Use an off-site PostgreSQL backup for account and transaction recovery. Keep encrypted exports and the vault key in separate storage.


## Sender IDs

In **Admin → Sender IDs**, search by client, company, gateway or ID and filter allocations by status. Choose a client and open the workspace to add an ID. Record the carrier approval, countries, optional gateway and optional last valid date. An empty gateway permits any compatible route for the client. The expiry date is inclusive in Philippine time. Suspend an ID temporarily or revoke it to retain its entry for review. A pending or rejected allocation cannot send.

Client campaigns, automations, HTTP and SMPP submissions require an exact approved ID, including in simulations. All eligible recipients must be covered. The worker checks each recipient again before dispatch. Revocation cannot recall a supplier request already in flight.

## Operator and client accounts

Operators use the admin console to manage client access, balances, routes, Sender ID requests, provider billing and backups. Open a client account and choose **Manage Sender IDs** to record an approval. Set the client's SMS rate per segment in **Account Details**. Under **Configure provider routes**, choose the transport and enter the primary address first. Separate backup addresses with commas. Use one route per aggregator account, with the same credentials across all its hosts. Sandbox saves stay paused.

- **SMPP** accepts a list such as `192.0.2.10, 192.0.2.11`, a shared port, system ID and password. Enter a system type if the aggregator specifies one. The adapter binds as a transceiver. The aggregator controls its bind and throughput limits.
- **HTTP API** accepts URLs or hosts, an API key, a secret and an optional App ID. The primary URL determines the transport. A bare primary host uses HTTPS. To use plain HTTP, enter the full `http://` URL. In `api.example.test:8443/send, backup.example.test` the backup inherits port 8443 and the path `/send`. To use a different path, supply the complete backup URL. All backup URLs must match the primary protocol.
- Keep TLS on for SMPP when available. Plain HTTP and SMPP without TLS send credentials and messages unencrypted. Use them only over a protected private connection with a provider that explicitly requires them.
- The server tries backups in order on connection failure. It stops after an explicit rejection or an uncertain submission. Check provider records before retrying an uncertain outcome. Operator edits are recorded on the client’s activity history.

Clients use their own messaging portal. The server selects the route automatically. Select an approved Sender ID in Compose before sending. The list reflects all eligible destinations and the scheduled date. Only operators can change allocations. Live SMS requires subscribed audience contacts. To run a test environment that never sends live SMS, set `ORBIT_SANDBOX_ONLY=true` on the API. The permissions on the client account control sending, bulk sending, contact imports, automation, delivery reports, exports and Sender ID access.

## Sending messages

- Enter numbers separated by commas, such as `+639171234567, 9281234567`. Clients with bulk sending can load the first column from a file directly into Compose. This does not add anyone to Audience or change their consent.
- Download the CSV template and replace all example rows. Enter one mobile number per row in column A without a header. Importing contacts into Audience requires **Upload Contacts** permission. Existing contact files with a phone header and named profile columns are still supported.
- Submit SMS copy for approval before sending. The portal reminds the sender and enforces a maximum of 160 characters including personalization. Encoding may still require multiple segments.
- Schedule and reschedule in Philippine time (UTC+8). Reports export to CSV. Amounts are displayed to two decimal places. The ledger retains its original precision.
