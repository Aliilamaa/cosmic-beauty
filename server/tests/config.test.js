import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, loadDatabaseConfig } from "../config/env.js";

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
    appEnvironment: "development",
    port: 5000,
    clientUrl: "http://localhost:5173",
    trustProxyMode: "none",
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
    APP_ENV: "production",
    TRUST_PROXY_MODE: "loopback",
    CLIENT_URL: "https://admin.example.com",
  });

  assert.equal(config.auth.cookieSecure, true);
  assert.equal(config.auth.cookieSameSite, "lax");
});

test("TRUST_PROXY_MODE defaults to none only where no proxy is deployed", () => {
  assert.equal(loadConfig(VALID_ENVIRONMENT).trustProxyMode, "none");
  assert.equal(
    loadConfig({ ...VALID_ENVIRONMENT, TRUST_PROXY_MODE: "none" })
      .trustProxyMode,
    "none"
  );
  assert.equal(
    loadConfig({ ...VALID_ENVIRONMENT, TRUST_PROXY_MODE: "  LOOPBACK  " })
      .trustProxyMode,
    "loopback"
  );
});

test("TRUST_PROXY_MODE must be stated explicitly once deployed", () => {
  for (const appEnvironment of ["staging", "production"]) {
    const deployed = {
      ...VALID_ENVIRONMENT,
      NODE_ENV: "production",
      APP_ENV: appEnvironment,
      CLIENT_URL: "https://admin.example.com",
    };
    // APP_ENV alone must never enable, or silently assume, proxy trust.
    assert.throws(
      () => loadConfig(deployed),
      /TRUST_PROXY_MODE must be none or loopback when APP_ENV is staging or production/
    );
    assert.equal(
      loadConfig({ ...deployed, TRUST_PROXY_MODE: "loopback" }).trustProxyMode,
      "loopback"
    );
    assert.equal(
      loadConfig({ ...deployed, TRUST_PROXY_MODE: "none" }).trustProxyMode,
      "none"
    );
  }
});

test("TRUST_PROXY_MODE rejects anything outside the approved modes", () => {
  for (const value of ["true", "all", "1", "lo", "127.0.0.1"]) {
    assert.throws(
      () => loadConfig({ ...VALID_ENVIRONMENT, TRUST_PROXY_MODE: value }),
      /TRUST_PROXY_MODE must be none or loopback/
    );
  }
});

test("migrations still resolve without any proxy configuration", () => {
  // loadDatabaseConfig is what scripts/migrate.js uses; INFRA-1a's DB-only
  // invariant must survive the addition of TRUST_PROXY_MODE.
  const config = loadDatabaseConfig({
    NODE_ENV: "production",
    APP_ENV: "staging",
    DB_HOST: "localhost",
    DB_PORT: "5432",
    DB_NAME: "cosmic_beauty",
    DB_USER: "cosmic_beauty_app",
    DB_PASSWORD: "test-password",
  });
  assert.equal(config.appEnvironment, "staging");
  assert.equal(config.trustProxyMode, undefined);
});

test("APP_ENV defaults to the deployment profile NODE_ENV already implies", () => {
  assert.equal(loadConfig(VALID_ENVIRONMENT).appEnvironment, "development");
  assert.equal(
    loadConfig({ ...VALID_ENVIRONMENT, APP_ENV: "development" }).appEnvironment,
    "development"
  );

  const testEnvironment = { ...VALID_ENVIRONMENT, NODE_ENV: "test" };
  assert.equal(loadConfig(testEnvironment).appEnvironment, "test");
  assert.equal(
    loadConfig({ ...testEnvironment, APP_ENV: "test" }).appEnvironment,
    "test"
  );
});

test("staging keeps production-grade cookies while staying distinguishable", () => {
  const staging = loadConfig({
    ...VALID_ENVIRONMENT,
    NODE_ENV: "production",
    APP_ENV: "staging",
    TRUST_PROXY_MODE: "loopback",
    CLIENT_URL: "https://staging.example.com",
  });

  assert.equal(staging.appEnvironment, "staging");
  assert.equal(staging.nodeEnvironment, "production");
  // Staging must not weaken transport security to be recognisable as staging.
  assert.equal(staging.auth.cookieSecure, true);
});

test("APP_ENV is mandatory when NODE_ENV is production", () => {
  const environment = { ...VALID_ENVIRONMENT, NODE_ENV: "production" };
  delete environment.APP_ENV;

  assert.throws(
    () => loadConfig(environment),
    /APP_ENV must be staging or production when NODE_ENV is production/
  );
  for (const blank of ["", "   "]) {
    assert.throws(
      () => loadConfig({ ...environment, APP_ENV: blank }),
      /APP_ENV must be staging or production when NODE_ENV is production/
    );
  }
});

test("APP_ENV rejects values outside the approved profile list", () => {
  for (const value of ["prod", "stage", "qa", "Production!"]) {
    assert.throws(
      () => loadConfig({ ...VALID_ENVIRONMENT, APP_ENV: value }),
      /APP_ENV must be development, test, staging, or production/
    );
  }
});

test("APP_ENV is normalised but never inferred", () => {
  assert.equal(
    loadConfig({
      ...VALID_ENVIRONMENT,
      NODE_ENV: "production",
      APP_ENV: "  STAGING  ",
      TRUST_PROXY_MODE: "loopback",
    }).appEnvironment,
    "staging"
  );
});

test("incompatible NODE_ENV and APP_ENV pairings are rejected", () => {
  const incompatible = [
    ["development", "test"],
    ["development", "staging"],
    ["development", "production"],
    ["test", "development"],
    ["test", "staging"],
    ["test", "production"],
    ["production", "development"],
    ["production", "test"],
  ];

  for (const [nodeEnvironment, appEnvironment] of incompatible) {
    assert.throws(
      () =>
        loadConfig({
          ...VALID_ENVIRONMENT,
          NODE_ENV: nodeEnvironment,
          APP_ENV: appEnvironment,
        }),
      new RegExp(
        `APP_ENV ${appEnvironment} is not allowed when NODE_ENV is ${nodeEnvironment}`
      )
    );
  }
});

test("migrations resolve a profile from database configuration alone", () => {
  // loadDatabaseConfig is what scripts/migrate.js uses, so it must never
  // require email, auth, cookie or image-storage configuration.
  const environment = {
    NODE_ENV: "production",
    APP_ENV: "staging",
    DB_HOST: "localhost",
    DB_PORT: "5432",
    DB_NAME: "cosmic_beauty",
    DB_USER: "cosmic_beauty_app",
    DB_PASSWORD: "test-password",
  };
  const config = loadDatabaseConfig(environment);

  assert.equal(config.appEnvironment, "staging");
  assert.equal(config.nodeEnvironment, "production");
  assert.equal(config.database.database, "cosmic_beauty");
  assert.equal(Object.isFrozen(config), true);

  const missingProfile = { ...environment };
  delete missingProfile.APP_ENV;
  assert.throws(() => loadDatabaseConfig(missingProfile), /APP_ENV/);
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
