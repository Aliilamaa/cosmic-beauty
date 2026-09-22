import {
  containsHeaderControl,
  safeEmailAddress,
} from "../utils/validation.js";

const DEFAULT_PORT = 5000;
const DEFAULT_CLIENT_URL = "http://localhost:5173";
const VALID_NODE_ENVIRONMENTS = new Set(["development", "test", "production"]);
const VALID_APP_ENVIRONMENTS = new Set([
  "development",
  "test",
  "staging",
  "production",
]);
// Staging runs with NODE_ENV=production so Secure cookies stay enabled, which
// leaves NODE_ENV alone unable to separate staging from production. APP_ENV is
// therefore mandatory under NODE_ENV=production, and may only default where the
// deployment profile is already unambiguous.
const VALID_TRUST_PROXY_MODES = new Set(["none", "loopback"]);
const APP_ENVIRONMENTS_BY_NODE_ENV = Object.freeze({
  development: ["development"],
  test: ["test"],
  production: ["staging", "production"],
});
const VALID_EMAIL_PROVIDERS = new Set(["disabled", "resend", "console"]);
const DEPLOYED_BIND_HOST = "127.0.0.1";
const VALID_IMAGE_STORAGE_PROVIDERS = new Set(["local", "r2"]);
// The account id is interpolated into the R2 endpoint hostname, so it is held
// to a hostname-safe shape rather than merely to "present".
const R2_ACCOUNT_ID = /^[a-z0-9]{1,64}$/i;
const R2_BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

function readRequiredValue(
  environment,
  key,
  { preserveWhitespace = false } = {}
) {
  const value = environment[key];
  const normalizedValue = preserveWhitespace ? value : value?.trim();

  if (typeof normalizedValue !== "string" || normalizedValue.length === 0) {
    throw new Error(`Missing required environment variable: ${key}`);
  }

  return normalizedValue;
}

function readPort(value, key, defaultValue) {
  const candidate =
    value === undefined || value === "" ? defaultValue : Number(value);

  if (!Number.isInteger(candidate) || candidate < 1 || candidate > 65535) {
    throw new Error(`${key} must be an integer between 1 and 65535`);
  }

  return candidate;
}

/* This origin is the CORS allow-list, the trusted-origin CSRF comparison and the
   base of every password-reset link, so a deployed profile may not inherit the
   development default or a plaintext scheme. As with BIND_HOST, APP_ENV decides
   only whether stating it is mandatory. */
function readClientUrl(value, appEnvironment) {
  const deployed =
    appEnvironment === "staging" || appEnvironment === "production";
  const stated = typeof value === "string" ? value.trim() : "";

  if (stated.length === 0 && deployed) {
    throw new Error(
      "CLIENT_URL must be set when APP_ENV is staging or production"
    );
  }

  let url;

  try {
    url = new URL(stated || DEFAULT_CLIENT_URL);
  } catch {
    throw new Error("CLIENT_URL must be a valid HTTP or HTTPS URL");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("CLIENT_URL must be a valid HTTP or HTTPS URL");
  }

  if (deployed && url.protocol !== "https:") {
    throw new Error(
      "CLIENT_URL must use https when APP_ENV is staging or production"
    );
  }

  return url.origin;
}

function readPublicApiUrl(value, appEnvironment, emailEnabled, port) {
  const deployed =
    appEnvironment === "staging" || appEnvironment === "production";
  const stated = typeof value === "string" ? value.trim() : "";
  if (typeof value === "string" && containsHeaderControl(value))
    throw new Error("PUBLIC_API_URL must not contain control characters");
  if (!stated && deployed) {
    if (emailEnabled)
      throw new Error("PUBLIC_API_URL is required for deployed email");
    return null;
  }
  let url;
  try {
    url = new URL(stated || `http://localhost:${port}`);
  } catch {
    throw new Error("PUBLIC_API_URL must be an HTTP or HTTPS origin");
  }
  if (
    /\s/.test(stated) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "PUBLIC_API_URL must be an HTTP or HTTPS origin without credentials, path, query or fragment"
    );
  if (deployed && url.protocol !== "https:")
    throw new Error("PUBLIC_API_URL must use https when deployed");
  return url.origin;
}

/* Delegates to the one shared address rule so configuration and the staging
   recipient guard cannot drift apart. The raw value is passed through, because
   the control-character test must run before trim(). */
function assertEmailAddress(value, key) {
  const email = safeEmailAddress(value);
  if (email === null) {
    throw new Error(`${key} must be one valid email address`);
  }
  return email;
}

function readEmailAddress(environment, key) {
  return assertEmailAddress(readRequiredValue(environment, key), key);
}

/* Staging sends through a real Resend account, so it may only reach addresses
   that were explicitly approved. Entries are normalised the same way every
   recipient already is -- trimmed and lowercased -- so membership is tested
   against exactly the bytes that would be transmitted. Errors name the variable
   and never its values. */
function readStagingAllowedRecipients(environment) {
  const key = "STAGING_EMAIL_ALLOWED_RECIPIENTS";
  const rawValue = environment[key];
  const entries =
    typeof rawValue === "string"
      ? rawValue
          .split(",")
          // An empty segment cannot name a recipient, so a trailing comma is
          // tolerated; a malformed non-empty entry is a typo and fails closed.
          .filter((entry) => entry.trim().length > 0)
          .map((entry) => assertEmailAddress(entry, key))
      : [];
  if (entries.length === 0) {
    throw new Error(
      `${key} must list at least one approved email address when APP_ENV is staging and EMAIL_PROVIDER is resend`
    );
  }
  // A frozen array, not a frozen Set: Object.freeze cannot stop Set.add.
  return Object.freeze([...new Set(entries)]);
}

function readEmailPayloadEncryptionKey(environment) {
  const encryptionKey = readRequiredValue(
    environment,
    "EMAIL_PAYLOAD_ENCRYPTION_KEY",
    { preserveWhitespace: true }
  );
  const decoded = Buffer.from(encryptionKey, "base64");
  if (decoded.length !== 32 || decoded.toString("base64") !== encryptionKey) {
    throw new Error(
      "EMAIL_PAYLOAD_ENCRYPTION_KEY must be exactly 32 base64-encoded bytes"
    );
  }
  return encryptionKey;
}

function readEmailConfig(environment, nodeEnvironment, appEnvironment) {
  const provider = readRequiredValue(
    environment,
    "EMAIL_PROVIDER"
  ).toLowerCase();
  if (!VALID_EMAIL_PROVIDERS.has(provider)) {
    throw new Error("EMAIL_PROVIDER must be disabled, resend, or console");
  }
  if (provider === "disabled") {
    return Object.freeze({ provider, enabled: false });
  }
  if (provider === "console") {
    // The console provider prints a local preview instead of delivering mail,
    // so it must never be reachable in production.
    if (nodeEnvironment === "production") {
      throw new Error(
        "EMAIL_PROVIDER=console is not allowed when NODE_ENV is production"
      );
    }
    // Still encrypted: console reuses the same durable outbox, so the payload
    // encryption key remains mandatory. Resend credentials are not.
    return Object.freeze({
      provider,
      enabled: true,
      payloadEncryptionKey: readEmailPayloadEncryptionKey(environment),
      providerTimeoutMilliseconds: 10_000,
      workerPollMilliseconds: 30_000,
      terminalRetentionDays: 90,
    });
  }

  const fromName = readRequiredValue(environment, "EMAIL_FROM_NAME");
  if (fromName.length > 100 || containsHeaderControl(fromName)) {
    throw new Error(
      "EMAIL_FROM_NAME must contain at most 100 characters and no control characters"
    );
  }
  const encryptionKey = readEmailPayloadEncryptionKey(environment);

  return Object.freeze({
    provider,
    enabled: true,
    apiKey: readRequiredValue(environment, "RESEND_API_KEY", {
      preserveWhitespace: true,
    }),
    fromName,
    fromAddress: readEmailAddress(environment, "EMAIL_FROM_ADDRESS"),
    replyToAddress: readEmailAddress(environment, "EMAIL_REPLY_TO_ADDRESS"),
    payloadEncryptionKey: encryptionKey,
    webhookSigningSecret: readRequiredValue(
      environment,
      "RESEND_WEBHOOK_SIGNING_SECRET",
      { preserveWhitespace: true }
    ),
    providerTimeoutMilliseconds: 10_000,
    workerPollMilliseconds: 30_000,
    terminalRetentionDays: 90,
    /* Only staging restricts recipients, and only when a provider can actually
       send. EMAIL_PROVIDER=disabled returns earlier, so an operator who turned
       email off is never asked to invent an approved address. */
    ...(appEnvironment === "staging"
      ? { recipientAllowlist: readStagingAllowedRecipients(environment) }
      : {}),
  });
}

// APP_ENV identifies the deployment profile only. It never authorises trusted
// proxy or forwarded-header behaviour, which gets its own explicit configuration.
function readAppEnvironment(environment, nodeEnvironment) {
  const rawValue = environment.APP_ENV;
  const value =
    typeof rawValue === "string" ? rawValue.trim().toLowerCase() : "";

  if (value.length === 0) {
    if (nodeEnvironment === "production") {
      throw new Error(
        "APP_ENV must be staging or production when NODE_ENV is production"
      );
    }
    return nodeEnvironment;
  }

  if (!VALID_APP_ENVIRONMENTS.has(value)) {
    throw new Error(
      "APP_ENV must be development, test, staging, or production"
    );
  }

  if (!APP_ENVIRONMENTS_BY_NODE_ENV[nodeEnvironment].includes(value)) {
    throw new Error(
      `APP_ENV ${value} is not allowed when NODE_ENV is ${nodeEnvironment}`
    );
  }

  return value;
}

/* Proxy trust is never implied by the deployment profile: enabling it always
   requires setting TRUST_PROXY_MODE. APP_ENV decides only whether stating it is
   mandatory, so a deployed host cannot fall back to a silent default. */
function readTrustProxyMode(environment, appEnvironment) {
  const rawValue = environment.TRUST_PROXY_MODE;
  const value =
    typeof rawValue === "string" ? rawValue.trim().toLowerCase() : "";

  if (value.length === 0) {
    if (appEnvironment === "staging" || appEnvironment === "production") {
      throw new Error(
        "TRUST_PROXY_MODE must be none or loopback when APP_ENV is staging or production"
      );
    }
    return "none";
  }

  if (!VALID_TRUST_PROXY_MODES.has(value)) {
    throw new Error("TRUST_PROXY_MODE must be none or loopback");
  }

  return value;
}

/* Permanent local filesystem storage cannot survive a rebuild, resize or
   snapshot restore of the host, so a deployed profile may never select it.
   As with TRUST_PROXY_MODE, APP_ENV decides only whether stating the provider
   is mandatory -- the provider itself is never inferred from the profile. */
/* NGINX is the only public entrypoint and proxies specifically to 127.0.0.1, so a
   deployed listener may be at that exact address and nowhere else. Firewalling is
   defence in depth, not the control: a rule change must not be able to expose the
   Node port, and a "valid but different" loopback -- ::1, or a localhost that
   resolves to it -- would pass Node and still miss the proxy. Development may bind
   elsewhere to reach the dev server from another device. */
function readBindHost(environment, appEnvironment) {
  const deployed =
    appEnvironment === "staging" || appEnvironment === "production";
  const rawValue = environment.BIND_HOST;
  const value = typeof rawValue === "string" ? rawValue.trim() : "";

  if (value.length === 0) return DEPLOYED_BIND_HOST;

  if (deployed && value !== DEPLOYED_BIND_HOST) {
    throw new Error(
      "BIND_HOST must be 127.0.0.1 when APP_ENV is staging or production"
    );
  }

  return value;
}

function readImageStorageConfig(environment, appEnvironment) {
  const deployed =
    appEnvironment === "staging" || appEnvironment === "production";
  const rawValue = environment.IMAGE_STORAGE_PROVIDER;
  const provider =
    typeof rawValue === "string" ? rawValue.trim().toLowerCase() : "";

  if (provider.length === 0) {
    if (deployed) {
      throw new Error(
        "IMAGE_STORAGE_PROVIDER must be r2 when APP_ENV is staging or production"
      );
    }
    return Object.freeze({ provider: "local" });
  }

  if (!VALID_IMAGE_STORAGE_PROVIDERS.has(provider)) {
    throw new Error("IMAGE_STORAGE_PROVIDER must be local or r2");
  }

  if (provider === "local") {
    if (deployed) {
      throw new Error(
        "IMAGE_STORAGE_PROVIDER=local is not allowed when APP_ENV is staging or production"
      );
    }
    return Object.freeze({ provider });
  }

  const accountId = readRequiredValue(environment, "R2_ACCOUNT_ID");
  if (!R2_ACCOUNT_ID.test(accountId)) {
    throw new Error(
      "R2_ACCOUNT_ID must be an alphanumeric Cloudflare account identifier"
    );
  }
  const bucket = readRequiredValue(environment, "R2_IMAGE_BUCKET");
  if (!R2_BUCKET.test(bucket)) {
    throw new Error("R2_IMAGE_BUCKET must be a valid bucket name");
  }

  return Object.freeze({
    provider,
    bucket,
    // Derived once here so no adapter ever builds a URL out of raw input.
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    region: "auto",
    accessKeyId: readRequiredValue(environment, "R2_ACCESS_KEY_ID", {
      preserveWhitespace: true,
    }),
    secretAccessKey: readRequiredValue(environment, "R2_SECRET_ACCESS_KEY", {
      preserveWhitespace: true,
    }),
    operationTimeoutMilliseconds: 10_000,
    maxAttempts: 3,
  });
}

export function loadDatabaseConfig(environment = process.env) {
  const nodeEnvironment = readRequiredValue(environment, "NODE_ENV");
  if (!VALID_NODE_ENVIRONMENTS.has(nodeEnvironment))
    throw new Error("NODE_ENV must be development, test, or production");
  return Object.freeze({
    nodeEnvironment,
    appEnvironment: readAppEnvironment(environment, nodeEnvironment),
    database: Object.freeze({
      host: readRequiredValue(environment, "DB_HOST"),
      port: readPort(environment.DB_PORT, "DB_PORT"),
      database: readRequiredValue(environment, "DB_NAME"),
      user: readRequiredValue(environment, "DB_USER"),
      password: readRequiredValue(environment, "DB_PASSWORD", {
        preserveWhitespace: true,
      }),
    }),
  });
}

/* Migrations run as a separate identity that owns the schema objects it creates,
   which is what lets the runtime role own nothing -- deploymentReadinessService
   refuses to become ready otherwise. A deployed profile must therefore state that
   identity: silently falling back to DB_USER would hand ownership to the runtime
   role and fail readiness only after the migration had already been applied.
   Development keeps the single-identity workflow. These two keys belong to the
   migration command, not to the long-running application, so they are documented
   in the deployment runbook rather than in .env.example. */
export function loadMigrationDatabaseConfig(environment = process.env) {
  const { appEnvironment, database } = loadDatabaseConfig(environment);
  const deployed =
    appEnvironment === "staging" || appEnvironment === "production";
  const stated =
    typeof environment.DB_MIGRATION_USER === "string" &&
    environment.DB_MIGRATION_USER.trim().length > 0;

  if (deployed && !stated) {
    throw new Error(
      "DB_MIGRATION_USER must be set when APP_ENV is staging or production"
    );
  }
  if (!stated) return Object.freeze({ appEnvironment, database });

  return Object.freeze({
    appEnvironment,
    database: Object.freeze({
      host: database.host,
      port: database.port,
      database: database.database,
      user: readRequiredValue(environment, "DB_MIGRATION_USER"),
      password: readRequiredValue(environment, "DB_MIGRATION_PASSWORD", {
        preserveWhitespace: true,
      }),
    }),
  });
}

export function loadCatalogImportConfig(environment = process.env) {
  const databaseConfig = loadDatabaseConfig(environment);
  /* The importer resolves image storage the same way the app does, so a
     deployed import cannot quietly write derivatives to local disk while the
     running site serves them from R2. readImageStorageConfig keeps ownership of
     the rule that local is refused when APP_ENV is staging or production. */
  const imageStorage = readImageStorageConfig(
    environment,
    databaseConfig.appEnvironment
  );
  return Object.freeze({
    ...databaseConfig,
    imageStorage,
    catalog: Object.freeze({
      /* Only the local adapter has a root directory; requiring it under r2
         would demand a meaningless path from a deployed import. */
      imageStorageDirectory:
        imageStorage.provider === "local"
          ? readRequiredValue(environment, "CATALOG_IMAGE_STORAGE_DIR")
          : null,
    }),
  });
}

export function loadConfig(environment = process.env) {
  const databaseConfig = loadDatabaseConfig(environment);
  const nodeEnvironment = databaseConfig.nodeEnvironment;
  const cookieSameSite = readRequiredValue(
    environment,
    "ADMIN_COOKIE_SAME_SITE"
  ).toLowerCase();
  const rateLimitHmacKey = readRequiredValue(
    environment,
    "AUTH_RATE_LIMIT_HMAC_KEY",
    { preserveWhitespace: true }
  );
  const imageStorage = readImageStorageConfig(
    environment,
    databaseConfig.appEnvironment
  );
  // Only the local provider has directories to provision; demanding a path
  // under r2 would invite an invented one that nothing ever writes to.
  const localImageStorage = imageStorage.provider === "local";
  const catalogImageStorageDirectory = localImageStorage
    ? readRequiredValue(environment, "CATALOG_IMAGE_STORAGE_DIR")
    : null;
  const contentImageStorageDirectory = localImageStorage
    ? readRequiredValue(environment, "CONTENT_IMAGE_STORAGE_DIR")
    : null;

  if (!VALID_NODE_ENVIRONMENTS.has(nodeEnvironment)) {
    throw new Error("NODE_ENV must be development, test, or production");
  }

  if (cookieSameSite !== "lax") {
    throw new Error("ADMIN_COOKIE_SAME_SITE must be lax");
  }

  if (Buffer.byteLength(rateLimitHmacKey, "utf8") < 32) {
    throw new Error("AUTH_RATE_LIMIT_HMAC_KEY must contain at least 32 bytes");
  }

  const email = readEmailConfig(
    environment,
    nodeEnvironment,
    databaseConfig.appEnvironment
  );
  const port = readPort(environment.PORT, "PORT", DEFAULT_PORT);

  return Object.freeze({
    nodeEnvironment,
    appEnvironment: databaseConfig.appEnvironment,
    port,
    bindHost: readBindHost(environment, databaseConfig.appEnvironment),
    clientUrl: readClientUrl(
      environment.CLIENT_URL,
      databaseConfig.appEnvironment
    ),
    publicApiUrl: readPublicApiUrl(
      environment.PUBLIC_API_URL,
      databaseConfig.appEnvironment,
      email.enabled,
      port
    ),
    trustProxyMode: readTrustProxyMode(
      environment,
      databaseConfig.appEnvironment
    ),
    auth: Object.freeze({
      cookieSameSite,
      cookieSecure: nodeEnvironment === "production",
      rateLimitHmacKey,
      sessionTtlMilliseconds: 8 * 60 * 60 * 1000,
      passwordTokenTtlMilliseconds: 60 * 60 * 1000,
      bcryptCost: 12,
    }),
    imageStorage,
    catalog: Object.freeze({
      imageStorageDirectory: catalogImageStorageDirectory,
    }),
    content: Object.freeze({
      imageStorageDirectory: contentImageStorageDirectory,
    }),
    email,
    database: databaseConfig.database,
  });
}
