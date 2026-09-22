import assert from "node:assert/strict";
import test from "node:test";
import {
  loadConfig,
  loadDatabaseConfig,
  loadMigrationDatabaseConfig,
} from "../config/env.js";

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

/* A deployed profile must state r2 explicitly, so every staging/production
   fixture below carries this. The values are synthetic and never printed. */
const R2_ENVIRONMENT = Object.freeze({
  IMAGE_STORAGE_PROVIDER: "r2",
  R2_ACCOUNT_ID: "abc123def456",
  R2_IMAGE_BUCKET: "cosmic-beauty-images",
  R2_ACCESS_KEY_ID: "synthetic-access-key-id",
  R2_SECRET_ACCESS_KEY: "synthetic-secret-access-key",
});

test("loadConfig normalizes valid configuration and applies defaults", () => {
  const config = loadConfig(VALID_ENVIRONMENT);

  assert.deepEqual(config, {
    nodeEnvironment: "development",
    appEnvironment: "development",
    port: 5000,
    bindHost: "127.0.0.1",
    clientUrl: "http://localhost:5173",
    publicApiUrl: "http://localhost:5000",
    trustProxyMode: "none",
    auth: {
      cookieSameSite: "lax",
      cookieSecure: false,
      rateLimitHmacKey: "12345678901234567890123456789012",
      sessionTtlMilliseconds: 28_800_000,
      passwordTokenTtlMilliseconds: 3_600_000,
      bcryptCost: 12,
    },
    imageStorage: {
      provider: "local",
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
  assert.equal(Object.isFrozen(config.imageStorage), true);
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
    ...R2_ENVIRONMENT,
    NODE_ENV: "production",
    APP_ENV: "production",
    TRUST_PROXY_MODE: "loopback",
    CLIENT_URL: "https://admin.example.com",
  });

  assert.equal(config.auth.cookieSecure, true);
  assert.equal(config.auth.cookieSameSite, "lax");
});

const STAGING_RESEND = Object.freeze({
  ...VALID_ENVIRONMENT,
  ...R2_ENVIRONMENT,
  NODE_ENV: "production",
  APP_ENV: "staging",
  TRUST_PROXY_MODE: "loopback",
  CLIENT_URL: "https://staging.example.com",
  PUBLIC_API_URL: "https://api.staging.example.com",
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "synthetic-api-key",
  EMAIL_FROM_NAME: "Cosmic Beauty",
  EMAIL_FROM_ADDRESS: "notifications@example.test",
  EMAIL_REPLY_TO_ADDRESS: "support@example.test",
  EMAIL_PAYLOAD_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  RESEND_WEBHOOK_SIGNING_SECRET: "synthetic-webhook-secret",
});

test("public API origin is separate from CLIENT_URL and rejects unsafe URL parts", () => {
  assert.equal(
    loadConfig({ ...VALID_ENVIRONMENT, PORT: "8080" }).publicApiUrl,
    "http://localhost:8080"
  );
  const config = loadConfig({
    ...VALID_ENVIRONMENT,
    CLIENT_URL: "https://shop.example.test",
    PUBLIC_API_URL: "https://api.example.test/",
  });
  assert.equal(config.publicApiUrl, "https://api.example.test");
  assert.equal(config.clientUrl, "https://shop.example.test");
  for (const value of [
    "javascript:alert(1)",
    "ftp://example.test",
    "https://user:secret@example.test",
    "https://example.test/api",
    "https://example.test/?token=secret",
    "https://example.test/#secret",
    "https://exam\nple.test",
    "not a url",
  ]) {
    assert.throws(
      () => loadConfig({ ...VALID_ENVIRONMENT, PUBLIC_API_URL: value }),
      /PUBLIC_API_URL/
    );
  }
});

test("deployed email requires an explicit HTTPS public API origin", () => {
  for (const appEnvironment of ["staging", "production"]) {
    const config = {
      ...STAGING_RESEND,
      APP_ENV: appEnvironment,
      STAGING_EMAIL_ALLOWED_RECIPIENTS: "qa@example.test",
    };
    assert.equal(
      loadConfig(config).publicApiUrl,
      STAGING_RESEND.PUBLIC_API_URL
    );
    assert.throws(
      () => loadConfig({ ...config, PUBLIC_API_URL: "" }),
      /PUBLIC_API_URL is required/
    );
    assert.throws(
      () =>
        loadConfig({ ...config, PUBLIC_API_URL: "http://api.example.test" }),
      /PUBLIC_API_URL must use https/
    );
    assert.equal(
      loadConfig({ ...config, EMAIL_PROVIDER: "disabled", PUBLIC_API_URL: "" })
        .publicApiUrl,
      null
    );
  }
});

test("staging Resend requires an explicit approved recipient list", () => {
  const missing = { ...STAGING_RESEND };
  delete missing.STAGING_EMAIL_ALLOWED_RECIPIENTS;
  assert.throws(
    () => loadConfig(missing),
    /STAGING_EMAIL_ALLOWED_RECIPIENTS must list at least one approved email address/
  );
  for (const empty of ["", "   ", ",", " , , "]) {
    assert.throws(
      () =>
        loadConfig({
          ...STAGING_RESEND,
          STAGING_EMAIL_ALLOWED_RECIPIENTS: empty,
        }),
      /STAGING_EMAIL_ALLOWED_RECIPIENTS must list at least one approved email address/
    );
  }
});

test("a malformed approved recipient fails startup without printing values", () => {
  for (const malformed of [
    "not-an-address",
    "qa@example.test, broken",
    "qa@example.test,@example.test",
    `qa@example.test,${"x".repeat(250)}@example.test`,
  ]) {
    assert.throws(
      () =>
        loadConfig({
          ...STAGING_RESEND,
          STAGING_EMAIL_ALLOWED_RECIPIENTS: malformed,
        }),
      (error) => {
        assert.match(
          error.message,
          /STAGING_EMAIL_ALLOWED_RECIPIENTS must be one valid email address/
        );
        // The variable may be named; its values may not be printed.
        assert.doesNotMatch(error.message, /qa@example\.test/);
        assert.doesNotMatch(error.message, /not-an-address/);
        return true;
      }
    );
  }
});

test("approved recipients are normalised, deduplicated and immutable", () => {
  const config = loadConfig({
    ...STAGING_RESEND,
    STAGING_EMAIL_ALLOWED_RECIPIENTS:
      "  QA@Example.TEST , qa@example.test,Owner@example.test , ",
  });
  const allowlist = config.email.recipientAllowlist;
  assert.deepEqual(allowlist, ["qa@example.test", "owner@example.test"]);
  // A frozen array, because Object.freeze cannot stop Set.add.
  assert.equal(Array.isArray(allowlist), true);
  assert.equal(Object.isFrozen(allowlist), true);
  assert.throws(() => allowlist.push("stranger@example.test"), TypeError);
  assert.throws(() => {
    allowlist[0] = "stranger@example.test";
  }, TypeError);
});

test("staging with email disabled needs no approved recipient list", () => {
  const disabled = { ...STAGING_RESEND, EMAIL_PROVIDER: "disabled" };
  delete disabled.STAGING_EMAIL_ALLOWED_RECIPIENTS;
  // The existing disabled shape is preserved exactly: no allowlist is demanded
  // and none is exposed, so no dummy recipient has to be invented.
  assert.deepEqual(loadConfig(disabled).email, {
    provider: "disabled",
    enabled: false,
  });
});

test("approved recipients reject control characters before trimming", () => {
  for (const entry of [
    "\tqa@example.test",
    "\nqa@example.test",
    "qa@example.test\r\n",
    "qa@example.test\u0000",
    `${"x".repeat(250)}@example.test`,
  ]) {
    assert.throws(
      () =>
        loadConfig({
          ...STAGING_RESEND,
          STAGING_EMAIL_ALLOWED_RECIPIENTS: entry,
        }),
      (error) => {
        assert.match(
          error.message,
          /STAGING_EMAIL_ALLOWED_RECIPIENTS must be one valid email address/
        );
        assert.doesNotMatch(error.message, /qa@example\.test/);
        return true;
      }
    );
  }
});

test("configured From and Reply-To addresses use the same rule", () => {
  /* readRequiredValue trims surrounding whitespace before validation, which is
     long-standing behaviour and is deliberately left alone: an edge newline on
     a configured address yields a clean address and injects nothing. An
     embedded control character survives the trim and must still be refused. */
  for (const key of ["EMAIL_FROM_ADDRESS", "EMAIL_REPLY_TO_ADDRESS"]) {
    assert.throws(
      () =>
        loadConfig({
          ...STAGING_RESEND,
          STAGING_EMAIL_ALLOWED_RECIPIENTS: "qa@example.test",
          [key]: "notif\nications@example.test",
        }),
      new RegExp(`${key} must be one valid email address`)
    );
    assert.throws(
      () =>
        loadConfig({
          ...STAGING_RESEND,
          STAGING_EMAIL_ALLOWED_RECIPIENTS: "qa@example.test",
          [key]: "notifications@example.test\u0000",
        }),
      new RegExp(`${key} must be one valid email address`)
    );
  }
});

test("staging still refuses the console provider", () => {
  assert.throws(
    () => loadConfig({ ...STAGING_RESEND, EMAIL_PROVIDER: "console" }),
    /EMAIL_PROVIDER=console is not allowed when NODE_ENV is production/
  );
});

test("the staging recipient list never restricts production", () => {
  const production = loadConfig({
    ...STAGING_RESEND,
    APP_ENV: "production",
    STAGING_EMAIL_ALLOWED_RECIPIENTS: "qa@example.test",
  });
  assert.equal(production.appEnvironment, "production");
  assert.equal(production.email.recipientAllowlist, undefined);
});

test("development and test ignore the staging recipient list", () => {
  for (const nodeEnvironment of ["development", "test"]) {
    const config = loadConfig({
      ...VALID_ENVIRONMENT,
      NODE_ENV: nodeEnvironment,
      STAGING_EMAIL_ALLOWED_RECIPIENTS: "qa@example.test",
    });
    assert.equal(config.email.recipientAllowlist, undefined);
  }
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
      ...R2_ENVIRONMENT,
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
    ...R2_ENVIRONMENT,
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
    ...R2_ENVIRONMENT,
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
  const environment = {
    ...VALID_ENVIRONMENT,
    ...R2_ENVIRONMENT,
    NODE_ENV: "production",
  };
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
      ...R2_ENVIRONMENT,
      NODE_ENV: "production",
      APP_ENV: "  STAGING  ",
      TRUST_PROXY_MODE: "loopback",
      CLIENT_URL: "https://staging.example.com",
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
    ...R2_ENVIRONMENT,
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

/* CLIENT_URL is the CORS allow-list, the trusted-origin CSRF comparison and the
   base of every password-reset link, so a deployed profile may neither inherit
   the development default nor accept a plaintext origin. */
test("CLIENT_URL must be stated and https once deployed", () => {
  for (const appEnvironment of ["staging", "production"]) {
    const deployed = {
      ...VALID_ENVIRONMENT,
      ...R2_ENVIRONMENT,
      NODE_ENV: "production",
      APP_ENV: appEnvironment,
      TRUST_PROXY_MODE: "loopback",
      CLIENT_URL: "https://admin.example.com",
    };

    const missing = { ...deployed };
    delete missing.CLIENT_URL;
    assert.throws(
      () => loadConfig(missing),
      /CLIENT_URL must be set when APP_ENV is staging or production/
    );
    assert.throws(
      () => loadConfig({ ...deployed, CLIENT_URL: "   " }),
      /CLIENT_URL must be set when APP_ENV is staging or production/
    );
    assert.throws(
      () => loadConfig({ ...deployed, CLIENT_URL: "http://admin.example.com" }),
      /CLIENT_URL must use https when APP_ENV is staging or production/
    );
    assert.equal(loadConfig(deployed).clientUrl, "https://admin.example.com");
  }
});

/* Migrations must run as an identity that owns the schema objects, so the runtime
   role can own nothing. Falling back to DB_USER on a deployed profile would hand
   ownership to the runtime role and only fail deploymentReadinessService after
   the migration had already been applied. */
test("migrations demand a dedicated migrator identity once deployed", () => {
  const deployed = {
    ...VALID_ENVIRONMENT,
    ...R2_ENVIRONMENT,
    NODE_ENV: "production",
    APP_ENV: "production",
    TRUST_PROXY_MODE: "loopback",
    CLIENT_URL: "https://admin.example.com",
  };

  assert.throws(
    () => loadMigrationDatabaseConfig(deployed),
    /DB_MIGRATION_USER must be set when APP_ENV is staging or production/
  );
  assert.throws(
    () =>
      loadMigrationDatabaseConfig({ ...deployed, DB_MIGRATION_USER: "   " }),
    /DB_MIGRATION_USER must be set when APP_ENV is staging or production/
  );
  assert.throws(
    () =>
      loadMigrationDatabaseConfig({
        ...deployed,
        DB_MIGRATION_USER: "cosmic_beauty_migrator",
      }),
    /DB_MIGRATION_PASSWORD/
  );

  const migrator = loadMigrationDatabaseConfig({
    ...deployed,
    DB_MIGRATION_USER: "cosmic_beauty_migrator",
    DB_MIGRATION_PASSWORD: "synthetic-migrator-password",
  });
  assert.equal(migrator.database.user, "cosmic_beauty_migrator");
  assert.notEqual(migrator.database.user, deployed.DB_USER);
  // Host, port and database are shared with the runtime identity by design.
  assert.equal(migrator.database.host, deployed.DB_HOST);
  assert.equal(migrator.database.database, deployed.DB_NAME);
});

test("migrations keep the single-identity workflow in development", () => {
  const local = loadMigrationDatabaseConfig(VALID_ENVIRONMENT);

  assert.equal(local.database.user, VALID_ENVIRONMENT.DB_USER);
  assert.equal(
    loadMigrationDatabaseConfig({
      ...VALID_ENVIRONMENT,
      DB_MIGRATION_USER: "local_migrator",
      DB_MIGRATION_PASSWORD: "synthetic-migrator-password",
    }).database.user,
    "local_migrator",
    "an explicit local migrator is still honoured"
  );
});

test("the runtime application never consumes migration credentials", () => {
  const withMigrator = {
    ...VALID_ENVIRONMENT,
    DB_MIGRATION_USER: "cosmic_beauty_migrator",
    DB_MIGRATION_PASSWORD: "synthetic-migrator-password",
  };

  assert.equal(
    loadDatabaseConfig(withMigrator).database.user,
    VALID_ENVIRONMENT.DB_USER
  );
  assert.equal(
    JSON.stringify(loadConfig(withMigrator)).includes("migrator"),
    false,
    "migration credentials leaked into the runtime configuration"
  );
});

test("CLIENT_URL keeps its development default and accepts http locally", () => {
  const withoutClientUrl = { ...VALID_ENVIRONMENT };
  delete withoutClientUrl.CLIENT_URL;

  assert.equal(
    loadConfig(withoutClientUrl).clientUrl,
    "http://localhost:5173",
    "development must keep the documented default"
  );
  assert.equal(
    loadConfig({ ...VALID_ENVIRONMENT, CLIENT_URL: "http://localhost:4173" })
      .clientUrl,
    "http://localhost:4173"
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

/* Image storage provider selection.
 *
 * The rule mirrors TRUST_PROXY_MODE: a provider is never inferred from the
 * deployment profile, and a deployed profile may not fall back to a local
 * filesystem that will not survive the host being rebuilt. */

test("the image storage provider defaults to local off a deployed profile", () => {
  for (const nodeEnvironment of ["development", "test"]) {
    const config = loadConfig({
      ...VALID_ENVIRONMENT,
      NODE_ENV: nodeEnvironment,
      DB_NAME:
        nodeEnvironment === "test" ? "cosmic_beauty_test" : "cosmic_beauty",
    });
    assert.deepEqual(config.imageStorage, { provider: "local" });
    assert.equal(Object.isFrozen(config.imageStorage), true);
  }
  assert.equal(
    loadConfig({ ...VALID_ENVIRONMENT, IMAGE_STORAGE_PROVIDER: "local" })
      .imageStorage.provider,
    "local"
  );
});

test("the image storage provider is normalised but never guessed", () => {
  assert.equal(
    loadConfig({
      ...VALID_ENVIRONMENT,
      ...R2_ENVIRONMENT,
      IMAGE_STORAGE_PROVIDER: "  R2  ",
    }).imageStorage.provider,
    "r2"
  );
  for (const value of ["s3", "cloudflare", "1", "LOCAL_", "r 2"]) {
    assert.throws(
      () => loadConfig({ ...VALID_ENVIRONMENT, IMAGE_STORAGE_PROVIDER: value }),
      /IMAGE_STORAGE_PROVIDER must be local or r2/
    );
  }
});

test("a deployed profile may not omit or downgrade image storage", () => {
  for (const appEnvironment of ["staging", "production"]) {
    const deployed = {
      ...VALID_ENVIRONMENT,
      NODE_ENV: "production",
      APP_ENV: appEnvironment,
      TRUST_PROXY_MODE: "loopback",
      CLIENT_URL: "https://example.com",
    };
    assert.throws(
      () => loadConfig(deployed),
      /IMAGE_STORAGE_PROVIDER must be r2 when APP_ENV is staging or production/,
      `${appEnvironment} accepted a missing provider`
    );
    assert.throws(
      () => loadConfig({ ...deployed, IMAGE_STORAGE_PROVIDER: "local" }),
      /IMAGE_STORAGE_PROVIDER=local is not allowed when APP_ENV is staging or production/,
      `${appEnvironment} accepted permanent local storage`
    );
  }
});

test("R2 configuration validates every server-only value", () => {
  for (const key of [
    "R2_ACCOUNT_ID",
    "R2_IMAGE_BUCKET",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
  ]) {
    /* The two secrets are read with preserveWhitespace, matching RESEND_API_KEY
       and DB_PASSWORD, so a secret is never silently trimmed. Absent and empty
       are still rejected for all four. */
    const blanks =
      key === "R2_ACCOUNT_ID" || key === "R2_IMAGE_BUCKET"
        ? [undefined, "", "   "]
        : [undefined, ""];
    for (const value of blanks) {
      const environment = { ...VALID_ENVIRONMENT, ...R2_ENVIRONMENT };
      if (value === undefined) delete environment[key];
      else environment[key] = value;
      assert.throws(
        () => loadConfig(environment),
        new RegExp(key),
        `${key} accepted ${JSON.stringify(value)}`
      );
    }
  }
});

test("the R2 endpoint can only be built from a hostname-safe account id", () => {
  for (const accountId of [
    "evil.example.com",
    "a/b",
    "acct id",
    "acct_id",
    "acct-id",
    "../acct",
  ]) {
    assert.throws(
      () =>
        loadConfig({
          ...VALID_ENVIRONMENT,
          ...R2_ENVIRONMENT,
          R2_ACCOUNT_ID: accountId,
        }),
      /R2_ACCOUNT_ID must be an alphanumeric Cloudflare account identifier/,
      `accepted ${accountId}`
    );
  }
  for (const bucket of ["Bad_Bucket", "a", "-leading", "trailing-", "a b"]) {
    assert.throws(
      () =>
        loadConfig({
          ...VALID_ENVIRONMENT,
          ...R2_ENVIRONMENT,
          R2_IMAGE_BUCKET: bucket,
        }),
      /R2_IMAGE_BUCKET must be a valid bucket name/,
      `accepted ${bucket}`
    );
  }
  const config = loadConfig({ ...VALID_ENVIRONMENT, ...R2_ENVIRONMENT });
  assert.equal(
    config.imageStorage.endpoint,
    "https://abc123def456.r2.cloudflarestorage.com"
  );
  assert.equal(config.imageStorage.region, "auto");
  assert.equal(config.imageStorage.maxAttempts, 3);
  assert.equal(config.imageStorage.operationTimeoutMilliseconds, 10_000);
  assert.equal(Object.isFrozen(config.imageStorage), true);
});

test("a failing R2 configuration never prints the secret it rejected", () => {
  const environment = {
    ...VALID_ENVIRONMENT,
    ...R2_ENVIRONMENT,
    R2_ACCOUNT_ID: "not a host",
  };
  try {
    loadConfig(environment);
    assert.fail("expected the account id to be rejected");
  } catch (error) {
    assert.doesNotMatch(error.message, /synthetic-secret-access-key/);
    assert.doesNotMatch(error.message, /synthetic-access-key-id/);
  }
});

test("storage directories are required for local storage and only for it", () => {
  for (const key of [
    "CATALOG_IMAGE_STORAGE_DIR",
    "CONTENT_IMAGE_STORAGE_DIR",
  ]) {
    const local = { ...VALID_ENVIRONMENT };
    delete local[key];
    assert.throws(
      () => loadConfig(local),
      new RegExp(`Missing required environment variable: ${key}`)
    );
  }
  const r2 = { ...VALID_ENVIRONMENT, ...R2_ENVIRONMENT };
  delete r2.CATALOG_IMAGE_STORAGE_DIR;
  delete r2.CONTENT_IMAGE_STORAGE_DIR;
  const config = loadConfig(r2);
  assert.equal(config.catalog.imageStorageDirectory, null);
  assert.equal(config.content.imageStorageDirectory, null);
});

test("R2 credentials are server-only and never exposed to the client", () => {
  const config = loadConfig({ ...VALID_ENVIRONMENT, ...R2_ENVIRONMENT });
  const exposed = Object.keys(config).filter((key) => key.startsWith("VITE_"));
  assert.deepEqual(exposed, []);
  // clientUrl is the only value the browser is ever told about.
  assert.equal(config.clientUrl.includes("r2.cloudflarestorage.com"), false);
});
