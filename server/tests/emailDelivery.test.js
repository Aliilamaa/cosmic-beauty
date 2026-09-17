import assert from "node:assert/strict";
import test from "node:test";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { startEmailDeliveryWorker } from "../services/emailDeliveryWorker.js";
import { EmailProviderError } from "../services/emailProviderAdapter.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";

const KEY = Buffer.alloc(32, 5).toString("base64");
const NOW = new Date("2026-08-26T12:00:00.000Z");
const DELIVERY_ID = "00000000-0000-4000-8000-000000000010";
const TEMPLATE_KEY = "admin-account-setup-v1";

function transactionPool(handler) {
  return {
    async connect() {
      return {
        async query(sql, parameters) {
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
            return { rows: [], rowCount: 0 };
          }
          return handler(sql, parameters);
        },
        release() {},
      };
    },
    query: handler,
  };
}

function deliveryRow(payloadCrypto, { attemptCount = 0 } = {}) {
  const encrypted = payloadCrypto.encrypt(
    {
      recipientEmail: "synthetic@example.test",
      templateData: {
        recipientName: "Synthetic Admin",
        actionUrl: "https://example.test/#token=synthetic",
      },
    },
    { deliveryId: DELIVERY_ID, templateKey: TEMPLATE_KEY }
  );
  return {
    id: DELIVERY_ID,
    message_type: "admin_account_setup",
    template_key: TEMPLATE_KEY,
    payload_ciphertext: encrypted.ciphertext,
    payload_iv: encrypted.iv,
    payload_auth_tag: encrypted.authTag,
    payload_version: encrypted.payloadVersion,
    idempotency_key: `email/${DELIVERY_ID}`,
    attempt_count: attemptCount,
  };
}

test("enqueue stores only encrypted payload and deterministic opaque keys", async () => {
  const payloadCrypto = createEmailPayloadCrypto(KEY);
  let insert;
  const service = createEmailDeliveryService({
    pool: transactionPool(async () => ({ rows: [], rowCount: 0 })),
    emailProvider: { send: async () => {} },
    payloadCrypto,
  });
  const queryable = {
    async query(sql, parameters) {
      insert = { sql, parameters };
      return { rows: [{ id: parameters[0], state: "pending" }], rowCount: 1 };
    },
  };
  const result = await service.enqueue(queryable, {
    messageType: "admin_account_setup",
    recipientEmail: "SYNTHETIC@EXAMPLE.TEST",
    templateData: {
      recipientName: "Synthetic Admin",
      actionUrl: "https://example.test/#token=synthetic-secret",
    },
    deduplicationKey: "admin-setup/token-1",
  });
  assert.equal(result.created, true);
  assert.match(insert.sql, /INSERT INTO email_deliveries/);
  assert.equal(insert.parameters[2], "admin-account-setup-v2");
  assert.equal(insert.parameters[3].length, 64);
  assert.ok(Buffer.isBuffer(insert.parameters[4]));
  assert.equal(insert.parameters.includes("synthetic@example.test"), false);
  assert.equal(
    insert.parameters.some((value) =>
      String(value).includes("synthetic-secret")
    ),
    false
  );
});

test("an identical concurrent password enqueue converges after either unique conflict", async () => {
  const payloadCrypto = createEmailPayloadCrypto(KEY);
  const queries = [];
  const existingId = "00000000-0000-4000-8000-000000000011";
  const service = createEmailDeliveryService({
    pool: transactionPool(async () => ({ rows: [], rowCount: 0 })),
    emailProvider: { send: async () => {} },
    payloadCrypto,
  });
  const queryable = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql.includes("INSERT INTO email_deliveries")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("WHERE deduplication_key = $1")) {
        return {
          rows: [{ id: existingId, state: "pending" }],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const result = await service.enqueue(queryable, {
    messageType: "admin_password_reset",
    recipientEmail: "synthetic@example.test",
    templateData: {
      recipientName: "Synthetic Admin",
      actionUrl: "https://example.test/#token=synthetic-secret",
    },
    deduplicationKey: "admin-reset/token-1",
    adminUserId: "00000000-0000-4000-8000-000000000012",
    passwordTokenId: "00000000-0000-4000-8000-000000000013",
  });
  assert.deepEqual(result, {
    deliveryId: existingId,
    state: "pending",
    created: false,
  });
  assert.match(queries[0].sql, /ON CONFLICT DO NOTHING/);
  assert.doesNotMatch(queries[0].sql, /ON CONFLICT \(deduplication_key\)/);
  assert.equal(queries.length, 2);
});

test("delivery processing decrypts in memory, accepts once, and erases payload", async () => {
  const payloadCrypto = createEmailPayloadCrypto(KEY);
  const statements = [];
  let claimed = false;
  let providerRequest;
  const pool = transactionPool(async (sql, parameters) => {
    statements.push({ sql, parameters });
    if (sql.includes("FROM email_deliveries") && sql.includes("SKIP LOCKED")) {
      if (claimed) return { rows: [], rowCount: 0 };
      claimed = true;
      return { rows: [deliveryRow(payloadCrypto)], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const service = createEmailDeliveryService({
    pool,
    emailProvider: {
      async send(input) {
        providerRequest = input;
        return { providerMessageId: "provider-message" };
      },
    },
    payloadCrypto,
    now: () => new Date(NOW),
  });
  assert.deepEqual(await service.processNext(), {
    deliveryId: DELIVERY_ID,
    state: "accepted",
  });
  assert.equal(providerRequest.to, "synthetic@example.test");
  assert.equal(providerRequest.idempotencyKey, `email/${DELIVERY_ID}`);
  assert.doesNotMatch(providerRequest.html, /<!doctype html>/i);
  const accepted = statements.find(({ sql }) =>
    sql.includes("SET state='accepted'")
  );
  assert.ok(accepted);
  assert.match(accepted.sql, /payload_ciphertext=NULL/);
  assert.equal(accepted.parameters[0], DELIVERY_ID);
  assert.equal(accepted.parameters[1], 1);
  assert.equal(accepted.parameters[2], "provider-message");
  assert.equal(typeof accepted.parameters[3], "string");
});

test("transient failures use the approved bounded retry and same delivery identity", async () => {
  const payloadCrypto = createEmailPayloadCrypto(KEY);
  const statements = [];
  const pool = transactionPool(async (sql, parameters) => {
    statements.push({ sql, parameters });
    if (sql.includes("FROM email_deliveries") && sql.includes("SKIP LOCKED")) {
      return { rows: [deliveryRow(payloadCrypto)], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const service = createEmailDeliveryService({
    pool,
    emailProvider: {
      async send() {
        throw new EmailProviderError({
          category: "timeout",
          code: null,
          retryable: true,
        });
      },
    },
    payloadCrypto,
    now: () => new Date(NOW),
  });
  assert.deepEqual(await service.processNext(), {
    deliveryId: DELIVERY_ID,
    state: "retry_wait",
  });
  const retry = statements.find(({ sql }) =>
    sql.includes("SET state='retry_wait'")
  );
  assert.equal(retry.parameters[0], DELIVERY_ID);
  assert.equal(retry.parameters[1], 1);
  assert.equal(retry.parameters[2].getTime(), NOW.getTime() + 60_000);
  assert.equal(retry.parameters[3], "timeout");
  assert.equal(typeof retry.parameters[5], "string");
});

test("the sixth transient failure becomes terminal after the bounded schedule", async () => {
  const payloadCrypto = createEmailPayloadCrypto(KEY);
  const statements = [];
  const pool = transactionPool(async (sql, parameters) => {
    statements.push({ sql, parameters });
    if (sql.includes("FROM email_deliveries") && sql.includes("SKIP LOCKED")) {
      return {
        rows: [deliveryRow(payloadCrypto, { attemptCount: 5 })],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 1 };
  });
  const service = createEmailDeliveryService({
    pool,
    emailProvider: {
      async send() {
        throw new EmailProviderError({
          category: "provider_unavailable",
          code: "internal_server_error",
          retryable: true,
        });
      },
    },
    payloadCrypto,
    now: () => new Date(NOW),
  });

  assert.equal((await service.processNext()).state, "failed");
  assert.equal(
    statements.some(({ sql }) => sql.includes("SET state='retry_wait'")),
    false
  );
  const failed = statements.find(({ sql }) =>
    sql.includes("SET state='failed'")
  );
  assert.equal(failed.parameters[1], 6);
  assert.equal(failed.parameters[2], "provider_unavailable");
  assert.match(failed.sql, /payload_ciphertext=NULL/);
});

test("permanent failures erase encrypted payload and do not retry", async () => {
  const payloadCrypto = createEmailPayloadCrypto(KEY);
  const statements = [];
  const pool = transactionPool(async (sql, parameters) => {
    statements.push({ sql, parameters });
    if (sql.includes("FROM email_deliveries") && sql.includes("SKIP LOCKED")) {
      return { rows: [deliveryRow(payloadCrypto)], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const service = createEmailDeliveryService({
    pool,
    emailProvider: {
      async send() {
        throw new EmailProviderError({
          category: "provider_rejected",
          code: "invalid_from_address",
          retryable: false,
        });
      },
    },
    payloadCrypto,
    now: () => new Date(NOW),
  });
  assert.equal((await service.processNext()).state, "failed");
  const failed = statements.find(({ sql }) =>
    sql.includes("SET state='failed'")
  );
  assert.match(failed.sql, /payload_ciphertext=NULL/);
  assert.deepEqual(failed.parameters.slice(0, 4), [
    DELIVERY_ID,
    1,
    "provider_rejected",
    "invalid_from_address",
  ]);
  assert.equal(typeof failed.parameters[4], "string");
});

test("signed webhook evidence is idempotent and mapped by provider message ID", async () => {
  const statements = [];
  let insertCount = 0;
  const pool = transactionPool(async (sql, parameters) => {
    statements.push({ sql, parameters });
    if (sql.includes("WHERE provider_message_id=$1")) {
      return { rows: [{ id: DELIVERY_ID }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO email_webhook_events")) {
      assert.match(sql, /ON CONFLICT\s+DO NOTHING/u);
      assert.doesNotMatch(sql, /ON CONFLICT\s*\(/u);
      assert.doesNotMatch(sql, /\bRETURNING\b/);
      insertCount += 1;
      return { rows: [], rowCount: insertCount === 1 ? 1 : 0 };
    }
    return { rows: [], rowCount: 1 };
  });
  const service = createEmailDeliveryService({
    pool,
    emailProvider: { send: async () => {} },
    payloadCrypto: createEmailPayloadCrypto(KEY),
  });
  const webhook = {
    eventId: "event-id",
    event: {
      type: "email.delivered",
      created_at: "2026-08-26T12:00:00.000Z",
      data: { email_id: "provider-message" },
    },
  };
  assert.deepEqual(await service.recordWebhook(webhook), {
    accepted: true,
    duplicate: false,
  });
  assert.deepEqual(await service.recordWebhook(webhook), {
    accepted: true,
    duplicate: true,
  });
  const lookups = statements.filter(({ sql }) =>
    sql.includes("WHERE provider_message_id=$1")
  );
  assert.deepEqual(
    lookups.map(({ parameters }) => parameters),
    [["provider-message"], ["provider-message"]]
  );
  assert.equal(insertCount, 2);
  const updates = statements.filter(({ sql }) =>
    sql.includes("provider_state_rank")
  );
  assert.equal(updates.length, 1);
  const [update] = updates;
  assert.deepEqual(update.parameters.slice(0, 3), [
    DELIVERY_ID,
    "delivered",
    5,
  ]);
  assert.equal(update.parameters[3].toISOString(), "2026-08-26T12:00:00.000Z");
});

test("delivery worker does not overlap polling cycles", async () => {
  let calls = 0;
  let resolveRun;
  const blocked = new Promise((resolve) => {
    resolveRun = resolve;
  });
  const stop = startEmailDeliveryWorker({
    emailDeliveryService: {
      async runBatch() {
        calls += 1;
        await blocked;
      },
    },
    pollMilliseconds: 2,
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(calls, 1);
  resolveRun();
  stop();
});
