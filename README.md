# SendcitoPH

SendcitoPH is an SMS operations portal for the Philippines. Administrators manage provider routes, sender IDs, pricing and client access. Clients can manage their audience, compose messages and review delivery and billing. Optional HTTP and SMPP integrations use a separate set of credentials for each client application.

## Start here

- [Deployment and database setup](deploy/README.md) covers installation, upgrades, the first administrator and recovery.
- [Private preview](deploy/preview/README.md) runs behind an SSH tunnel with simulated sends.
- [Studio guide](artifacts/api-server/STUDIO.md) covers permissions, sending and reporting.
- [Customer API guide](artifacts/api-server/A2P-GATEWAY.md) describes integration limits and delivery states.

## Build and verify

Use Node.js 24, pnpm 11 and PostgreSQL 16. From the repository root, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm --filter @workspace/api-server run test
pnpm --filter @workspace/api-server run build
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/sms-gateway run build
```

The [release checks](deploy/README.md#release-checks) also exercise prepaid accounting and migrations on a disposable database. The API bundle loads the installed `smpp` package at runtime.

## Operating limits

The current release is a pilot. One process holds the database worker lock, claims one job per run and waits a second after each run. A single-recipient API submission creates one job. Measure backlog and delivery latency with a representative workload before enabling live traffic. See the [integration guide](artifacts/api-server/A2P-GATEWAY.md) for admission limits.

Upgrading an existing installation preserves its database, issued identifiers and `ORBIT_*` configuration names. Keep the original vault and signing keys. The new deployment templates use `sendcitoph` for fresh installations.
