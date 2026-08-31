import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../config/env.js";

const BASE = {
  NODE_ENV: "test",
  ADMIN_COOKIE_SAME_SITE: "lax",
  AUTH_RATE_LIMIT_HMAC_KEY: "x".repeat(32),
  DB_HOST: "localhost",
  DB_PORT: "5432",
  DB_NAME: "cosmic_beauty_test",
  DB_USER: "cosmic_beauty_app",
  DB_PASSWORD: "synthetic-test-value",
  CATALOG_IMAGE_STORAGE_DIR: "C:\\test-data\\catalog-images",
  CONTENT_IMAGE_STORAGE_DIR: "C:\\test-data\\content-images",
};

test("email configuration requires an explicit provider", () => {
  assert.throws(() => loadConfig(BASE), /EMAIL_PROVIDER/);
  assert.deepEqual(loadConfig({ ...BASE, EMAIL_PROVIDER: "disabled" }).email, {
    provider: "disabled",
    enabled: false,
  });
});

test("Resend configuration validates every server-only value", () => {
  const environment = {
    ...BASE,
    EMAIL_PROVIDER: "resend",
    RESEND_API_KEY: "synthetic-api-key",
    EMAIL_FROM_NAME: "Cosmic Beauty",
    EMAIL_FROM_ADDRESS: "notifications@example.test",
    EMAIL_REPLY_TO_ADDRESS: "support@example.test",
    EMAIL_PAYLOAD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    RESEND_WEBHOOK_SIGNING_SECRET: "synthetic-webhook-secret",
  };
  const email = loadConfig(environment).email;
  assert.equal(email.provider, "resend");
  assert.equal(email.enabled, true);
  assert.equal(email.providerTimeoutMilliseconds, 10_000);
  assert.equal(email.workerPollMilliseconds, 30_000);
  assert.equal(email.terminalRetentionDays, 90);

  for (const key of [
    "RESEND_API_KEY",
    "EMAIL_FROM_NAME",
    "EMAIL_FROM_ADDRESS",
    "EMAIL_REPLY_TO_ADDRESS",
    "EMAIL_PAYLOAD_ENCRYPTION_KEY",
    "RESEND_WEBHOOK_SIGNING_SECRET",
  ]) {
    const missing = { ...environment };
    delete missing[key];
    assert.throws(() => loadConfig(missing), new RegExp(key));
  }
});

test("email configuration rejects header injection and invalid encryption keys", () => {
  const environment = {
    ...BASE,
    EMAIL_PROVIDER: "resend",
    RESEND_API_KEY: "synthetic-api-key",
    EMAIL_FROM_NAME: "Cosmic Beauty",
    EMAIL_FROM_ADDRESS: "notifications@example.test",
    EMAIL_REPLY_TO_ADDRESS: "support@example.test",
    EMAIL_PAYLOAD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    RESEND_WEBHOOK_SIGNING_SECRET: "synthetic-webhook-secret",
  };
  assert.throws(
    () => loadConfig({ ...environment, EMAIL_FROM_NAME: "Cosmic\r\nBcc" }),
    /control characters/
  );
  assert.throws(
    () =>
      loadConfig({
        ...environment,
        EMAIL_REPLY_TO_ADDRESS: "support@example.test\nBcc@example.test",
      }),
    /one valid email address/
  );
  assert.throws(
    () =>
      loadConfig({
        ...environment,
        EMAIL_PAYLOAD_ENCRYPTION_KEY: Buffer.alloc(31).toString("base64"),
      }),
    /exactly 32/
  );
});
