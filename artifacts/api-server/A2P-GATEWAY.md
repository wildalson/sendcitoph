# SendcitoPH — customer integrations (pilot)

## Architecture and scope

Customer HTTP / TLS SMPP -> authenticate and admit -> persisted SendcitoPH job + stable SendcitoPH ID -> existing operator-managed route + supplier -> delivery report -> client status query / SMPP receipt. Customer credentials are unrelated to legacy supplier fields in the client account. The platform is disabled by default. Existing client reports and billing remain in place; campaigns are de-emphasized, not removed.

### References and design decisions

- [Infobip SMPP](https://www.infobip.com/docs/developer-resources/telecom-protocols/smpp): protocol binds, dedicated credentials, IP restrictions, TLS and delivery receipts.
- [Infobip reporting](https://www.infobip.com/docs/sms/reports-and-insights): delivery monitoring and message-level diagnostics.
- [Sinch delivery reports](https://developers.sinch.com/docs/sms/api-reference/sms/delivery-reports/getdeliveryreportbybatchid): distinguish local queue, downstream dispatch and delivery outcomes.
- [Twilio lifecycle callbacks](https://www.twilio.com/docs/messaging/guides/outbound-message-status-in-status-callbacks): separate acceptance from delivery, eventually add signed HTTP callbacks.

## Operator setup (do not run on production without staging and backup)

1. Back up PostgreSQL and follow the [migration sequence](../../deploy/README.md#apply-the-schema) for your installed version.
2. Create the client's workspace, set the SMS rate in Account Details and configure an upstream route in Admin → Clients → Configure provider routes. Allocate at least one carrier-approved Sender ID to the client and enable Sender ID access. For live submissions, enable an approved upstream route. Its protocol can differ from the client API protocol. Gateway credentials stay private to the operator. Enable `Send SMS` and `API Credentials` in Admin -> Clients. Use a stable `ORBIT_A2P_SECRET` (random, secret, separate from production source control). Keep `ORBIT_A2P_ENABLED=false` until intentional activation. Never use demo passwords in production.
3. Admin -> Client API Provisioning (or client detail): choose HTTP or SMPP, the client, exact source IPs, admission limit, and whether integration is enabled. The operator creates credentials and copies the secret once; a client can only view assigned connection metadata. Rotation invalidates both previous secrets. Give the credentials to the client securely. Disabling integration denies future sends and lookups, including established SMPP connections; queued sends are rechecked before dispatch. An already-in-flight provider request cannot be revoked.
4. HTTP uses the TLS reverse proxy at the site's host. Do not expose the Express API directly. The existing Express setup trusts one proxy, so Nginx must overwrite forwarded client-IP headers and no untrusted hops may be allowed to reach the API. Verify correct client IPs before allowing traffic. Set `ORBIT_SMPP_PORT`, `ORBIT_SMPP_HOST`, `ORBIT_SMPP_TLS_KEY` and `ORBIT_SMPP_TLS_CERT` only when ready to accept TLS SMPP. The default listener host is loopback; configure the interface and firewall explicitly. Require static client source IPs and network-level allowlisting. Certificates must be valid for the hostname provided to clients.
5. Use `ORBIT_SANDBOX_ONLY=true` in an isolated staging environment with no production credentials. Test the real protocol clients and DLRs against simulated or approved test recipients before switching to live. Sandbox simulated states are never delivered/billed. No changes to production billing rules are made by the migration.

## HTTP client API

`POST /api/v1/messages`

Authorization: `Bearer <API_KEY.API_SECRET>` (issued by the operator), `Idempotency-Key: <unique-reference>` (1–128 allowed characters: letters, digits, underscore, dot, colon, hyphen), `Content-Type: application/json`

```json
{"to":"+639XXXXXXXXX","from":"YourSID","text":"Your authorized message","consent":true}
```

HTTP 202 returns `{ "messageId": "<uuid>", "duplicate": false, "status": "accepted" }`. This is only local durable acceptance. Reuse the exact same key and message if the HTTP submission response did not arrive; returns 200 and original ID without adding another job. A different body with the same key returns 409. Other errors: 400 input, 401 invalid credentials, 403 suspended/disabled/unauthorized, 402 insufficient available credit, 422 invalid recipient/route/content/consent, 429 rate/queue limit, 503 unavailable.

`GET /api/v1/messages/:messageId` with same authorization returns only messages owned by that client. Status may be queued, processing, submitted, delivered, failed, unknown, or simulated. Provider ID is internal; never confuse submit acknowledgement with delivery. Unknown outcomes require operator reconciliation, not blind retransmission. HTTP push callbacks are not implemented yet; poll this endpoint with backoff. There is a 1,200 requests/minute per IP ingress limiter plus a per-account admission limit (1–10/sec) and queue cap (100 active jobs). This is not an end-to-end throughput SLA.

## SMPP 3.4 client connection

- TLS (`ssmpp://`), `bind_transceiver` (required for delivery receipts) or `bind_transmitter` (submission and query only); one bind per client per process; static source IP required. Send `enquire_link` every 30 seconds; idle timeout 75 seconds. Commands: bind, `submit_sm`, `query_sm`, `enquire_link`, `unbind`.
- `submit_sm`: single text segment, DCS 0, 1, 3, or 8; `source_addr` matching a current operator-assigned Sender ID; normalized international destination number; no UDH, SAR, message_payload, binary, scheduling or validity period override. Registered delivery 0/1/2 supported for transceiver (none/all terminal/failed only). `submit_sm_resp` ID is the stable SendcitoPH UUID, not the carrier's ID.
- For delivered/failed records, `deliver_sm` sends receipt ID/state and text receipt. It records acknowledgement in PostgreSQL and retries unacknowledged receipts after reconnect (at-least-once semantics; deduplicate by SendcitoPH ID). The receiver must acknowledge `deliver_sm_resp`. Query using SendcitoPH ID and `query_sm`. A simulated or unknown outcome is not a successful delivery. A lost submit response cannot be reliably deduplicated by SMPP sequence number after reconnect: do not blind retry.
- Recipient authorization is mandatory; operators provision only vetted accounts. External clients attest permission in HTTP requests and through the SMPP account agreement. Existing pending/blocked contacts are rejected even for API-originated submissions. Existing provider opt-out handling remains enforced. No caller-provided routing or unassigned sender overrides. HTTP requires `from`. Replace `YourSID` with the exact approved ID. Blank, revoked, expired and unassigned IDs fail even in sandbox.

## Release gates / next phase

- No end-to-end test or load test has been run for this pilot. Unit/serialization tests are not a substitute for a real TLS bind, HTTP request, transactional database verification, DLR and credit reconciliation. Test against a dedicated staging database and supplier sandbox before production.
- Current dispatch worker is serial and supplier adapters are synchronous; intake limit is not carrier throughput. A commercial wholesale platform needs persistent upstream SMPP sessions/windowing, bounded multi-worker dispatch, fair scheduling per client, realistic throughput per carrier, and queue retry/backpressure metrics.
- All live submissions reserve the account’s PHP rate per segment when queued. Delivery converts that reservation into one client debit. Failure releases the hold. An unknown outcome requires evidence from the supplier before an administrator can settle it. Verify the supplier’s billing point and reconcile invoices before pricing client traffic. See the [operator runbook](../../deploy/README.md).
- HTTP signed delivery callbacks with retry/outbox and endpoint controls; robust provider receipt normalization, expiry/failure codes, upstream message ID reconciliation; multipart reassembly/segment-level billing; configurable destination/MCC-MNC/rates; multi-node SMPP bind and DLR ownership; dedicated ops monitoring and alerts are follow-up work.
- Generic upstream SMPP `query_sm` support depends on supplier and is bounded; ask provider whether it supports query or requires a persistent receiver. Verify sender TON/NPI and DCS with each supplier. Do not rely on receipt push from a supplier that has not been integrated.
