import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bcrypt from "bcryptjs";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createAdminAuthController } from "../controllers/adminAuthController.js";
import { createAdminUserController } from "../controllers/adminUserController.js";
import { createAdminUserService } from "../services/adminUserService.js";
import { createAuthService } from "../services/authService.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { EmailProviderError } from "../services/emailProviderAdapter.js";
import {
  createLoginRateLimitService,
  createPasswordRecoveryRateLimitService,
} from "../services/loginRateLimitService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";
import { createId } from "../utils/authTokens.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
const REQUIRED_ROLE = "cosmic_beauty_app";
const CLIENT_URL = "http://localhost:5173";
const SYNTHETIC_PASSWORD = "synthetic email assurance passphrase";
const RATE_LIMIT_KEY = "synthetic-rate-limit-key-at-least-32-bytes";
const PAYLOAD_KEY = Buffer.alloc(32, 17).toString("base64");
const migrationsDirectory = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);

if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
) {
  throw new Error("Disposable email database safety identity is invalid");
}

const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const pool = new pg.Pool(databaseUrl);
const payloadCrypto = createEmailPayloadCrypto(PAYLOAD_KEY);
const authConfig = Object.freeze({
  bcryptCost: 4,
  cookieSameSite: "lax",
  cookieSecure: false,
  passwordTokenTtlMilliseconds: 60 * 60 * 1000,
  rateLimitHmacKey: RATE_LIMIT_KEY,
  sessionTtlMilliseconds: 8 * 60 * 60 * 1000,
});

async function migrationNames() {
  return (await readdir(migrationsDirectory, { withFileTypes: true }))
    .filter(
      (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
    )
    .map((entry) => entry.name.replace(/[.]js$/i, ""))
    .sort();
}

async function migrate(direction, count) {
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction,
    count,
    checkOrder: true,
    verbose: false,
  });
}

async function verifyTarget(queryable = pool) {
  const identity = await queryable.query(
    "SELECT current_database() database_name, current_user role_name"
  );
  assert.equal(identity.rows[0].database_name, REQUIRED_DATABASE);
  assert.equal(identity.rows[0].role_name, REQUIRED_ROLE);
  assert.equal(process.env.CONFIRM_DISPOSABLE_DATABASE, REQUIRED_DATABASE);
  assert.equal(process.env.NODE_ENV, "test");
}

async function verifyMigrations(expectedNames) {
  const result = await pool.query(
    "SELECT name FROM pgmigrations ORDER BY run_on, id"
  );
  assert.deepEqual(
    result.rows.map(({ name }) => name),
    expectedNames
  );
}

async function expectDatabaseRejection(operation, pattern) {
  const client = await pool.connect();
  let failure;
  try {
    await client.query("BEGIN");
    await operation(client);
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    await client.query("COMMIT");
  } catch (error) {
    failure = error;
    await client.query("ROLLBACK").catch(() => {});
  } finally {
    client.release();
  }
  assert.ok(failure, "Expected PostgreSQL to reject the operation");
  assert.match(`${failure.constraint ?? ""} ${failure.message ?? ""}`, pattern);
}

async function insertUser({
  username,
  email,
  role = "staff",
  password = SYNTHETIC_PASSWORD,
}) {
  const id = createId();
  const passwordHash = password ? await bcrypt.hash(password, 4) : null;
  await pool.query(
    `INSERT INTO admin_users
      (id,name,username,email,role,password_hash,password_set_at)
     VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6::text IS NULL THEN NULL ELSE now() END)`,
    [id, `Synthetic ${username}`, username, email, role, passwordHash]
  );
  return id;
}

function createServices(emailProvider) {
  const emailDeliveryService = createEmailDeliveryService({
    pool,
    emailProvider,
    payloadCrypto,
  });
  const rateLimitService = createLoginRateLimitService({
    pool,
    hmacKey: RATE_LIMIT_KEY,
  });
  const passwordRecoveryRateLimitService =
    createPasswordRecoveryRateLimitService({
      pool,
      hmacKey: RATE_LIMIT_KEY,
    });
  const authService = createAuthService({ pool, authConfig, rateLimitService });
  const adminUserService = createAdminUserService({
    pool,
    clientUrl: CLIENT_URL,
    authConfig,
    emailDeliveryService,
    passwordRecoveryRateLimitService,
  });
  return { adminUserService, authService, emailDeliveryService };
}

async function invokeForgotPassword(adminUserService, email, sourceAddress) {
  const controller = createAdminAuthController({
    adminUserService,
    authService: {},
    authConfig,
  });
  let status;
  let body;
  await controller.forgotPassword(
    { body: { email }, socket: { remoteAddress: sourceAddress } },
    {
      status(value) {
        status = value;
        return this;
      },
      json(value) {
        body = value;
      },
    }
  );
  return { status, body };
}

async function decryptDelivery(deliveryId) {
  const result = await pool.query(
    `SELECT id,template_key,payload_ciphertext,payload_iv,payload_auth_tag,
            payload_version
       FROM email_deliveries WHERE id=$1`,
    [deliveryId]
  );
  assert.equal(result.rowCount, 1);
  const row = result.rows[0];
  return payloadCrypto.decrypt(
    {
      ciphertext: row.payload_ciphertext,
      iv: row.payload_iv,
      authTag: row.payload_auth_tag,
      payloadVersion: row.payload_version,
    },
    { deliveryId: row.id, templateKey: row.template_key }
  );
}

async function latestPasswordDelivery(userId) {
  const result = await pool.query(
    `SELECT * FROM email_deliveries
      WHERE admin_user_id=$1
        AND message_type IN ('admin_account_setup','admin_password_reset')
      ORDER BY created_at DESC,id DESC LIMIT 1`,
    [userId]
  );
  assert.equal(result.rowCount, 1);
  return result.rows[0];
}

async function finalCleanState(expectedNames) {
  await verifyTarget();
  await migrate("down", expectedNames.length);
  await migrate("up");
  await verifyMigrations(expectedNames);
  const categories = await pool.query(
    `SELECT name FROM catalog_categories
      WHERE parent_id IS NULL ORDER BY display_order,id`
  );
  assert.deepEqual(
    categories.rows.map(({ name }) => name),
    ["Makeup", "Skincare", "Haircare", "Supplements", "Body Care"]
  );
  const counts = await pool.query(`
    SELECT
      (SELECT count(*) FROM admin_users)::integer users,
      (SELECT count(*) FROM admin_sessions)::integer sessions,
      (SELECT count(*) FROM admin_session_csrf_tokens)::integer csrf_tokens,
      (SELECT count(*) FROM admin_password_tokens)::integer password_tokens,
      (SELECT count(*) FROM auth_rate_limits)::integer rate_limits,
      (SELECT count(*) FROM audit_events)::integer audits,
      (SELECT count(*) FROM email_deliveries)::integer deliveries,
      (SELECT count(*) FROM email_delivery_attempts)::integer attempts,
      (SELECT count(*) FROM email_webhook_events)::integer webhook_events,
      (SELECT count(*) FROM store_details)::integer store_details,
      (SELECT count(*) FROM catalog_products)::integer products,
      (SELECT count(*) FROM inventory_levels)::integer inventory_levels
  `);
  assert.deepEqual(counts.rows[0], {
    users: 0,
    sessions: 0,
    csrf_tokens: 0,
    password_tokens: 0,
    rate_limits: 0,
    audits: 0,
    deliveries: 0,
    attempts: 0,
    webhook_events: 0,
    store_details: 0,
    products: 0,
    inventory_levels: 0,
  });
}

test("Email Gates 1-4 pass the disposable PostgreSQL assurance lifecycle", async (t) => {
  const expectedNames = await migrationNames();
  assert.equal(expectedNames.length, 12);
  let providerSequence = 0;
  let sendImplementation = async () => ({
    providerMessageId: `synthetic-provider-${++providerSequence}`,
  });
  const sentRequests = [];
  const emailProvider = {
    async send(request) {
      sentRequests.push(request);
      return sendImplementation(request);
    },
  };

  try {
    await verifyTarget();
    await migrate("down", expectedNames.length);
    await migrate("up");
    await verifyMigrations(expectedNames);

    await t.test(
      "migration 007 owns a reversible compatible schema",
      async () => {
        const objects = await pool.query(`
        SELECT
          to_regclass('public.email_deliveries') deliveries,
          to_regclass('public.email_delivery_attempts') attempts,
          to_regclass('public.email_webhook_events') webhook_events,
          to_regprocedure('public.validate_email_delivery_password_token()') validator
      `);
        assert.equal(objects.rows[0].deliveries, "email_deliveries");
        assert.equal(objects.rows[0].attempts, "email_delivery_attempts");
        assert.equal(objects.rows[0].webhook_events, "email_webhook_events");
        assert.equal(
          objects.rows[0].validator,
          "validate_email_delivery_password_token()"
        );
        await verifyTarget();
        await migrate("down", 6);
        const removed = await pool.query(
          `SELECT to_regclass('public.email_deliveries') deliveries,
                to_regclass('public.admin_users') users`
        );
        assert.equal(removed.rows[0].deliveries, null);
        assert.equal(removed.rows[0].users, "admin_users");
        await migrate("up", 6);
        await verifyMigrations(expectedNames);
      }
    );

    const constraintNames = await pool.query(`
      SELECT conname FROM pg_constraint
       WHERE conrelid IN (
         'email_deliveries'::regclass,
         'email_delivery_attempts'::regclass,
         'email_webhook_events'::regclass
       )
    `);
    const constraints = new Set(
      constraintNames.rows.map(({ conname }) => conname)
    );
    for (const name of [
      "email_deliveries_message_type_check",
      "email_deliveries_state_check",
      "email_deliveries_attempt_check",
      "email_deliveries_reference_check",
      "email_deliveries_payload_check",
      "email_deliveries_lease_check",
      "email_deliveries_timestamps_check",
      "email_deliveries_provider_rank_check",
      "email_deliveries_password_token_id_key",
      "email_deliveries_deduplication_key_key",
      "email_deliveries_idempotency_key_key",
      "email_deliveries_provider_message_id_key",
      "email_delivery_attempts_number_key",
      "email_delivery_attempts_error_check",
      "email_delivery_attempts_outcome_check",
      "email_delivery_attempts_timestamps_check",
      "email_webhook_events_type_check",
      "email_webhook_events_pkey",
    ]) {
      assert.equal(constraints.has(name), true, `Missing ${name}`);
    }

    const actorId = await insertUser({
      username: "synthetic.actor",
      email: "actor@example.test",
      role: "admin",
    });
    const services = createServices(emailProvider);

    await t.test(
      "account creation is atomic and persists encrypted setup email",
      async () => {
        const result = await services.adminUserService.createUser({
          name: "Synthetic New Staff",
          username: "synthetic.newstaff",
          email: "newstaff@example.test",
          role: "staff",
          actorUserId: actorId,
        });
        const aggregate = await pool.query(
          `SELECT
          (SELECT count(*) FROM admin_users WHERE id=$1)::integer users,
          (SELECT count(*) FROM admin_password_tokens WHERE user_id=$1)::integer tokens,
          (SELECT count(*) FROM email_deliveries WHERE admin_user_id=$1)::integer deliveries,
          (SELECT count(*) FROM audit_events WHERE target_id=$1::text)::integer audits`,
          [result.user.id]
        );
        assert.deepEqual(aggregate.rows[0], {
          users: 1,
          tokens: 1,
          deliveries: 1,
          audits: 1,
        });
        const delivery = await latestPasswordDelivery(result.user.id);
        assert.equal(delivery.template_key, "admin-account-setup-v2");
        assert.equal(delivery.state, "pending");
        assert.equal(delivery.recipient_fingerprint.length, 64);
        assert.ok(Buffer.isBuffer(delivery.payload_ciphertext));
        assert.equal(delivery.payload_iv.length, 12);
        assert.equal(delivery.payload_auth_tag.length, 16);

        const failingService = createAdminUserService({
          pool,
          clientUrl: CLIENT_URL,
          authConfig,
          passwordRecoveryRateLimitService:
            createPasswordRecoveryRateLimitService({
              pool,
              hmacKey: RATE_LIMIT_KEY,
            }),
          emailDeliveryService: {
            async enqueue() {
              throw new Error("Synthetic enqueue failure");
            },
          },
        });
        await assert.rejects(
          failingService.createUser({
            name: "Rollback Staff",
            username: "synthetic.rollback",
            email: "rollback@example.test",
            role: "staff",
            actorUserId: actorId,
          }),
          /Synthetic enqueue failure/
        );
        const rolledBack = await pool.query(
          `SELECT
          (SELECT count(*) FROM admin_users WHERE email='rollback@example.test')::integer users,
          (SELECT count(*) FROM admin_password_tokens token
             JOIN admin_users admin_user ON admin_user.id=token.user_id
            WHERE admin_user.email='rollback@example.test')::integer tokens,
          (SELECT count(*) FROM audit_events
            WHERE metadata::text LIKE '%rollback@example.test%')::integer audits`
        );
        assert.deepEqual(rolledBack.rows[0], {
          users: 0,
          tokens: 0,
          audits: 0,
        });
      }
    );

    const createdUser = await pool.query(
      "SELECT id FROM admin_users WHERE username='synthetic.newstaff'"
    );
    const setupUserId = createdUser.rows[0].id;
    const setupDelivery = await latestPasswordDelivery(setupUserId);

    await t.test(
      "database constraints reject unrelated delivery corruption",
      async () => {
        await expectDatabaseRejection(
          (client) =>
            client.query(
              "UPDATE email_deliveries SET attempt_count=7 WHERE id=$1",
              [setupDelivery.id]
            ),
          /email_deliveries_attempt_check/
        );
        await expectDatabaseRejection(
          (client) =>
            client.query(
              `UPDATE email_deliveries
                SET source_reference_type='order',source_reference_id=NULL
              WHERE id=$1`,
              [setupDelivery.id]
            ),
          /email_deliveries_reference_check/
        );
        await expectDatabaseRejection(
          (client) =>
            client.query(
              `UPDATE email_deliveries SET state='processing',
                    lease_expires_at=NULL,lease_token=NULL WHERE id=$1`,
              [setupDelivery.id]
            ),
          /email_deliveries_lease_check/
        );
        await expectDatabaseRejection(
          (client) =>
            client.query(
              "UPDATE email_deliveries SET payload_ciphertext=NULL WHERE id=$1",
              [setupDelivery.id]
            ),
          /email_deliveries_payload_check/
        );
        await expectDatabaseRejection(
          (client) =>
            client.query(
              "UPDATE email_deliveries SET admin_user_id=$2 WHERE id=$1",
              [setupDelivery.id, actorId]
            ),
          /token does not match/i
        );
      }
    );

    await t.test(
      "password flows preserve sessions and generic recovery limits",
      async () => {
        await services.emailDeliveryService.runBatch();
        const targetId = await insertUser({
          username: "synthetic.target",
          email: "target@example.test",
        });
        const firstLogin = await services.authService.login({
          username: "synthetic.target",
          password: SYNTHETIC_PASSWORD,
          sourceAddress: "127.0.0.10",
        });
        const failingResetService = createAdminUserService({
          pool,
          clientUrl: CLIENT_URL,
          authConfig,
          emailDeliveryService: {
            async enqueue() {
              throw new Error("Synthetic reset enqueue failure");
            },
          },
          passwordRecoveryRateLimitService:
            createPasswordRecoveryRateLimitService({
              pool,
              hmacKey: RATE_LIMIT_KEY,
            }),
        });
        const beforeFailedReset = await pool.query(
          `SELECT
          (SELECT count(*) FROM admin_password_tokens WHERE user_id=$1)::integer tokens,
          (SELECT count(*) FROM audit_events WHERE target_id=$1::text)::integer audits`,
          [targetId]
        );
        await assert.rejects(
          failingResetService.sendPasswordEmail({
            userId: targetId,
            purpose: "reset",
            actorUserId: actorId,
          }),
          /Synthetic reset enqueue failure/
        );
        const afterFailedReset = await pool.query(
          `SELECT session.revoked_at,
          (SELECT count(*) FROM admin_password_tokens WHERE user_id=$2)::integer tokens,
          (SELECT count(*) FROM audit_events WHERE target_id=$2::text)::integer audits
         FROM admin_sessions session WHERE session.id=$1`,
          [firstLogin.sessionId, targetId]
        );
        assert.equal(afterFailedReset.rows[0].revoked_at, null);
        assert.equal(
          afterFailedReset.rows[0].tokens,
          beforeFailedReset.rows[0].tokens
        );
        assert.equal(
          afterFailedReset.rows[0].audits,
          beforeFailedReset.rows[0].audits
        );
        await services.adminUserService.sendPasswordEmail({
          userId: targetId,
          purpose: "reset",
          actorUserId: actorId,
        });
        const revokedImmediately = await pool.query(
          "SELECT revoked_reason FROM admin_sessions WHERE id=$1",
          [firstLogin.sessionId]
        );
        assert.equal(
          revokedImmediately.rows[0].revoked_reason,
          "reset_requested"
        );

        const secondLogin = await services.authService.login({
          username: "synthetic.target",
          password: SYNTHETIC_PASSWORD,
          sourceAddress: "127.0.0.10",
        });
        const generic = await invokeForgotPassword(
          services.adminUserService,
          "target@example.test",
          "127.0.0.11"
        );
        assert.equal(generic.status, 202);
        assert.deepEqual(generic.body, {
          message:
            "If an active account matches that email, a password reset email will be sent.",
        });
        const anonymousSession = await pool.query(
          "SELECT revoked_at FROM admin_sessions WHERE id=$1",
          [secondLogin.sessionId]
        );
        assert.equal(anonymousSession.rows[0].revoked_at, null);

        const selfDelivery = await latestPasswordDelivery(targetId);
        const payload = await decryptDelivery(selfDelivery.id);
        const token = new URL(payload.templateData.actionUrl).hash.replace(
          /^#token=/,
          ""
        );
        await services.authService.consumePasswordToken({
          token: decodeURIComponent(token),
          password: "replacement synthetic passphrase",
          purpose: "reset",
        });
        const revokedAfterCompletion = await pool.query(
          "SELECT revoked_reason FROM admin_sessions WHERE id=$1",
          [secondLogin.sessionId]
        );
        assert.equal(
          revokedAfterCompletion.rows[0].revoked_reason,
          "password_changed"
        );
        const superseded = await pool.query(
          `SELECT count(*)::integer count FROM email_deliveries
          WHERE admin_user_id=$1 AND last_error_category='superseded'`,
          [targetId]
        );
        assert.equal(superseded.rows[0].count >= 1, true);

        for (let attempt = 0; attempt < 4; attempt += 1) {
          const response = await invokeForgotPassword(
            services.adminUserService,
            "unknown@example.test",
            "127.0.0.12"
          );
          assert.equal(response.status, 202);
          assert.deepEqual(response.body, generic.body);
        }
        const pairLimit = await pool.query(
          `SELECT attempt_count,blocked_until FROM auth_rate_limits
          WHERE scope='email_source' ORDER BY attempt_count DESC LIMIT 1`
        );
        assert.equal(pairLimit.rows[0].attempt_count, 3);
        assert.ok(pairLimit.rows[0].blocked_until);

        for (let attempt = 0; attempt < 6; attempt += 1) {
          const response = await invokeForgotPassword(
            services.adminUserService,
            "another-unknown@example.test",
            `127.0.1.${attempt}`
          );
          assert.equal(response.status, 202);
          assert.deepEqual(response.body, generic.body);
        }
        const emailLimit = await pool.query(
          `SELECT attempt_count,blocked_until FROM auth_rate_limits
          WHERE scope='email' ORDER BY attempt_count DESC LIMIT 1`
        );
        assert.equal(emailLimit.rows[0].attempt_count, 5);
        assert.ok(emailLimit.rows[0].blocked_until);
      }
    );

    await t.test(
      "duplicate enqueue and workers preserve one delivery identity",
      async () => {
        const setupToken = await pool.query(
          "SELECT id FROM admin_password_tokens WHERE id=$1",
          [setupDelivery.password_token_id]
        );
        assert.equal(setupToken.rowCount, 1);
        const duplicatePasswordInput = {
          messageType: "admin_account_setup",
          recipientEmail: "newstaff@example.test",
          templateData: {
            recipientName: "Synthetic New Staff",
            actionUrl: `${CLIENT_URL}/admin/setup-password#token=synthetic`,
          },
          deduplicationKey: `admin-password-setup/${setupDelivery.password_token_id}`,
          adminUserId: setupUserId,
          passwordTokenId: setupDelivery.password_token_id,
        };
        const duplicatePasswordResults = await Promise.all([
          services.emailDeliveryService.enqueue(pool, duplicatePasswordInput),
          services.emailDeliveryService.enqueue(pool, duplicatePasswordInput),
        ]);
        assert.deepEqual(
          duplicatePasswordResults.map(({ deliveryId }) => deliveryId),
          [setupDelivery.id, setupDelivery.id]
        );
        assert.equal(
          duplicatePasswordResults.every(({ created }) => created === false),
          true
        );

        const input = {
          messageType: "internal_new_order",
          recipientEmail: "internal@example.test",
          templateData: {
            recipientName: "Cosmic Beauty Team",
            orderReference: "SYNTHETIC-ORDER",
            summary: "Synthetic assurance order.",
          },
          deduplicationKey: "synthetic-concurrent-delivery",
          sourceReferenceType: "order",
          sourceReferenceId: "synthetic-order",
        };
        const results = await Promise.all([
          services.emailDeliveryService.enqueue(pool, input),
          services.emailDeliveryService.enqueue(pool, input),
        ]);
        assert.equal(
          new Set(results.map(({ deliveryId }) => deliveryId)).size,
          1
        );
        assert.equal(results.filter(({ created }) => created).length, 1);

        await pool.query(
          `UPDATE email_deliveries SET next_attempt_at=now()+interval '1 day'
          WHERE state IN ('pending','retry_wait')`
        );
        const leased = await services.emailDeliveryService.enqueue(pool, {
          ...input,
          deduplicationKey: "synthetic-worker-lease",
          sourceReferenceId: "synthetic-worker-lease",
        });
        let releaseProvider;
        sendImplementation = () =>
          new Promise((resolve) => {
            releaseProvider = () =>
              resolve({
                providerMessageId: `synthetic-provider-${++providerSequence}`,
              });
          });
        const firstWorker = services.emailDeliveryService.processNext();
        for (let attempt = 0; attempt < 50 && !releaseProvider; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        assert.equal(typeof releaseProvider, "function");
        assert.equal(await services.emailDeliveryService.processNext(), null);
        releaseProvider();
        assert.equal((await firstWorker).deliveryId, leased.deliveryId);

        sendImplementation = async () => ({
          providerMessageId: `synthetic-provider-${++providerSequence}`,
        });
        const expired = await services.emailDeliveryService.enqueue(pool, {
          ...input,
          deduplicationKey: "synthetic-expired-lease",
          sourceReferenceId: "synthetic-expired-lease",
        });
        await pool.query(
          `UPDATE email_deliveries SET state='processing',
                lease_expires_at=now()-interval '1 second',lease_token=$2
          WHERE id=$1`,
          [expired.deliveryId, createId()]
        );
        assert.equal(
          (await services.emailDeliveryService.processNext()).deliveryId,
          expired.deliveryId
        );
      }
    );

    await t.test(
      "bounded retries become terminal and erase encrypted payload",
      async () => {
        await pool.query(
          `UPDATE email_deliveries SET next_attempt_at=now()+interval '1 day'
          WHERE state IN ('pending','retry_wait')`
        );
        const retrying = await services.emailDeliveryService.enqueue(pool, {
          messageType: "customer_order_cancelled",
          recipientEmail: "retry@example.test",
          templateData: {
            recipientName: "Synthetic Customer",
            orderReference: "SYNTHETIC-RETRY",
          },
          deduplicationKey: "synthetic-retry",
          sourceReferenceType: "order",
          sourceReferenceId: "synthetic-retry",
        });
        sendImplementation = async () => {
          throw new EmailProviderError({
            category: "timeout",
            code: null,
            retryable: true,
          });
        };
        for (let attempt = 1; attempt <= 6; attempt += 1) {
          const result = await services.emailDeliveryService.processNext();
          assert.equal(result.deliveryId, retrying.deliveryId);
          if (attempt < 6) {
            assert.equal(result.state, "retry_wait");
            await pool.query(
              "UPDATE email_deliveries SET next_attempt_at=now() WHERE id=$1",
              [retrying.deliveryId]
            );
          } else {
            assert.equal(result.state, "failed");
          }
        }
        const terminal = await pool.query(
          `SELECT state,attempt_count,payload_ciphertext,payload_iv,payload_auth_tag
           FROM email_deliveries WHERE id=$1`,
          [retrying.deliveryId]
        );
        assert.deepEqual(terminal.rows[0], {
          state: "failed",
          attempt_count: 6,
          payload_ciphertext: null,
          payload_iv: null,
          payload_auth_tag: null,
        });
        const attempts = await pool.query(
          `SELECT attempt_number,outcome FROM email_delivery_attempts
          WHERE delivery_id=$1 ORDER BY attempt_number`,
          [retrying.deliveryId]
        );
        assert.equal(attempts.rowCount, 6);
        assert.deepEqual(
          attempts.rows.map(({ attempt_number }) => attempt_number),
          [1, 2, 3, 4, 5, 6]
        );
        await expectDatabaseRejection(
          (client) =>
            client.query(
              `INSERT INTO email_delivery_attempts
              (id,delivery_id,attempt_number,outcome,error_category,started_at,finished_at)
             VALUES ($1,$2,7,'transient_failure','timeout',now(),now())`,
              [createId(), retrying.deliveryId]
            ),
          /email_delivery_attempts_timestamps_check/
        );
      }
    );

    await t.test(
      "webhooks are idempotent and cannot regress newer state",
      async () => {
        sendImplementation = async () => ({
          providerMessageId: `synthetic-provider-${++providerSequence}`,
        });
        const delivery = await services.emailDeliveryService.enqueue(pool, {
          messageType: "customer_refund_completed",
          recipientEmail: "webhook@example.test",
          templateData: {
            recipientName: "Synthetic Customer",
            orderReference: "SYNTHETIC-WEBHOOK",
            refundSummary: "Synthetic refund.",
          },
          deduplicationKey: "synthetic-webhook",
          sourceReferenceType: "refund",
          sourceReferenceId: "synthetic-webhook",
        });
        const processed = await services.emailDeliveryService.processNext();
        assert.equal(processed.deliveryId, delivery.deliveryId);
        const provider = await pool.query(
          "SELECT provider_message_id FROM email_deliveries WHERE id=$1",
          [delivery.deliveryId]
        );
        const providerMessageId = provider.rows[0].provider_message_id;
        const deliveredAt = new Date(Date.now() + 60_000).toISOString();
        const event = {
          type: "email.delivered",
          created_at: deliveredAt,
          data: { email_id: providerMessageId },
        };
        assert.deepEqual(
          await services.emailDeliveryService.recordWebhook({
            eventId: "synthetic-event-delivered",
            event,
          }),
          { accepted: true, duplicate: false }
        );
        assert.deepEqual(
          await services.emailDeliveryService.recordWebhook({
            eventId: "synthetic-event-delivered",
            event,
          }),
          { accepted: true, duplicate: true }
        );
        await services.emailDeliveryService.recordWebhook({
          eventId: "synthetic-event-older-bounce",
          event: {
            type: "email.bounced",
            created_at: new Date(Date.now() + 30_000).toISOString(),
            data: { email_id: providerMessageId },
          },
        });
        const finalState = await pool.query(
          "SELECT state,provider_state_rank FROM email_deliveries WHERE id=$1",
          [delivery.deliveryId]
        );
        assert.deepEqual(finalState.rows[0], {
          state: "delivered",
          provider_state_rank: 5,
        });
        await expectDatabaseRejection(
          (client) =>
            client.query(
              `INSERT INTO email_webhook_events
              (event_id,delivery_id,event_type,provider_occurred_at)
             VALUES ('synthetic-unsupported',$1,'email.unknown',now())`,
              [delivery.deliveryId]
            ),
          /email_webhook_events_type_check/
        );
      }
    );

    await t.test(
      "Admin status is deterministic, nullable, and sanitized",
      async () => {
        const delivery = await latestPasswordDelivery(setupUserId);
        await pool.query(
          `UPDATE email_deliveries
            SET state='suppressed',terminal_at=now(),updated_at=now(),
                payload_ciphertext=NULL,payload_iv=NULL,payload_auth_tag=NULL,
                provider_message_id=$2,accepted_at=now(),provider_state_rank=5,
                provider_event_at=now(),last_error_category='provider',
                last_error_code='synthetic_failure'
          WHERE id=$1`,
          [delivery.id, `synthetic-status-${createId()}`]
        );
        const controller = createAdminUserController({
          adminUserService: services.adminUserService,
          authConfig,
        });
        let responseBody;
        await controller.list(
          {},
          {
            status(value) {
              assert.equal(value, 200);
              return this;
            },
            json(value) {
              responseBody = value;
            },
          },
          (error) => {
            throw error;
          }
        );
        const setupUser = responseBody.users.find(
          ({ id }) => id === setupUserId
        );
        const actor = responseBody.users.find(({ id }) => id === actorId);
        assert.equal(setupUser.latestPasswordEmail.purpose, "setup");
        assert.equal(setupUser.latestPasswordEmail.status, "failed");
        assert.equal(actor.latestPasswordEmail, null);
        const serialized = JSON.stringify(responseBody);
        assert.doesNotMatch(
          serialized,
          /synthetic-status|synthetic_failure|provider/i
        );
      }
    );

    await t.test(
      "operational persistence contains no known sensitive plaintext",
      async () => {
        const sensitiveValues = [
          "newstaff@example.test",
          "target@example.test",
          "#token=",
          "synthetic email assurance passphrase",
          RATE_LIMIT_KEY,
          PAYLOAD_KEY,
          "synthetic-api-credential",
          "synthetic-webhook-secret",
        ];
        const metadata = await pool.query(`
        SELECT concat_ws(' ',
          COALESCE((SELECT jsonb_agg(to_jsonb(delivery)
            - 'payload_ciphertext' - 'payload_iv' - 'payload_auth_tag')::text
            FROM email_deliveries delivery),''),
          COALESCE((SELECT jsonb_agg(to_jsonb(attempt))::text
            FROM email_delivery_attempts attempt),''),
          COALESCE((SELECT jsonb_agg(to_jsonb(webhook_event))::text
            FROM email_webhook_events webhook_event),''),
          COALESCE((SELECT jsonb_agg(metadata)::text FROM audit_events),'')
        ) persisted_metadata
      `);
        for (const value of sensitiveValues) {
          assert.equal(
            metadata.rows[0].persisted_metadata.includes(value),
            false
          );
        }
        for (const value of sensitiveValues) {
          const ciphertext = await pool.query(
            `SELECT count(*)::integer count FROM email_deliveries
            WHERE payload_ciphertext IS NOT NULL
              AND position(convert_to($1,'UTF8') in payload_ciphertext) > 0`,
            [value]
          );
          assert.equal(ciphertext.rows[0].count, 0);
        }
      }
    );

    await t.test(
      "terminal metadata cleanup honors the 90-day boundary",
      async () => {
        sendImplementation = async () => ({
          providerMessageId: `synthetic-provider-${++providerSequence}`,
        });
        const enqueueAccepted = async (suffix) => {
          const result = await services.emailDeliveryService.enqueue(pool, {
            messageType: "customer_order_placed",
            recipientEmail: `${suffix}@example.test`,
            templateData: {
              recipientName: "Synthetic Customer",
              orderReference: `SYNTHETIC-${suffix}`,
              summary: "Synthetic retained metadata.",
            },
            deduplicationKey: `synthetic-retention-${suffix}`,
            sourceReferenceType: "order",
            sourceReferenceId: `synthetic-retention-${suffix}`,
          });
          const processed = await services.emailDeliveryService.processNext();
          assert.equal(processed.deliveryId, result.deliveryId);
          return result.deliveryId;
        };
        const expiredId = await enqueueAccepted("expired");
        const retainedId = await enqueueAccepted("retained");
        await pool.query(
          `UPDATE email_deliveries
            SET created_at=now()-interval '100 days',
                next_attempt_at=now()-interval '100 days',
                accepted_at=now()-interval '91 days',updated_at=now()
          WHERE id=$1`,
          [expiredId]
        );
        await pool.query(
          `UPDATE email_deliveries
            SET created_at=now()-interval '100 days',
                next_attempt_at=now()-interval '100 days',
                accepted_at=now()-interval '89 days',updated_at=now()
          WHERE id=$1`,
          [retainedId]
        );
        assert.equal(await services.emailDeliveryService.cleanupTerminal(), 1);
        const remaining = await pool.query(
          "SELECT id FROM email_deliveries WHERE id=ANY($1::uuid[])",
          [[expiredId, retainedId]]
        );
        assert.deepEqual(
          remaining.rows.map(({ id }) => id),
          [retainedId]
        );
      }
    );

    assert.equal(sentRequests.length > 0, true);
  } finally {
    await finalCleanState(expectedNames).finally(() => pool.end());
  }
});
