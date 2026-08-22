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
`DB_NAME`, `DB_USER`, and `DB_PASSWORD`. Generate a private random HMAC key of
at least 32 bytes; never copy the example value into a real environment.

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

This command runs destructive migration and synthetic-account checks. Never
point it at `cosmic_beauty`; only forward migrations are permitted there.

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

No email provider is configured. Setup and reset links are generated for
manual, secure delivery and are shown once. To create the first Admin in a new
local environment, run the interactive bootstrap deliberately:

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
Website Content areas are honest placeholders for later approved phases. They
contain no commerce data or actions. Catalog, customers, storefront, checkout,
tracking, orders, notifications, payments, refunds, transactions, revenue, and
Website Content management are not implemented in Phase 2.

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
