const DEFAULT_PORT = 5000;
const DEFAULT_CLIENT_URL = "http://localhost:5173";
const VALID_NODE_ENVIRONMENTS = new Set(["development", "test", "production"]);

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

function readClientUrl(value) {
  const candidate = value?.trim() || DEFAULT_CLIENT_URL;
  let url;

  try {
    url = new URL(candidate);
  } catch {
    throw new Error("CLIENT_URL must be a valid HTTP or HTTPS URL");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("CLIENT_URL must be a valid HTTP or HTTPS URL");
  }

  return url.origin;
}

export function loadConfig(environment = process.env) {
  const nodeEnvironment = readRequiredValue(environment, "NODE_ENV");
  const cookieSameSite = readRequiredValue(
    environment,
    "ADMIN_COOKIE_SAME_SITE"
  ).toLowerCase();
  const rateLimitHmacKey = readRequiredValue(
    environment,
    "AUTH_RATE_LIMIT_HMAC_KEY",
    { preserveWhitespace: true }
  );
  const catalogImageStorageDirectory = readRequiredValue(
    environment,
    "CATALOG_IMAGE_STORAGE_DIR"
  );

  if (!VALID_NODE_ENVIRONMENTS.has(nodeEnvironment)) {
    throw new Error("NODE_ENV must be development, test, or production");
  }

  if (cookieSameSite !== "lax") {
    throw new Error("ADMIN_COOKIE_SAME_SITE must be lax");
  }

  if (Buffer.byteLength(rateLimitHmacKey, "utf8") < 32) {
    throw new Error("AUTH_RATE_LIMIT_HMAC_KEY must contain at least 32 bytes");
  }

  return Object.freeze({
    nodeEnvironment,
    port: readPort(environment.PORT, "PORT", DEFAULT_PORT),
    clientUrl: readClientUrl(environment.CLIENT_URL),
    auth: Object.freeze({
      cookieSameSite,
      cookieSecure: nodeEnvironment === "production",
      rateLimitHmacKey,
      sessionTtlMilliseconds: 8 * 60 * 60 * 1000,
      passwordTokenTtlMilliseconds: 60 * 60 * 1000,
      bcryptCost: 12,
    }),
    catalog: Object.freeze({
      imageStorageDirectory: catalogImageStorageDirectory,
    }),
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
