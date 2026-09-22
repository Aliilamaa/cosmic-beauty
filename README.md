# Cosmic Beauty

Cosmic Beauty is a custom full-stack e-commerce web application.

## Tech Stack

### Frontend

- React
- Vite
- JavaScript
- React Router
- CSS

### Backend

- Node.js
- Express.js
- JavaScript
- PostgreSQL `pg` driver
- Multer and Sharp for bounded product-image intake and processing

### Database

- PostgreSQL
- pgAdmin 4
- node-pg-migrate

## Requirements

Before running the project, make sure you have installed:

- Node.js
- npm
- PostgreSQL
- Git

## Installation

Clone the repository, then install the root, client, and server dependencies:

```bash
npm install
npm install --prefix client
npm install --prefix server
```

On Windows systems where PowerShell blocks `npm.ps1`, use `npm.cmd` in place of
`npm`.

## Environment configuration

Copy the example files to local `.env` files:

```bash
Copy-Item client/.env.example client/.env
Copy-Item server/.env.example server/.env
```

Configure the local files for your environment. Do not commit them. The client
uses `VITE_API_URL`. The server uses `PORT`, `CLIENT_URL`, `NODE_ENV`,
`ADMIN_COOKIE_SAME_SITE`, `AUTH_RATE_LIMIT_HMAC_KEY`, `DB_HOST`, `DB_PORT`,
`DB_NAME`, `DB_USER`, `DB_PASSWORD`, and `CATALOG_IMAGE_STORAGE_DIR`. Generate
a private random HMAC key of at least 32 bytes; never copy the example value
into a real environment.

The expected local PostgreSQL database is `cosmic_beauty`, accessed by the
application user `cosmic_beauty_app`. Do not configure the application to use
the PostgreSQL `postgres` superuser.

The approved deployment model is same-site, with
`ADMIN_COOKIE_SAME_SITE=lax`. A genuinely cross-site client/API deployment is
not supported or approved.

`CLIENT_URL` is the browser origin, not a same-origin API routing contract.
Order email snapshots use server-side `PUBLIC_API_URL` for public thumbnail
links. Set it to the public API's HTTPS origin (no credentials, path, query or
fragment); it is required when email is enabled in staging/production. Local
development/test defaults to `http://localhost:<PORT>`. No storage/R2 URL belongs
in this setting. New order confirmations use the structured v3 renderer; stored
v1/v2 deliveries retain their original rendering.

Client-address trust is controlled by `TRUST_PROXY_MODE`, and never by
`APP_ENV`:

- `none` (the default for development and test) trusts nothing that is
  forwarded. Express `trust proxy` stays disabled and the source address is the
  actual socket peer.
- `loopback` trusts only the local reverse-proxy hop. It must be set explicitly
  when `APP_ENV` is `staging` or `production`; a missing value fails startup
  rather than defaulting.

Every source-sensitive endpoint - admin login, forgot password, checkout and
order tracking - derives its address through one helper,
`server/utils/clientAddress.js`, which fails closed rather than falling back to
a shared placeholder.

In `loopback` mode the intended deployment is
`Client -> Cloudflare -> NGINX -> Express`, where NGINX validates that the TCP
peer is Cloudflare, that `CF-Connecting-IP` resolves, and then overwrites
`X-Forwarded-For`, `X-Cosmic-Client-Evidence` and `X-Cosmic-Forwarded-Client`.
The application requires the evidence marker and requires the forwarded client
value to match the address Express resolved, so a Cloudflare edge address left
behind by a failed real-IP replacement is rejected instead of being treated as a
customer. Those internal headers are not secrets; they are trustworthy only
because NGINX overwrites them and Express trusts only the loopback hop. The
NGINX configuration itself is not part of this repository yet.

## Development

Start the React client and Express server together from the project root:

```bash
npm run dev
```

The default URLs are:

- Client: `http://localhost:5173`
- API: `http://localhost:5000`
- API health: `http://localhost:5000/api/health`
- Database health: `http://localhost:5000/api/db-health` (requires an Admin session)

The API validates its required configuration before listening. A failed
database health check returns a generic HTTP 503 response without connection
details. `/api/health` and `/api/ready` answer from process state and stay
public; `/api/db-health` queries PostgreSQL, so it requires an Admin session and
must not be used as an unauthenticated liveness probe — use `/api/ready`.

## Database migrations

All database schema changes must be implemented in `server/db/migrations`.
Run pending migrations from the project root:

```bash
npm run db:migrate
```

Roll back the most recent migration:

```bash
npm run db:rollback
```

Only run migration commands against a database whose purpose and ownership are
known. Use a disposable database for migration verification; never test
migrations against production or an unknown shared database.

For destructive migration verification, copy `server/.env.test.example` to the
ignored `server/.env.test` file and configure only the disposable local
`cosmic_beauty_test` database. Both `TEST_DB_NAME` and
`CONFIRM_DISPOSABLE_DATABASE` must exactly equal `cosmic_beauty_test`. The test
refuses to run when its environment, database name, or marker differs.

```bash
npm run test:db
```

This command runs the full destructive migration lifecycle plus synthetic
authentication, catalog, inventory, constraint, permission, and concurrency
checks. Never point it at `cosmic_beauty`; only forward migrations are
permitted there.

## Admin foundation

The Admin foundation uses opaque, hashed PostgreSQL sessions and a synchronizer
CSRF token returned by the login/session API and held in client memory. The
session cookie is HTTP-only, host-only, and `SameSite=Lax`; it is secure in
production. Passwords require at least 12 grapheme clusters and at most 72
UTF-8 bytes, are not trimmed or normalized, and are hashed with bcrypt cost 12.

The Users and Store Details screens are Admin-only. Staff can access the shared
shell and shared placeholders, but Admin-only routes return HTTP 403 and the
client redirects Staff to its forbidden page. Accounts are retained rather
than deleted, audit events are immutable, and the database prevents removal of
the final active Admin.

The transactional-email foundation provides a provider-neutral adapter,
AES-256-GCM encrypted PostgreSQL outbox, bounded idempotent delivery worker,
application-owned HTML/plain-text templates, and signed Resend webhook
handling. It remains disabled until the Resend domain, sender identity, secrets,
private environment changes, and migration 007 receive their separate
approvals. Automated tests inject a fake provider and never send email.

Admin and Staff account setup, Admin-triggered reset, and generic self-service
forgot-password requests now queue the encrypted transactional email. Normal
Admin APIs never return setup or reset URLs. The first-Admin bootstrap requires
transactional email to be configured and queues setup delivery atomically. The
emergency recovery script is the sole manual one-time-link exception:

```bash
npm run admin:bootstrap --prefix server
```

It works only when no Admin or Staff rows exist and requires explicit typed
confirmation. Emergency recovery is also interactive, works only when no
active Admin remains, and reactivates an existing retained Admin:

```bash
npm run admin:recover --prefix server
```

Neither command runs automatically. Do not paste generated one-time links into
logs, tickets, or source control.

The Orders, Products, Categories, Brands, Inventory, Transactions, Revenue, and
Website Content areas originated as honest Phase 2 placeholders. Products,
Categories, Brands, and Inventory are now implemented for authenticated Admin
and Staff users. Orders, Transactions, Revenue, and Website Content remain
honest later-phase placeholders without fabricated information or actions.

## Catalog and inventory foundation

Phase 3 provides retained two-level categories, brands,
Draft/Active/Archived products, archived/reactivated options and variants,
ordered Quick Facts, up to six product images, Featured products, up to 12
ordered Complete the Look relationships, and an automatic Similar Products
preview capped at six. Retained product configuration permits at most five
active option types and 100 active values per option type. Prices are integer
USD cents. Previously public product slugs are reserved in immutable history
for Phase 4 redirects. These are authenticated Admin Dashboard tools; no
customer-facing catalog or storefront is included in Phase 3.

Before activation, every product requires at least one internal sellable
variant. A product without visible options must have exactly one active Default
variant; a product with visible options cannot have an active Default variant
and every active variant must select one active value from every active option
type. Drafts may remain incomplete while they are being prepared.

Images are accepted through OS-temporary-disk intake only as JPEG, PNG, or WebP
inputs of at most 3 MB. Main WebP outputs never exceed 1600 x 1600 or 500 KB,
and thumbnails never exceed 480 x 480 or 100 KB. Removed images remain
restorable for 30 days; maintenance then purges their bytes while retaining
catalog and audit metadata. A durable cleanup queue retries orphan and due
post-retention deletion without storing filesystem paths. Catalog code stores
opaque keys through a provider-neutral adapter. Local development uses the
private `CATALOG_IMAGE_STORAGE_DIR`, which must be persistent and writable.
Automated retention purge events have no user actor; their immutable audit
record and purge timestamp identify the system action without inventing a user.
Production persistent storage requires a separate deployment approval before
real image entry.

Inventory tracks on-hand, reserved, and derived available quantities for one
location. Admin and Staff adjustments lock the product, variant, and inventory
level, are UUID-idempotent, and create immutable history with before/after
snapshots, an actor, a required approved manual-adjustment reason, and a
separate source reference. Future automatic movement sources can retain an
optional reason; order reservations and returns are representable but are not
implemented. The default low-stock threshold is 5 unless a variant overrides
it.

## Quality checks

### SEC1-E2 isolation harness

The SEC1-E2 harness is separate from the legacy integration suites. Its
supported entry point is:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File server/security-tests/run.ps1 -Mode Offline
```

Offline mode uses synthetic configuration and mocked side-effect boundaries.
It does not read `.env.security-test`, connect to PostgreSQL, create storage,
import the application, or start workers. Do not substitute `npm test` or
`npm run test:db`; those commands are outside this harness.

Verify mode requires separate approval. Before using it, copy
`server/.env.security-test.example` to the ignored
`server/.env.security-test`, replace the password placeholder with the
application-test password, and restrict the file ACL so only its owner,
Administrators, and SYSTEM can read it. The launcher reads that one file and
sends its contents to Node through redirected standard input. Credentials are
never command arguments, environment variables, log output, or tracked data.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File server/security-tests/run.ps1 -Mode Verify
```

Both PowerShell's synthetic validation and the focused Node offline tests run
first. PowerShell and Node then validate the private configuration before the
launcher may start PostgreSQL. An occupied port or an existing cluster causes
failure without adoption, restart, or shutdown. The launcher may stop only the
PID whose executable, data directory, loopback listener, and port match the
cluster it started.

After read-only database identity and privilege checks pass, Verify mode uses
only `C:\Dev\cosmic-beauty\.security-test\runs\<run-id>` for product,
content, category, brand, and temporary image paths. It checks every existing
ancestor for reparse points before creation and again before deleting only
that run directory. A privileged local process can still race these checks;
the harness is an application-level guard, not an OS sandbox. Its network
guards likewise do not cover native add-ons, child processes, preloaded code,
or transports added after the reviewed import inventory.

SEC1-E2 does not run migrations, fixtures, application imports, workers,
legacy integration suites, email, payment, or browser checks. Schema bootstrap
and live application verification require later approval.

### SEC1-E3 isolated schema bootstrap

SEC1-E3 extends the same launcher, fixed loopback target, process-identity
checks, transport guards, private configuration validation, and verified
shutdown controls. Its offline review is safe to run without PostgreSQL:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File server/security-tests/run.ps1 -Mode SchemaOffline
```

`SchemaOffline` accepts exactly migrations 001 through 026 in order and checks
that they retain transaction support and import no filesystem, network,
subprocess, environment, application, fixture, or worker code. It uses only
synthetic values and repository source; it does not read private configuration,
prompt for credentials, start PostgreSQL, connect to a database, or create
runtime storage.

`BootstrapSchema` is a separately approved live operation:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File server/security-tests/run.ps1 -Mode BootstrapSchema
```

The live mode rejects inherited `DB_*`, `TEST_DB_*`, `NODE_OPTIONS`, and
`NODE_PATH` values and never loads a standard `.env` file. It reads only the
private `.env.security-test` application configuration through redirected
standard input. The migrator password is entered at a private interactive
prompt and is sent to the Node helper only through redirected standard input;
it is never stored or printed.

Before migrating, the helper requires the exact `127.0.0.1:55432`
`cosmic_beauty_test` database, the restricted
`cosmic_beauty_test_migrator` identity, an empty `public` application schema,
and absence of `cosmic_beauty`. It runs only forward migrations 001–026 with a
quiet logger and the dedicated `pgmigrations` ledger. Ledger creation, all
migrations, the explicit per-object application grants, and post-bootstrap
verification share one transaction and roll back together on any failure.

The application role receives only `CONNECT`, schema `USAGE`, table privileges
required by current application SQL and trigger-driven operations, `USAGE` on
`orders_order_number_seq`, and `EXECUTE` on three nested validation routines.
It receives no default/future privileges and no access to `pgmigrations`, its
sequence, or the two retained migration-020 tables. `PUBLIC` revocations are
limited to `cosmic_beauty_test`, its `public` schema, and the explicitly listed
migration-created objects; other databases and PostgreSQL system objects are
not modified.

Run the combined server and client tests:

```bash
npm test
```

Run client and server linting:

```bash
npm run lint
```

Check formatting without modifying files:

```bash
npm run format:check
```

Create a production client build:

```bash
npm run build --prefix client
```

Continuous integration (`.github/workflows/ci.yml`) runs formatting, lint and
the offline test suites on every push and pull request. It never provisions a
database and never receives a production secret, so a green run proves the code
is well-formed and internally consistent — not that a deployment is healthy.

## Production deployment

### Database identities

Production uses three distinct PostgreSQL identities. They are not
interchangeable, and the application enforces the separation at startup.

1. **Provisioning/admin** — creates the database, the other two roles, and
   applies the GRANT/REVOKE statements. Used by a human operator, never by the
   application or the deploy pipeline.
2. **Migrator** — owns every table, view, sequence and function in `public`, and
   is the only identity that runs migrations.
3. **Runtime** (`cosmic_beauty_app`) — what the Node process connects as. It must
   **own nothing** and hold only the privileges in
   `server/config/readinessManifest.js`.

The exact production GRANT/REVOKE statements must be derived from that manifest,
which is the certified privilege contract: it lists the precise verb set for
every relation, sequence and routine, and readiness fails on **excess** privilege
as loudly as on missing privilege.

`deploymentReadinessService` verifies all of this before the process reports
ready. It refuses to start if the runtime role holds `rolsuper`/`rolcreatedb`/
`rolcreaterole`/`rolreplication`/`rolbypassrls`, belongs to any other role, holds
`CREATE` on schema `public`, **owns any relation**, or deviates in either
direction from the manifest.

### Migration credentials

Migrations run with a dedicated identity, supplied to the migration command only:

```bash
DB_MIGRATION_USER=... DB_MIGRATION_PASSWORD=... npm run db:migrate
```

`DB_MIGRATION_USER` and `DB_MIGRATION_PASSWORD` reuse `DB_HOST`, `DB_PORT` and
`DB_NAME`. **Do not place them in the application's `.env`** — the long-running
process must never hold credentials that can alter the schema, which is why they
are documented here rather than in `server/.env.example`.

When `APP_ENV` is `staging` or `production` the migration command requires them
and fails closed; it will not silently fall back to `DB_USER`. That fallback
remains available in development only. Running migrations as the runtime role in
production would make the runtime role the owner of every object it creates, and
the application would then refuse to start.

### Deployment sequence

1. Provision infrastructure and the three database identities.
2. Configure production secrets (runtime `.env` for the service; migrator
   credentials held separately by the deploy step).
3. Run migrations with the **migrator** identity.
4. Start or restart the application with **only** the runtime identity.
5. Wait for readiness to pass.
6. Expose traffic only after readiness succeeds.

Health endpoints:

| Endpoint         | Purpose                                                    | Auth          |
| ---------------- | ---------------------------------------------------------- | ------------- |
| `/api/health`    | Process liveness. Answers from process state, no database. | Public        |
| `/api/ready`     | **Orchestration/admission readiness.** No database query.  | Public        |
| `/api/db-health` | Operator database diagnostic. Queries the pool.            | Admin session |

Use `/api/ready` as the reverse-proxy and service-manager readiness probe. Never
use `/api/db-health` as an infrastructure probe: it requires an Admin session and
it queries the connection pool that checkout and login share.

Deploying an older build against a newer database is refused: readiness compares
the migration ledger against the release and fails if the database is missing a
migration, has them out of order, **or is ahead of the release**. A partial or
failed deploy cannot leave the store serving against the wrong schema.

### Reverse proxy requirements

The NGINX configuration is not part of this repository. Whatever terminates in
front of the application must:

- **Overwrite**, never forward, `X-Forwarded-For`, `X-Cosmic-Client-Evidence` and
  `X-Cosmic-Forwarded-Client`, after validating that the TCP peer is Cloudflare
  and that `CF-Connecting-IP` resolves.
- Satisfy the single-hop evidence contract: the application requires the evidence
  marker and requires the forwarded client value to agree with the address
  Express resolved, so a leftover edge address is rejected rather than treated as
  a customer. Set `TRUST_PROXY_MODE=loopback` and proxy to `127.0.0.1`.
- Preserve HTTPS and the exact `CLIENT_URL` origin, which is the CORS allow-list
  and the trusted-origin CSRF comparison.
- Use `/api/ready` for readiness.

The service manager's shutdown timeout must be **greater** than the application's
shutdown budget in `server/runtime.js`; if systemd's `TimeoutStopSec` is shorter,
in-flight requests are killed rather than drained.

### Cloudflare / edge checklist — verify at deployment

The application already emits Helmet's defaults on `/api` and `Cache-Control:
no-store` on `/api/admin/*`. Do not duplicate those at the edge. Cloudflare owns:

- [ ] HTTPS enforced (Always Use HTTPS); valid TLS/certificate chain
- [ ] HSTS enabled, conservative `max-age` first, raised after soak (preload only
      once confident)
- [ ] Content-Security-Policy on the **SPA origin** — the app serves the API, not
      the static client, so the client origin has no CSP without this
- [ ] `frame-ancestors` on the SPA origin (cannot be set from a `<meta>` tag)
- [ ] Hashed Vite assets cached long-term; `index.html` **not** long-term cached
- [ ] API and Admin cache behaviour unchanged (no edge caching of `/api/admin/*`)

## Backup and recovery

> **LAUNCH BLOCKER — NOT YET VERIFIED.** No backup, restore or disaster-recovery
> capability exists today. Nothing in this repository provides one, and none of
> the items below has been performed. Cosmic Beauty must not be treated as
> launch-ready until they are.

The planned model is **managed PostgreSQL with point-in-time recovery**; the
provider is not yet selected. Managed hosting is preferred because it removes the
correlated failure where losing the application host also loses the database.

Note that `db:rollback` reverses a _schema migration_ and `server/scripts/
recoverAdmin.js` recovers an _admin account_. Neither is a data backup.

### Minimum requirement before launch

PostgreSQL:

- [ ] Automated backups / PITR enabled, with a stated retention window
- [ ] Recovery point and recovery time objectives written down and accepted
- [ ] Restore procedure documented
- [ ] **One successful restore into a scratch database, performed and recorded**

Object storage (R2):

- [ ] Object versioning, or an equivalent retention/recovery mechanism
- [ ] Recovery accounts for `product_images.purge_after`, which **deletes** image
      bytes 30 days after archival — a deletion schedule, not a retention policy

### Recovering both halves together

Image bytes live in R2 while their metadata lives in PostgreSQL, so a restore
must reconcile the two or the catalog will reference objects that are absent, or
retain objects nothing references.

After restoring the database to a chosen point, and restoring or rolling back R2
to the nearest point:

1. List the storage keys the restored database expects — the `main_storage_key`
   and `thumbnail_storage_key` columns of `product_images`, `brand_images`,
   `category_images` and `content_images`.
2. Compare that set against the objects present in the bucket.
3. **Missing objects** (referenced by the database, absent from R2): restore the
   object version, or archive the row so the storefront stops referencing it.
4. **Orphaned objects** (present in R2, unreferenced by the database): leave them
   to the existing cleanup queues rather than deleting by hand — the sweepers in
   `catalogImageCleanupService` and its siblings each check only their own table.
5. Re-run readiness. The storage probe writes, reads back, compares and deletes a
   test object, so it will surface a bucket that is unwritable or misconfigured.

Rehearse this on the scratch restore, not for the first time during an incident.

## Deferred and accepted items

**Whish payments — disabled; checklist before enabling.** No Whish SDK, webhook,
callback or redirect handler exists, and checkout rejects the method at
placement. `paid` is set in exactly one statement, reachable only through an
Admin-only endpoint behind CSRF and trusted-origin checks. Before enabling Whish,
all of the following are required:

- Payment success confirmed **only** by an authenticated provider webhook or a
  server-to-server verification call. A browser redirect or client success
  response is never authoritative.
- Signature/authentication verified against the raw body _before_ parsing —
  model it on the existing Resend webhook handling, the only precedent here.
- Replay protection and idempotency keyed on a unique provider event id.
- Stored order reference verified.
- Amount verified against the stored order total, and currency verified as USD.
- Transition permitted only from a valid payment/order state, reusing the
  existing allow-list rather than accepting a client-supplied `paymentStatus`.
- Bounded retry, with an observable terminal failure state.
- Provider secrets server-side only; never given a `VITE_` prefix.

**Transactional email — operational check.** Delivery retry is bounded (four
attempts: 1m, 5m, 30m, 2h) and terminal failures are recorded in
`email_deliveries` with an `error_category`, but there is no admin screen over
them. Until there is, the launch check is to inspect `email_deliveries` for rows
in the terminal failed state, reviewing only delivery **metadata** — never the
encrypted payload. Also required at launch: Resend sender/domain verification,
and `RESEND_WEBHOOK_SIGNING_SECRET` set in production.

**Accepted dependency risk — `exceljs` → `uuid` (moderate).** The advisory
affects uuid v3/v5/v6 only when a `buf` argument is supplied; exceljs does not
use that path, and the only automatic remediation is a breaking downgrade to
`exceljs@3.4.0`. Accepted, not remediated. Do not run `npm audit fix --force`.
Revisit when exceljs ships a uuid upgrade.
