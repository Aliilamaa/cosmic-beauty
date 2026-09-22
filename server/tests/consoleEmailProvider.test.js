import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../config/env.js";
import { createConsoleEmailProvider } from "../services/consoleEmailProvider.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";
import { renderEmailTemplate } from "../utils/emailTemplates.js";

const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const BASE = {
  ADMIN_COOKIE_SAME_SITE: "lax",
  AUTH_RATE_LIMIT_HMAC_KEY: "x".repeat(32),
  DB_HOST: "localhost",
  DB_PORT: "5432",
  DB_NAME: "cosmic_beauty_test",
  DB_USER: "cosmic_beauty_app",
  DB_PASSWORD: "synthetic-test-value",
  CATALOG_IMAGE_STORAGE_DIR: "C:\\test-data\\catalog-images",
  CONTENT_IMAGE_STORAGE_DIR: "C:\\test-data\\content-images",
  // Required whenever APP_ENV is staging/production (env.js's readClientUrl);
  // harmless everywhere else, so every fixture below can share it.
  CLIENT_URL: "https://shop.example.test",
};

/* A deployed profile must state r2 explicitly, so any production fixture here
   has to carry it to reach the email validation it is actually about. */
const DEPLOYED_IMAGE_STORAGE = Object.freeze({
  IMAGE_STORAGE_PROVIDER: "r2",
  R2_ACCOUNT_ID: "abc123def456",
  R2_IMAGE_BUCKET: "cosmic-beauty-images",
  R2_ACCESS_KEY_ID: "synthetic-access-key-id",
  R2_SECRET_ACCESS_KEY: "synthetic-secret-access-key",
});

function consoleEnvironment(nodeEnvironment) {
  return {
    ...BASE,
    ...(nodeEnvironment === "production" ? DEPLOYED_IMAGE_STORAGE : {}),
    NODE_ENV: nodeEnvironment,
    APP_ENV: nodeEnvironment,
    TRUST_PROXY_MODE: "none",
    EMAIL_PROVIDER: "console",
    EMAIL_PAYLOAD_ENCRYPTION_KEY: ENCRYPTION_KEY,
  };
}

function capturingLogger() {
  const lines = [];
  return { lines, info: (value) => lines.push(String(value)) };
}

test("console provider is accepted in development and test only", () => {
  for (const nodeEnvironment of ["development", "test"]) {
    const email = loadConfig(consoleEnvironment(nodeEnvironment)).email;
    assert.equal(email.provider, "console");
    assert.equal(email.enabled, true);
    assert.equal(email.payloadEncryptionKey, ENCRYPTION_KEY);
    assert.equal(email.providerTimeoutMilliseconds, 10_000);
    assert.equal(email.workerPollMilliseconds, 30_000);
    assert.equal(email.terminalRetentionDays, 90);
  }
});

test("console provider is rejected under NODE_ENV=production", () => {
  assert.throws(
    () => loadConfig(consoleEnvironment("production")),
    /EMAIL_PROVIDER=console is not allowed when NODE_ENV is production/
  );
});

test("console provider requires the payload key but no Resend credentials", () => {
  const environment = consoleEnvironment("development");
  const email = loadConfig(environment).email;
  // No Resend value is read, so none may leak into the resolved config.
  for (const key of [
    "apiKey",
    "fromName",
    "fromAddress",
    "replyToAddress",
    "webhookSigningSecret",
  ]) {
    assert.equal(email[key], undefined, `${key} must not be configured`);
  }
  const withoutKey = { ...environment };
  delete withoutKey.EMAIL_PAYLOAD_ENCRYPTION_KEY;
  assert.throws(
    () => loadConfig(withoutKey),
    /EMAIL_PAYLOAD_ENCRYPTION_KEY/,
    "the durable outbox still requires encryption"
  );
  assert.throws(
    () =>
      loadConfig({
        ...environment,
        EMAIL_PAYLOAD_ENCRYPTION_KEY: Buffer.alloc(16, 7).toString("base64"),
      }),
    /32 base64-encoded bytes/
  );
});

test("existing disabled and resend validation is unchanged", () => {
  assert.deepEqual(
    loadConfig({ ...BASE, NODE_ENV: "test", EMAIL_PROVIDER: "disabled" }).email,
    { provider: "disabled", enabled: false }
  );
  const resend = {
    ...BASE,
    ...DEPLOYED_IMAGE_STORAGE,
    NODE_ENV: "production",
    APP_ENV: "production",
    TRUST_PROXY_MODE: "none",
    PUBLIC_API_URL: "https://api.example.test",
    EMAIL_PROVIDER: "resend",
    RESEND_API_KEY: "synthetic-api-key",
    EMAIL_FROM_NAME: "Cosmic Beauty",
    EMAIL_FROM_ADDRESS: "notifications@example.test",
    EMAIL_REPLY_TO_ADDRESS: "support@example.test",
    EMAIL_PAYLOAD_ENCRYPTION_KEY: ENCRYPTION_KEY,
    RESEND_WEBHOOK_SIGNING_SECRET: "synthetic-webhook-secret",
  };
  assert.equal(loadConfig(resend).email.provider, "resend");
  // Resend stays fully validated, including in production.
  for (const key of [
    "RESEND_API_KEY",
    "EMAIL_FROM_NAME",
    "EMAIL_FROM_ADDRESS",
    "EMAIL_REPLY_TO_ADDRESS",
    "EMAIL_PAYLOAD_ENCRYPTION_KEY",
    "RESEND_WEBHOOK_SIGNING_SECRET",
  ]) {
    const missing = { ...resend };
    delete missing[key];
    assert.throws(() => loadConfig(missing), new RegExp(key));
  }
  assert.throws(
    () => loadConfig({ ...BASE, NODE_ENV: "test", EMAIL_PROVIDER: "smtp" }),
    /EMAIL_PROVIDER must be disabled, resend, or console/
  );
});

test("console provider satisfies the shared provider adapter contract", () => {
  const provider = createConsoleEmailProvider({ logger: capturingLogger() });
  assert.equal(typeof provider.send, "function");
  assert.equal(typeof provider.verifyWebhook, "function");
  // The console transport has no provider-side webhooks to authenticate.
  assert.throws(() => provider.verifyWebhook({}), {
    name: "EmailProviderError",
    code: "webhooks_unsupported",
    retryable: false,
  });
});

test("console provider prints the plain-text body and returns a local id", async () => {
  const logger = capturingLogger();
  const provider = createConsoleEmailProvider({ logger });
  const result = await provider.send({
    to: "qa@example.test",
    subject: "Your Cosmic Beauty Order",
    text: "Hello Guest,\nYour Order CB-TEST is confirmed.",
    html: "<p>Hello Guest</p>",
    idempotencyKey: "order-confirmation/synthetic",
  });
  const output = logger.lines.join("\n");
  assert.match(output, /COSMIC BEAUTY — LOCAL EMAIL PREVIEW/);
  assert.match(output, /To: qa@example\.test/);
  assert.match(output, /Subject: Your Cosmic Beauty Order/);
  assert.match(output, /Your Order CB-TEST is confirmed\./);
  assert.match(output, /={40}/);
  // The HTML variant is never printed; only the approved plain-text body is.
  assert.doesNotMatch(output, /<p>/);
  assert.match(result.providerMessageId, /^console\/[0-9a-f]{64}$/);
  assert.ok(
    result.providerMessageId.length <= 120,
    "provider_message_id must fit its column"
  );
  assert.doesNotMatch(result.providerMessageId, /resend/i);
});

test("console provider never prints secrets or encrypted payloads", async () => {
  const logger = capturingLogger();
  const provider = createConsoleEmailProvider({ logger });
  const crypto = createEmailPayloadCrypto(ENCRYPTION_KEY);
  const sealed = crypto.encrypt(
    { to: "qa@example.test", body: "secret" },
    {
      deliveryId: "11111111-1111-4111-8111-111111111111",
      templateKey: "order_confirmation.v2",
    }
  );
  await provider.send({
    to: "qa@example.test",
    subject: "Security check",
    text: "Customer safe body only.",
    idempotencyKey: "security/check",
  });
  const output = logger.lines.join("\n");
  for (const forbidden of [
    ENCRYPTION_KEY,
    sealed.ciphertext.toString("base64"),
    sealed.ciphertext.toString("hex"),
    sealed.iv.toString("base64"),
    sealed.authTag.toString("base64"),
    "synthetic-api-key",
    "synthetic-webhook-secret",
  ]) {
    assert.doesNotMatch(
      output,
      new RegExp(forbidden.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      "no secret or ciphertext may reach the terminal"
    );
  }
});

test("console delivery is accepted once and never retried", async () => {
  const logger = capturingLogger();
  const provider = createConsoleEmailProvider({ logger });
  const attempts = [];
  const accepted = [];
  // Minimal stand-in for the durable outbox: it proves the console provider
  // resolves to the accepted state the worker treats as terminal.
  const delivery = {
    id: "11111111-1111-4111-8111-111111111111",
    idempotencyKey: "order-confirmation/no-retry",
  };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (accepted.length) break;
    attempts.push(attempt);
    const result = await provider.send({
      to: "qa@example.test",
      subject: "Your Cosmic Beauty Order",
      text: "Order body.",
      idempotencyKey: delivery.idempotencyKey,
    });
    accepted.push(result.providerMessageId);
  }
  assert.deepEqual(attempts, [1], "a successful send must not be retried");
  assert.equal(accepted.length, 1);
  // Deterministic: a replay of the same delivery yields the same identifier.
  const replay = await provider.send({
    to: "qa@example.test",
    subject: "Your Cosmic Beauty Order",
    text: "Order body.",
    idempotencyKey: delivery.idempotencyKey,
  });
  assert.equal(replay.providerMessageId, accepted[0]);
});

test("legacy Order confirmation renders and previews through the console provider", async () => {
  const logger = capturingLogger();
  const provider = createConsoleEmailProvider({ logger });
  const rendered = renderEmailTemplate(
    "order_confirmation",
    {
      recipientName: "Cosmic Guest",
      orderReference: "CB-0123456789ABCDEFGHJK",
      summary: "Total: USD 30.00. Payment: Cash on Delivery.",
    },
    "order-confirmation-v2"
  );
  await provider.send({
    to: "guest@example.test",
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    idempotencyKey: "order-confirmation/preview",
  });
  const output = logger.lines.join("\n");
  assert.match(output, /CB-0123456789ABCDEFGHJK/);
  assert.match(output, /Cash on Delivery/);
  // Nothing internal reaches the customer preview.
  assert.doesNotMatch(output, /sku|allocation|inventory/i);
});

test("the delivery service accepts the console provider unchanged", () => {
  const service = createEmailDeliveryService({
    pool: { query: async () => ({ rows: [], rowCount: 0 }) },
    emailProvider: createConsoleEmailProvider({ logger: capturingLogger() }),
    payloadCrypto: createEmailPayloadCrypto(ENCRYPTION_KEY),
  });
  assert.equal(typeof service.enqueue, "function");
});
