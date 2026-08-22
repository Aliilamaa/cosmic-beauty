const DEFAULT_PORT = 5000;
const DEFAULT_CLIENT_URL = "http://localhost:5173";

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
  return Object.freeze({
    port: readPort(environment.PORT, "PORT", DEFAULT_PORT),
    clientUrl: readClientUrl(environment.CLIENT_URL),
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
