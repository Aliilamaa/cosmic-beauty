import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../config/env.js";

const VALID_ENVIRONMENT = {
  NODE_ENV: "development",
  ADMIN_COOKIE_SAME_SITE: "lax",
  AUTH_RATE_LIMIT_HMAC_KEY: "12345678901234567890123456789012",
  DB_HOST: "localhost",
  DB_PORT: "5432",
  DB_NAME: "cosmic_beauty",
  DB_USER: "cosmic_beauty_app",
  DB_PASSWORD: "test-password",
  CATALOG_IMAGE_STORAGE_DIR: "C:\\test-data\\catalog-images",
  CONTENT_IMAGE_STORAGE_DIR: "C:\\test-data\\content-images",
  EMAIL_PROVIDER: "disabled",
};

test("loadConfig normalizes valid configuration and applies defaults", () => {
  const config = loadConfig(VALID_ENVIRONMENT);

  assert.deepEqual(config, {
    nodeEnvironment: "development",
    port: 5000,
    clientUrl: "http://localhost:5173",
    auth: {
      cookieSameSite: "lax",
      cookieSecure: false,
      rateLimitHmacKey: "12345678901234567890123456789012",
      sessionTtlMilliseconds: 28_800_000,
      passwordTokenTtlMilliseconds: 3_600_000,
      bcryptCost: 12,
    },
    catalog: {
      imageStorageDirectory: "C:\\test-data\\catalog-images",
    },
    content: {
      imageStorageDirectory: "C:\\test-data\\content-images",
    },
    email: {
      provider: "disabled",
      enabled: false,
    },
    database: {
      host: "localhost",
      port: 5432,
      database: "cosmic_beauty",
      user: "cosmic_beauty_app",
      password: "test-password",
    },
  });
  assert.equal(Object.isFrozen(config), true);
  assert.equal(Object.isFrozen(config.database), true);
  assert.equal(Object.isFrozen(config.auth), true);
  assert.equal(Object.isFrozen(config.catalog), true);
  assert.equal(Object.isFrozen(config.content), true);
  assert.equal(Object.isFrozen(config.email), true);
});

test("loadConfig accepts explicit server and client settings", () => {
  const config = loadConfig({
    ...VALID_ENVIRONMENT,
    PORT: "8080",
    CLIENT_URL: "https://admin.example.com/",
  });

  assert.equal(config.port, 8080);
  assert.equal(config.clientUrl, "https://admin.example.com");
});

test("production configuration requires secure session cookies", () => {
  const config = loadConfig({
    ...VALID_ENVIRONMENT,
    NODE_ENV: "production",
    CLIENT_URL: "https://admin.example.com",
  });

  assert.equal(config.auth.cookieSecure, true);
  assert.equal(config.auth.cookieSameSite, "lax");
});

test("loadConfig rejects a missing required database value", () => {
  const environment = { ...VALID_ENVIRONMENT };
  delete environment.DB_PASSWORD;

  assert.throws(
    () => loadConfig(environment),
    /Missing required environment variable: DB_PASSWORD/
  );
});

test("loadConfig requires catalog image storage configuration", () => {
  const environment = { ...VALID_ENVIRONMENT };
  delete environment.CATALOG_IMAGE_STORAGE_DIR;

  assert.throws(
    () => loadConfig(environment),
    /Missing required environment variable: CATALOG_IMAGE_STORAGE_DIR/
  );
});

test("loadConfig requires separate Website Content image storage", () => {
  const environment = { ...VALID_ENVIRONMENT };
  delete environment.CONTENT_IMAGE_STORAGE_DIR;

  assert.throws(
    () => loadConfig(environment),
    /Missing required environment variable: CONTENT_IMAGE_STORAGE_DIR/
  );
});

test("loadConfig rejects invalid application and database ports", () => {
  assert.throws(
    () => loadConfig({ ...VALID_ENVIRONMENT, PORT: "0" }),
    /PORT must be an integer between 1 and 65535/
  );
  assert.throws(
    () => loadConfig({ ...VALID_ENVIRONMENT, DB_PORT: "not-a-port" }),
    /DB_PORT must be an integer between 1 and 65535/
  );
});

test("loadConfig rejects a non-HTTP client URL", () => {
  assert.throws(
    () => loadConfig({ ...VALID_ENVIRONMENT, CLIENT_URL: "ftp://example.com" }),
    /CLIENT_URL must be a valid HTTP or HTTPS URL/
  );
});

test("loadConfig requires approved cookie and HMAC configuration", () => {
  assert.throws(
    () => loadConfig({ ...VALID_ENVIRONMENT, ADMIN_COOKIE_SAME_SITE: "none" }),
    /ADMIN_COOKIE_SAME_SITE must be lax/
  );
  assert.throws(
    () =>
      loadConfig({ ...VALID_ENVIRONMENT, AUTH_RATE_LIMIT_HMAC_KEY: "short" }),
    /at least 32 bytes/
  );
});
