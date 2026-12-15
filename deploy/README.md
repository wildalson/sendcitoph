# SendcitoPH deployment and verification

This branch is a review candidate, not an automatic production deployment. Back up the database and test migrations and integrations in a separate staging environment before changing Vultr. Keep existing upstream provider configuration and secrets.

## Database and build

With the application and message worker stopped, apply only pending migrations in order: existing base schema, `lib/db/studio-migration.sql`, `lib/db/a2p-migration.sql`, then `lib/db/client-self-service-migration.sql`. Existing databases that already received the pilot migration need only the last migration. Use `psql -v ON_ERROR_STOP=1` and verify the backup first. Do not rerun older migrations over the new schema. Historical records do not gain fabricated MNCs or timestamps.

Install the locked dependencies with pnpm. Run:
```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm --filter @workspace/api-server run build
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/sms-gateway run build
```

## HTTPS on Vultr

1. Point your domain DNS to the server. Allow TCP 80/443 and SSH from trusted administrator addresses; do not expose API port 8080 or PostgreSQL.
2. Install Nginx and a supported ACME client such as Certbot. Configure the HTTP server and ACME webroot first, obtain a certificate for the real hostname, then enable the TLS server block in `nginx/orbitsms.conf.example`. Replace all example paths and domains. Validate with `nginx -t` before reloading. Ensure certificate renewal and HTTPS work before enabling HSTS.
3. Create a dedicated unprivileged service user, copy the built app to the deployment path, and place a populated copy of `api.env.example` at `/etc/orbitsms/api.env` (root-owned, mode 0600). Generate distinct high-entropy secrets (e.g. `openssl rand -hex 32`); never commit them. Retain existing token/credential secrets when upgrading, since replacing them invalidates sessions or API credentials.
4. Adapt the systemd unit to the actual node binary and paths. Use a single worker process until concurrency has been validated. The API must listen only on loopback behind Nginx; the example proxy replaces untrusted forwarded IP headers.
5. Google sign-in: configure a Web OAuth client and its authorized JavaScript origin as the exact HTTPS portal origin; set GOOGLE_CLIENT_ID. Linked existing accounts can use Google's verified identity. Existing accounts are not automatically linked by matching email.
6. Email OTP: verify the sender domain with Resend, set RESEND_API_KEY, ORBIT_EMAIL_FROM and ORBIT_EMAIL_OTP_SECRET. Set ENABLE_PUBLIC_REGISTRATION=true only after successful staging testing. Newly registered clients start with zero balance and sending/API management disabled until an administrator approves them.
7. HTTP API and TLS SMPP: enable ORBIT_A2P_ENABLED after provider, billing and delivery-receipt staging tests. If needed, provision direct SMPP TLS certificate/key files readable only by the service, set a firewall allowlist, ORBIT_SMPP_HOST and ORBIT_SMPP_PORT. HTTPS and TLS SMPP are distinct protocols; use the configured port, not the web port, for SMPP.
8. Billing is in PHP; USD record display requires an explicitly maintained ORBIT_USD_PHP_RATE conversion rate. Voice applications are supported as inactive configuration only; no voice or MMS provider is included.

## Acceptance checks before rollout

- Register using a real inbox; reject invalid, expired and replayed OTP codes. Verify Google login, linking and existing MFA behavior.
- As an administrator assign HTTP and SMPP applications for two separate test clients; verify client isolation, read-only assigned connections, denied client mutation requests, disabling, rotation and IP whitelist enforcement. Configure each client’s upstream provider route independently; verify supplier credentials are never returned to clients.
- Verify submit acceptance, final delivery receipt, duplicate request idempotency, and correct per-client PHP ledger and balance. Check CSV against filtered records.
- Verify direct API access is blocked, HTTPS redirects correctly, TLS certificates renew, and SMPP TLS is accessible only from intended sources.

## Managed reseller configuration

SendcitoPH operates on behalf of customers using your upstream provider contracts. In Admin → Clients → Provider routes, configure the supplier protocol (Laaffic, HTTPS, or SMPP), endpoint, credentials, cost, default sender and priority. For non-Laaffic providers, allow the exact endpoint in ORBIT_GATEWAY_HOSTS. The generic HTTPS adapter currently expects a specific JSON request/response contract; adapt it to each supplier API if needed. Set the customer retail SMS rate separately on the client profile. Keep supplier costs private. When the first dedicated route is configured, the old account-level Laaffic fallback is excluded from new routing, even if the dedicated route is paused. Existing legacy records remain available. Verify staging before making this transition.

Client API provisioning is optional and administrator-only. Clients can send from the portal (when allowed), or use an admin-issued HTTP or TLS SMPP application. The client portal provides assigned connection details only, never upstream secrets. Existing API system IDs, environment variable names and database schema are retained for compatibility.

SendcitoPH branding uses an original violet fox/ribbon monogram inspired by the supplied reference, stored at `artifacts/sms-gateway/src/assets/sendcitoph-mark.png`. The white and royal-violet portal theme uses #6D28D9 (primary), #A855F7 (logo highlight), and #F7F5FC (background). The favicon is `artifacts/sms-gateway/public/favicon.png`.
