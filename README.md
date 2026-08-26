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
not supported or approved. `TRUSTED_PROXY_CIDRS` is intentionally unset: the
server does not trust forwarding headers, and no real-client-IP-wide login
limit is enabled.

## Development

Start the React client and Express server together from the project root:

```bash
npm run dev
```

The default URLs are:

- Client: `http://localhost:5173`
- API: `http://localhost:5000`
- API health: `http://localhost:5000/api/health`
- Database health: `http://localhost:5000/api/db-health`

The API validates its required configuration before listening. A failed
database health check returns a generic HTTP 503 response without connection
details.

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
