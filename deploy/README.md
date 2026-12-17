# Deploy SendcitoPH on Vultr

Rehearse the release on a separate database and host before switching the live traffic. Start with `ORBIT_SANDBOX_ONLY=true`. Keep your existing upstream credentials and confirm all release checks below before enabling live sends.

For an SSH-only sandbox on an existing host, see [Private preview](preview/README.md).

## Build and database

1. Use the repo's Node 24 environment and install the locked dependencies with `pnpm install --frozen-lockfile`.
2. Run `pnpm run typecheck`, `pnpm --filter @workspace/api-server run build`, and `PORT=5173 BASE_PATH=/ pnpm --filter @workspace/sms-gateway run build`. The API runs from `artifacts/api-server/dist/index.mjs` and loads the installed `smpp` dependency at runtime. Keep the locked runtime dependencies with the release. Nginx serves `artifacts/sms-gateway/dist/public`.
3. Before changing an existing database, stop the service, take a consistent backup and verify a restore on a separate database. Drain or cancel old scheduled and paused jobs before stopping. Reconcile any interrupted sends with the provider. Review outstanding supplier submissions and fund or reconcile underfunded clients before migration.
4. Keep one API/worker instance per database. The instance holds a PostgreSQL session advisory lock until its work drains. Connect directly to PostgreSQL or through a pool that preserves sessions. Transaction pooling can't preserve ownership of the lock. Use a separate staging database. Sandbox dispatch can consume jobs by marking them simulated, so configure the intended mode before starting against an existing queue.

### Apply the schema

Run from the repo root. Set up the `sendcitoph-stage` PostgreSQL connection service with the staging host, database, role and verified TLS settings when connecting remotely. Use a protected password file for database access. Confirm the target database before applying schema changes.

```sh
PGSERVICE=sendcitoph-stage psql -X -v ON_ERROR_STOP=1 -c 'SELECT current_database(), current_user;'
```

For a new empty database, apply the checked-in schema and the B2B migration. The bootstrap already includes the earlier schema changes.

```sh
PGSERVICE=sendcitoph-stage psql -X -v ON_ERROR_STOP=1 \
  -f lib/db/bootstrap.sql -f lib/db/b2b-migration.sql
```

For an existing pilot database with the client self-service migration applied, apply only the B2B migration.

```sh
PGSERVICE=sendcitoph-stage psql -X -v ON_ERROR_STOP=1 -f lib/db/b2b-migration.sql
```

After the B2B migration, upgrade existing databases with dispatch paused and a verified backup. Run `PGSERVICE=sendcitoph-stage psql -X -v ON_ERROR_STOP=1 -f lib/db/smpp-acceptance-migration.sql` with the intended database service. It allows admin-created accounts without email and marks previously acknowledged, prepaid SMPP submissions as `accepted`. It does not change balances or invent handset delivery times. The fresh bootstrap already permits missing email.

Older installations can apply their missing predecessor migrations in order using the same `psql -f` command. The order is `studio-migration.sql`, `a2p-migration.sql`, then `client-self-service-migration.sql`, all under `lib/db/`. Skip migrations already applied. Never apply the empty-database bootstrap to an existing installation. If the fresh bootstrap succeeds but the B2B migration fails, correct the migration issue and apply only `b2b-migration.sql` again.

### Provision the first administrator

After migrating a new database, choose an operator-specific username and email. With the API still stopped, run the following in Bash and supply the target PostgreSQL connection URL and a unique password from your password manager. Replace the example username and email. The script reads the password from stdin, requires at least 16 characters within bcrypt's 72-byte limit, and exits if an administrator already exists or the setup has already run.

```bash
set +x
read -r -s -p 'Target PostgreSQL URL: ' sendcito_database_url
printf '\n'
read -r -s -p 'Initial administrator password: ' sendcito_admin_password
printf '\n'
printf '%s' "$sendcito_admin_password" |
  DATABASE_URL="$sendcito_database_url" \
  SENDCITO_ADMIN_USERNAME=wilson.ops \
  SENDCITO_ADMIN_EMAIL=operator@example.com \
  pnpm --filter @workspace/scripts run seed
unset sendcito_database_url sendcito_admin_password
```

Sign in and configure MFA before onboarding customers. The script does not insert demo clients or overwrite accounts. Earlier versions documented shared demo passwords. On upgraded databases, change the legacy admin password through a restricted portal before opening public traffic. Suspend the legacy demo client accounts if unused and replace passwords for any retained accounts. Review access history and rotate issued customer credentials if a seeded account may have been accessed. Keep client rows and historical ledgers for reconciliation.

## Configure the Vultr host

1. Point your domain DNS to the instance. Permit inbound TCP 80 and 443. Restrict SSH to administrator addresses, and keep the API and PostgreSQL ports private. For a separate database host, restrict access to the application host and use the database provider's verified TLS setup.
2. Install Nginx and an ACME client. Make the ACME challenge directory reachable over HTTP, issue the certificate for the real domain, then enable the TLS block in `nginx/sendcitoph.conf.example`. Replace the example domain and certificate and release paths. Run `sudo nginx -t` before reloading.
3. Create an unprivileged service account such as `sendcitoph`. Give it read access to the built API and any SMPP certificate files. Use a root-owned `/etc/sendcitoph/api.env` with mode 0600 and populate it from `api.env.example`. Set `HOST=127.0.0.1`, `PORT=8080`, and `ALLOWED_ORIGINS` to the exact HTTPS portal origin. Use only the local Nginx proxy for the API.
4. Use `systemd/sendcitoph-api.service.example` as `/etc/systemd/system/sendcitoph-api.service`, with the correct Node binary, account and installed paths. Run `sudo systemctl daemon-reload`, `sudo systemctl enable --now sendcitoph-api`, and `sudo journalctl -u sendcitoph-api -n 100 --no-pager` to check startup.
5. Configure outgoing aggregator destinations in the admin gateway editor. Confirm the public hostname, transport, port and API contract with the aggregator. Changes take effect without editing the server environment or restarting the service. Preview saves stay paused and do not contact the aggregator.
6. Enable `ORBIT_A2P_ENABLED=true` when you are ready for customer HTTP API access. To provision TLS SMPP ingress, configure the optional port and TLS key/cert in the environment file and allow that port only to approved client IP ranges. Keep the SMPP endpoint separate from HTTPS. Test certificate renewal and configure a service restart or reload process for newly issued SMPP files.

### Replace an existing HTTPS portal

Back up the previous portal, its data and the site configuration. Check for queued submissions and pending receipts before retiring a worker. Keep any required receipt worker isolated from the public site. Existing portal accounts and messages stay in their original data store unless migrated separately.

For an IP address, use the IP in place of `sms.example.com` in the server names, host check and redirect. Preserve the existing IP certificate paths and challenge webroot. When publishing a release from the SSH preview layout, point the static root at `/opt/sendcitoph/current/public` and the API proxy at `127.0.0.1:18481`. Set the API's `ALLOWED_ORIGINS` to the public HTTPS origin. Publishing that release shares its users and data with the SSH view. Leave sandbox mode enabled until live sending is requested.

Enable only one site for the public address. Test the configuration with `nginx -t` before reloading Nginx. Check HTTPS, `/healthz`, `/login`, and the old `/client/` and `/admin/` bookmarks. To roll back, restore the old site and the previous API origin, restart the affected services and recheck readiness.

### Promote the private preview worker to live delivery

Check the network policy of the **API service itself** before opening traffic. A preview worker running with `IPAddressDeny=any` and `IPAddressAllow=localhost` cannot reach an external gateway, even when a connection from SSH works. For the preview layout with local PostgreSQL and local DNS resolution, install [the production override](systemd/40-production-gateways.conf) as `/etc/systemd/system/sendcitoph-api.service.d/40-production-gateways.conf`. It permits public destinations and keeps private and link-local networks blocked. Check any private database, resolver or VPN dependencies before applying this profile. Keep the API on loopback. Leave standalone previews isolated.

Drain in-flight jobs, run `systemctl daemon-reload` and restart `sendcitoph-api`. Confirm the API is ready and inspect `systemctl show sendcitoph-api -p IPAddressAllow -p IPAddressDeny`. Verify a bind and unbind with the service account under the same effective network restrictions. This check requires no SMS submission. To roll back, move the override out of the unit directory, reload systemd and restart the API.

### Environment secrets

Generate distinct secrets for new installations with `openssl rand -hex 32`. Keep at least 32 bytes in the effective authentication, vault, enabled A2P, and configured email OTP secrets. The sample placeholders intentionally fail production validation.

**On upgrades, preserve the effective existing values.** `ORBIT_VAULT_KEY` falls back to `AUTH_TOKEN_SECRET` or `SESSION_SECRET`. If the old instance used a fallback, use that same value for the explicit vault key, or retain the fallback. Vault changes prevent decryption of existing provider credentials. Preserve the effective A2P HMAC secret or previously issued API credentials become invalid. Preserve the auth token secret if current sessions need to stay valid.

To rotate the auth token secret, first set explicit `ORBIT_VAULT_KEY` and `ORBIT_A2P_SECRET` values equal to their previous effective values where they relied on that secret. Then set the new auth secret and expect users to sign in again. If an A2P key secret was exposed, replace it and reissue client credentials. If a vault secret was exposed or fails the production validation, migrate its encrypted provider settings, MFA secrets, and backups to a strong key offline, or reprovision those settings and MFA from a trusted environment. Changing the vault-key variable alone does not re-encrypt existing data.

For Google sign-in, set `GOOGLE_CLIENT_ID` and register the exact HTTPS portal origin with Google. Existing clients must link Google's verified identity. For email OTP, verify the sending domain with Resend and set `RESEND_API_KEY`, `ORBIT_EMAIL_FROM`, and `ORBIT_EMAIL_OTP_SECRET`. Leave `ENABLE_PUBLIC_REGISTRATION=false` unless self-registration is intended.

## Verify the release

Run these probes against the local proxy target on Vultr, then repeat through the public HTTPS domain.

```sh
curl --fail --silent --show-error http://127.0.0.1:8080/api/health/live
curl --fail --silent --show-error http://127.0.0.1:8080/api/health/ready
```

- Liveness reports whether HTTP is responding. Readiness also probes PostgreSQL and the B2B schema and returns 503 during drain. The existing `/api/health` endpoint uses readiness behavior. The service also checks the required schema at startup and checks that the configured SMPP listener can bind before reporting readiness.
- With sandbox enabled, provision HTTP and SMPP credentials as an administrator and test two separate clients. Check tenant isolation, read-only assigned connections, disabling and rotation, IP restrictions, and duplicate requests. Confirm supplier credentials stay server-side.
- Verify the application's balance reserve, reconcile a submission and final delivery update, check the client ledger, and verify dispatch interruptions stay out of the automatic retry path. Exercise a graceful service restart and inspect pending work before opening live traffic.
- Confirm your actual provider contract, sender authorization, connection limits and delivery-receipt handling on a staging provider account. Test VPS backups and restore, load, HTTPS redirects, renewals and direct-port firewall rules.
- Set `ORBIT_SANDBOX_ONLY=false` only after verifying live provider configuration. Start with a limited client pilot and watch failed, uncertain, and delayed messages and available credit.

## Roll back

Keep the prior release artifact and environment file. Stop the worker, switch the application and portal back to a compatible release, verify readiness and provision a fresh backup before expanding traffic. If the previous build can't use the migrated schema, restore only after reviewing new submissions, provider receipts and wallet mutations since the backup. Replay of traffic with uncertain provider outcomes can create duplicate SMS.

When the worker gets a termination signal, it closes ingress, stops scheduling jobs and waits up to 55 seconds for active work. systemd gives it 65 seconds. If this time is exceeded, inspect interrupted dispatches against the supplier's records.

## Managed reseller configuration

To use plain SMPP for all current and future outbound aggregator routes, set `SENDCITO_PLAIN_SMPP_ROUTES=all` in the API environment file and restart the API service. Keep this setting when moving servers. It replaces the per-route list. It applies to every primary and backup host, regardless of the saved TLS flag. Ports stay unchanged. Check that the aggregator accepts plain SMPP on each configured port. Login credentials, phone numbers and message text travel unencrypted. HTTPS and client-facing SMPP keep their TLS settings.

In Admin → Clients, open a client and set the SMS rate per segment in Account Details. Choose Configure provider routes and enter comma-separated hosts, primary first. For SMPP supply the aggregator’s port, system ID, password and optional system type. For the HTTP API over HTTPS supply an API key, secret and optional App ID. See the [operator guide](../artifacts/api-server/STUDIO.md#operator-and-client-accounts) for transport safety and failover details. Use the SID column to assign an approved sender and a client-facing gateway name. Leave the SID blank for the aggregator default. Clients can choose an assigned gateway in Compose or keep Automatic routing. Historical records remain available. Use Admin → Client API Provisioning to manage optional client-facing HTTP or TLS SMPP credentials separately. Client API permissions provide read-only connection metadata in the portal.

Billing uses PHP. A USD records display requires `ORBIT_USD_PHP_RATE`. Voice applications remain inactive and MMS is unsupported.

SendcitoPH branding uses the violet fox monogram in `artifacts/sms-gateway/src/assets/sendcitoph-mark.png`. The portal palette uses #6D28D9, #A855F7 and #F7F5FC. The favicon is `artifacts/sms-gateway/public/favicon.png`.

## Prepaid billing and recovery

Use PHP per segment for the client and supplier rates. Use UTC for the API and PostgreSQL session timezone. Reports group business days in Asia/Manila. Confirm a supplier's actual currency, segmentation and billing event before quoting clients. The dashboard shows estimated margin for matched successful submissions only. Failed or uncertain sends can still appear on a supplier invoice. Enter supplier rates in PHP when configuring routes. Missing rates and legacy account routes are excluded from that estimate.

- Each immediate live send posts one wallet debit for all recipients and segments in the enqueue transaction. Scheduled sends reserve funds until dispatch. The original rate applies even after a price change. Cancellation or interrupted processing returns unused funds. A sandbox job costs zero.
- Pending and unknown messages stay charged. Confirmed delivery changes only the status. A failed message gets one refund for its original segment cost, recorded as a negative SMS expense and negative segment count. The task ID links the debit and refunds. Admin deductions cannot spend reserved funds. Retry a lost HTTP submission response with the original idempotency key. Never retry an ambiguous supplier response as a new submission.
- In Admin → Reconciliation, review uncertain attempts immediately and submitted messages still pending after 24 hours. Check the supplier's logs using route, time, recipient and reference. Only settle when the supplier confirms the final outcome. Enter the external reference without credentials or message content. The decision, any refund and the audit event commit together. Existing unfunded legacy messages require separate ledger review.
- Outbound SMPP uses `registered_delivery=0`. A successful `submit_sm_resp` with a provider ID is final (`accepted`). Never poll for an SMPP receipt or infer handset delivery. Only the legacy HTTP integration still polls for up to seven days. Existing HTTPS providers with receipt authentication configured should retry early callbacks that return 503 using the same provider message ID. A conflicting or ambiguous callback receives 409. Investigate it before taking action. Keep old routes available for receipts when changing accounts.
- Each day, compare upstream invoices with client charges, held credit and unresolved attempts. Investigate unmatched historical charges and old records with no associated ledger entry. The migration links unique historical matches and never charges legacy deliveries again.
- Rotate any older plaintext credentials in legacy channels before live use. New channel writes are encrypted. Move legacy account-level supplier connections to dedicated provider routes and retire their old credentials only after all pending submissions are settled. Google-only users need an administrator-provisioned password before using settings that require the current password.

## Release checks

Run `pnpm --filter @workspace/api-server run test` for the isolated suite. For concurrent wallet tests, use a new, disposable PostgreSQL database named `sendcitoph_test` with no customer data. Set `DATABASE_URL` to that database only. Never use the production connection for these tests.

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f lib/db/bootstrap.sql -f lib/db/b2b-migration.sql -f lib/db/b2b-migration.sql -f lib/db/smpp-acceptance-migration.sql -f lib/db/smpp-acceptance-migration.sql
SENDCITO_TEST_DB=1 pnpm --filter @workspace/api-server run test
```

The repeat migration checks safe reapplication. The suite verifies duplicate receipts, concurrent overspend, atomic rollback, reservation release and recovery. A passing test run still requires a real staging bind, controlled receipt and load tests, TLS renewal checks and a restore rehearsal. Dispatch is serial. Measure sustained throughput and queue delay at the intended pilot load before accepting customer traffic.
