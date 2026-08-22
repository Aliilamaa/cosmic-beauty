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
uses `VITE_API_URL`. The server uses `PORT`, `CLIENT_URL`, `DB_HOST`, `DB_PORT`,
`DB_NAME`, `DB_USER`, and `DB_PASSWORD`.

The expected local PostgreSQL database is `cosmic_beauty`, accessed by the
application user `cosmic_beauty_app`. Do not configure the application to use
the PostgreSQL `postgres` superuser.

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

## Quality checks

Run the server tests:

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
