# Cosmic Beauty

Cosmic Beauty is a live commercial e-commerce website specializing in cosmetics and beauty products. It is built as a custom full-stack web application.

The platform combines a customer-facing storefront with an authenticated administration dashboard, allowing customers to explore products and place orders while authorized staff manage the product catalog, inventory, and store operations.

**Live website:** [cosmicbeautylb.com](https://cosmicbeautylb.com)

**Project status:** Live in production, accepting and processing real customer orders.

## Features

### Customer storefront

- Browse products, categories, and brands.
- View product details, images, pricing, and available product options.
- Explore featured, related, and complementary products.
- Complete checkout and place orders.
- Track orders through the storefront.

### Administration dashboard

- Secure authentication and role-based access for administrators and staff.
- Product, category, and brand management.
- Product options, variants, pricing, and availability management.
- Product image uploads, processing, and thumbnail generation.
- Inventory tracking, stock adjustments, and low-stock thresholds.
- Staff account management and store settings.
- Audit history for supported administrative and inventory operations.

## Tech stack

| Area | Technology |
| --- | --- |
| Frontend | React, JavaScript, Vite |
| Routing | React Router |
| Styling | CSS |
| Backend | Node.js, Express.js |
| Database | PostgreSQL |
| Database access | `pg` |
| Database migrations | node-pg-migrate |
| Image handling | Multer, Sharp |
| Continuous integration | GitHub Actions |

## Architecture

The application separates the frontend, backend, and database into distinct layers.

- **Client:** React-based storefront and administration dashboard.
- **Server:** Express API responsible for authentication, authorization, validation, and business logic.
- **Database:** PostgreSQL for persistent application data, managed through versioned schema migrations.
- **Media:** A storage abstraction for product images and generated thumbnails.

## Local development

### Prerequisites

- Node.js
- npm
- PostgreSQL
- Git

### Installation

Clone the repository, open the project directory, and install the dependencies from its root:

```bash
npm install
npm install --prefix client
npm install --prefix server
```

### Environment configuration

Create local environment files from the provided examples.

**macOS/Linux:**

```bash
cp client/.env.example client/.env
cp server/.env.example server/.env
```

**Windows (PowerShell):**

```powershell
Copy-Item client/.env.example client/.env
Copy-Item server/.env.example server/.env
```

Configure the client API URL and the server's database connection, permitted client origin, image storage, and required security settings using values appropriate for your local environment.

Create a dedicated local PostgreSQL database and a restricted application database user. Follow the environment examples and use unique development secrets.

Never commit real environment files, credentials, customer data, or production configuration.

### Database setup

Apply the migrations to your local development database:

```bash
npm run db:migrate
```

Only run migrations against a database dedicated to the intended environment. Do not use production data for local development or testing.

### Run the application

Start the client and server together from the project root:

```bash
npm run dev
```

| Service | Default local URL |
| --- | --- |
| Frontend | http://localhost:5173 |
| API | http://localhost:5000 |
| API health check | http://localhost:5000/api/health |

## Quality and security

The application incorporates:

- Server-side validation and authorization.
- Session-based authentication and CSRF protection.
- Restricted database privileges and version-controlled migrations.
- Inventory audit records and safeguards for stock adjustments.
- Image validation and controlled media processing.
- Automated checks for code quality and application behavior.

### Development checks

Use a properly configured local test environment when running tests.

```bash
npm run lint
npm run format:check
npm test
npm run build --prefix client
```

GitHub Actions provides automated continuous integration checks. Database integration and migration verification require an isolated, disposable test database.

## Production

Cosmic Beauty is a live commercial application. Production credentials, customer records, and private operational configuration must remain outside version control.
