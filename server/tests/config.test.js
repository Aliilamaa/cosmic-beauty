import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../config/env.js";

const VALID_ENVIRONMENT = {
  DB_HOST: "localhost",
  DB_PORT: "5432",
  DB_NAME: "cosmic_beauty",
  DB_USER: "cosmic_beauty_app",
  DB_PASSWORD: "test-password",
};

test("loadConfig normalizes valid configuration and applies defaults", () => {
  const config = loadConfig(VALID_ENVIRONMENT);

  assert.deepEqual(config, {
    port: 5000,
    clientUrl: "http://localhost:5173",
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

test("loadConfig rejects a missing required database value", () => {
  const environment = { ...VALID_ENVIRONMENT };
  delete environment.DB_PASSWORD;

  assert.throws(
    () => loadConfig(environment),
    /Missing required environment variable: DB_PASSWORD/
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
