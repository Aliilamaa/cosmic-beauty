# Cosmic Beauty — Codex Instructions

## Project Overview

Cosmic Beauty is a custom full-stack e-commerce web application.

The project uses a separated frontend, backend, and PostgreSQL database architecture.

## Technology Stack

### Frontend

- React
- Vite
- JavaScript
- React Router
- CSS
- ESLint

### Backend

- Node.js
- Express.js
- JavaScript
- ES Modules (`import` / `export`)
- PostgreSQL `pg` driver
- ESLint

### Database

- PostgreSQL
- Managed locally with pgAdmin 4
- Database name: `cosmic_beauty`
- Application database user: `cosmic_beauty_app`
- Database changes must use migrations

## Project Structure

```text
cosmic-beauty/
├── client/
│   └── src/
│       ├── assets/
│       ├── components/
│       ├── context/
│       ├── hooks/
│       ├── layouts/
│       ├── pages/
│       ├── services/
│       ├── styles/
│       └── utils/
│
├── server/
│   ├── config/
│   ├── controllers/
│   ├── db/
│   │   ├── migrations/
│   │   └── seeds/
│   ├── middleware/
│   ├── routes/
│   ├── scripts/
│   ├── services/
│   ├── utils/
│   └── server.js
│
├── AGENTS.md
├── package.json
└── README.md
```

## Architecture Rules

- Keep frontend and backend responsibilities separated.
- React must communicate with the backend through HTTP API endpoints.
- React must never connect directly to PostgreSQL.
- Express handles API requests and database communication.
- Database access should use the PostgreSQL `pg` package.
- Keep `server.js` lightweight.
- Put routes in `server/routes`.
- Put request handling in `server/controllers`.
- Put reusable business logic in `server/services`.
- Put authentication, validation, and error middleware in `server/middleware`.
- Put reusable helpers in `utils`.

## Database Rules

- Do not manually introduce schema changes only through pgAdmin.
- Every schema change should be represented by a migration in:

```text
server/db/migrations/
```

- Migrations should have both forward and rollback behavior when practical.
- Do not run destructive migrations without explicit approval.
- Use parameterized PostgreSQL queries. Never concatenate untrusted user input into SQL.
- Do not use the PostgreSQL `postgres` superuser from application code.

## Environment Variables and Security

Never expose, print, commit, or replace secrets from:

```text
server/.env
client/.env
```

These files are private and Git-ignored.

Use:

```text
server/.env.example
client/.env.example
```

only as templates.

Never put real:

- database passwords
- authentication secrets
- API keys
- payment credentials
- production credentials

inside example environment files or committed source code.

Do not modify real `.env` files unless explicitly requested.

## JavaScript Rules

- Use JavaScript, not TypeScript.
- Use ES Modules.
- Prefer `const` over `let` unless reassignment is necessary.
- Avoid `var`.
- Keep functions focused and reasonably small.
- Use clear descriptive names.
- Avoid unnecessary dependencies.
- Reuse existing utilities/components instead of duplicating logic.

## React Rules

- Use functional components.
- Use hooks where appropriate.
- Keep reusable UI in `src/components`.
- Keep complete pages in `src/pages`.
- Keep API communication in `src/services`.
- Keep shared layouts in `src/layouts`.
- Keep reusable state logic in `src/context` or `src/hooks`.
- Do not hard-code the backend URL. Use `VITE_API_URL`.

## Backend Security

For authentication and protected APIs:

- hash passwords securely
- never store plaintext passwords
- validate and sanitize incoming data
- use appropriate authorization checks
- protect administrator-only endpoints
- avoid exposing internal error details to clients

Existing security-related packages include:

- Helmet
- bcryptjs
- jsonwebtoken
- cookie-parser
- CORS
- dotenv

Use them appropriately when those features are implemented.

## Development Commands

From the project root:

```bash
npm run dev
```

Starts both the React frontend and Express backend.

```bash
npm run lint
```

Checks frontend and backend code.

```bash
npm run format
```

Formats the project with Prettier.

```bash
npm run format:check
```

Checks formatting without modifying files.

```bash
npm run db:migrate
```

Runs pending PostgreSQL migrations.

```bash
npm run db:rollback
```

Rolls back the most recent migration.

## Before Completing a Coding Task

When practical:

1. Preserve the existing architecture.
2. Do not expose secrets.
3. Run linting.
4. Run formatting checks.
5. Verify affected functionality.
6. Mention any database migration or environment-variable changes that are required.
7. Avoid unrelated changes.

## Current Project Status

The development environment and infrastructure are being prepared before actual Cosmic Beauty feature development begins.

Do not implement unrelated storefront, admin, authentication, payment, product, order, or customer features unless specifically requested.
