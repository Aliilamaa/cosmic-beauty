import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import {
  APP_ROLE,
  DATABASE,
  MIGRATOR_ROLE,
  assertNoInheritedDatabaseEnvironment,
  verifyBootstrap,
} from "./schemaBootstrap.js";
import {
  EXPECTED,
  installOutboundGuards,
  offlinePreflight,
} from "./testEnvironment.js";

const EXPECTED_PRIVILEGES = Object.freeze({
  can_insert: true,
  can_select: false,
  can_select_event_id: false,
});

export const VERIFICATION_STAGES = Object.freeze({
  INPUT_VALIDATION: "INPUT_VALIDATION",
  NETWORK_GUARD_INSTALL: "NETWORK_GUARD_INSTALL",
  DRIVER_LOAD: "DRIVER_LOAD",
  MIGRATOR_CONNECT: "MIGRATOR_CONNECT",
  MIGRATOR_IDENTITY: "MIGRATOR_IDENTITY",
  INITIAL_BOOTSTRAP: "INITIAL_BOOTSTRAP",
  BASELINE_COUNTS: "BASELINE_COUNTS",
  APP_CONNECT: "APP_CONNECT",
  APP_IDENTITY: "APP_IDENTITY",
  PRIVILEGE_PRECHECK: "PRIVILEGE_PRECHECK",
  FIXTURE_ABSENCE: "FIXTURE_ABSENCE",
  FIXTURE_INSERT: "FIXTURE_INSERT",
  FIXTURE_PREPARE: "FIXTURE_PREPARE",
  FIRST_WEBHOOK: "FIRST_WEBHOOK",
  FIRST_ASSERTIONS: "FIRST_ASSERTIONS",
  DUPLICATE_WEBHOOK: "DUPLICATE_WEBHOOK",
  DUPLICATE_ASSERTIONS: "DUPLICATE_ASSERTIONS",
  INITIAL_CLOSE: "INITIAL_CLOSE",
  CLEANUP_CONNECT: "CLEANUP_CONNECT",
  CLEANUP_IDENTITY: "CLEANUP_IDENTITY",
  CLEANUP_BOOTSTRAP: "CLEANUP_BOOTSTRAP",
  CLEANUP_DELETE: "CLEANUP_DELETE",
  CLEANUP_CLOSE: "CLEANUP_CLOSE",
  FRESH_CONNECT: "FRESH_CONNECT",
  FRESH_IDENTITY: "FRESH_IDENTITY",
  FRESH_BOOTSTRAP: "FRESH_BOOTSTRAP",
  BASELINE_RESTORE: "BASELINE_RESTORE",
  PRIVILEGE_POSTCHECK: "PRIVILEGE_POSTCHECK",
  FRESH_CLOSE: "FRESH_CLOSE",
  NETWORK_GUARD_RESTORE: "NETWORK_GUARD_RESTORE",
  UNEXPECTED: "UNEXPECTED",
});

const STAGES = new Set(Object.values(VERIFICATION_STAGES));
const ERROR_CLASSES = new Set([
  "AssertionError",
  "AggregateError",
  "DatabaseError",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "UnknownError",
]);
const NODE_ERROR_CODES = new Set([
  "ERR_ASSERTION",
  "ERR_MODULE_NOT_FOUND",
  "ERR_INVALID_ARG_TYPE",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);
const SQLSTATE = /^[0-9A-Z]{5}$/u;
const VERIFICATION_ERROR = Symbol("VERIFICATION_ERROR");

export function sanitizeVerificationFailure(stage, error) {
  const errorClass = ERROR_CLASSES.has(error?.name)
    ? error.name
    : "UnknownError";
  const code =
    typeof error?.code === "string" &&
    (SQLSTATE.test(error.code) || NODE_ERROR_CODES.has(error.code))
      ? error.code
      : "UNKNOWN";
  return Object.freeze({
    stage: STAGES.has(stage) ? stage : VERIFICATION_STAGES.UNEXPECTED,
    errorClass,
    code,
  });
}

export function formatVerificationFailureReport(failures) {
  return JSON.stringify({
    status: "FAIL",
    failure: "WEBHOOK_HOTFIX_VERIFICATION_FAILED",
    failures: failures.map(({ stage, errorClass, code }) => ({
      stage: STAGES.has(stage) ? stage : VERIFICATION_STAGES.UNEXPECTED,
      errorClass: ERROR_CLASSES.has(errorClass) ? errorClass : "UnknownError",
      code:
        typeof code === "string" &&
        (SQLSTATE.test(code) || NODE_ERROR_CODES.has(code))
          ? code
          : "UNKNOWN",
    })),
  });
}

const verificationError = (failures) => {
  const error = new Error("WEBHOOK_HOTFIX_VERIFICATION_FAILED");
  error[VERIFICATION_ERROR] = true;
  error.failures = Object.freeze([...failures]);
  return error;
};

const appendFailures = (failures, error, fallbackStage) => {
  if (error?.[VERIFICATION_ERROR] && Array.isArray(error.failures)) {
    failures.push(...error.failures);
  } else failures.push(sanitizeVerificationFailure(fallbackStage, error));
};

const runStage = async (stage, operation) => {
  try {
    return await operation();
  } catch (error) {
    if (error?.[VERIFICATION_ERROR]) throw error;
    throw verificationError([sanitizeVerificationFailure(stage, error)]);
  }
};

const connectionOptions = (config, user, password) => ({
  host: config.SECURITY_TEST_DB_HOST,
  port: Number(config.SECURITY_TEST_DB_PORT),
  database: DATABASE,
  user,
  password,
  ssl: false,
  connectionTimeoutMillis: 3000,
});

async function assertConnectionIdentity(client, role) {
  const result = await client.query(`
    SELECT current_database() database,
           current_user,
           session_user,
           host(inet_server_addr()) address,
           inet_server_port() port,
           current_setting('transaction_read_only') transaction_read_only
  `);
  assert.deepEqual(result.rows, [
    {
      database: DATABASE,
      current_user: role,
      session_user: role,
      address: EXPECTED.SECURITY_TEST_DB_HOST,
      port: Number(EXPECTED.SECURITY_TEST_DB_PORT),
      transaction_read_only: "off",
    },
  ]);
}

async function assertIsolatedCluster(client) {
  const scope = await client.query(`
    SELECT EXISTS(
             SELECT 1 FROM pg_database WHERE datname='cosmic_beauty'
           ) dev_present,
           (SELECT owner.rolname
              FROM pg_database database_row
              JOIN pg_roles owner ON owner.oid=database_row.datdba
             WHERE database_row.datname=current_database()) database_owner
  `);
  assert.deepEqual(scope.rows, [
    { dev_present: false, database_owner: MIGRATOR_ROLE },
  ]);

  const roles = await client.query(
    `SELECT rolname,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls
       FROM pg_roles
      WHERE rolname=ANY($1::text[])
      ORDER BY rolname`,
    [[APP_ROLE, MIGRATOR_ROLE]]
  );
  assert.deepEqual(
    roles.rows.map(({ rolname }) => rolname),
    [APP_ROLE, MIGRATOR_ROLE].sort()
  );
  for (const role of roles.rows) {
    assert.equal(role.rolsuper, false);
    assert.equal(role.rolcreatedb, false);
    assert.equal(role.rolcreaterole, false);
    assert.equal(role.rolreplication, false);
    assert.equal(role.rolbypassrls, false);
  }

  const memberships = await client.query(
    `SELECT member.rolname
       FROM pg_auth_members membership
       JOIN pg_roles member ON member.oid=membership.member
      WHERE member.rolname=ANY($1::text[])`,
    [[APP_ROLE, MIGRATOR_ROLE]]
  );
  assert.equal(memberships.rowCount, 0);
}

async function readPrivileges(client) {
  const result = await client.query(`
    SELECT has_table_privilege(
             current_user,
             'public.email_webhook_events',
             'INSERT'
           ) can_insert,
           has_table_privilege(
             current_user,
             'public.email_webhook_events',
             'SELECT'
           ) can_select,
           has_column_privilege(
             current_user,
             'public.email_webhook_events',
             'event_id',
             'SELECT'
           ) can_select_event_id
  `);
  assert.deepEqual(result.rows, [EXPECTED_PRIVILEGES]);
  return result.rows[0];
}

async function readCounts(client) {
  const result = await client.query(`
    SELECT (SELECT count(*)::integer FROM public.email_deliveries) deliveries,
           (SELECT count(*)::integer FROM public.email_delivery_attempts) attempts,
           (SELECT count(*)::integer FROM public.email_webhook_events) webhook_events
  `);
  assert.equal(result.rowCount, 1);
  return result.rows[0];
}

async function readDelivery(client, deliveryId) {
  const result = await client.query(
    `SELECT state,attempt_count,next_attempt_at,lease_expires_at,
            provider_message_id,provider_state_rank,provider_event_at,
            created_at,updated_at,accepted_at,delivered_at,terminal_at
       FROM public.email_deliveries
      WHERE id=$1`,
    [deliveryId]
  );
  assert.equal(result.rowCount, 1);
  return result.rows[0];
}

async function assertNoDeliveryAttempt(client, deliveryId) {
  const result = await client.query(
    `SELECT count(*)::integer count
       FROM public.email_delivery_attempts
      WHERE delivery_id=$1`,
    [deliveryId]
  );
  assert.deepEqual(result.rows, [{ count: 0 }]);
}

async function assertFixtureAbsent(client, fixture) {
  const result = await client.query(
    `SELECT
       NOT EXISTS(
         SELECT 1 FROM public.email_deliveries
          WHERE id=$1 OR provider_message_id=$2 OR deduplication_key=$3
             OR idempotency_key=$4
       ) delivery_identifiers_absent,
       NOT EXISTS(
         SELECT 1 FROM public.email_webhook_events WHERE event_id=$5
       ) event_identifier_absent`,
    [
      fixture.deliveryId,
      fixture.providerMessageId,
      fixture.deduplicationKey,
      fixture.idempotencyKey,
      fixture.eventId,
    ]
  );
  assert.deepEqual(result.rows, [
    {
      delivery_identifiers_absent: true,
      event_identifier_absent: true,
    },
  ]);
}

async function connectMigrator(pg, config, password) {
  const client = new pg.Client(
    connectionOptions(config, MIGRATOR_ROLE, password)
  );
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.end().catch(() => {});
    throw error;
  }
}

async function assertMigratorIdentity(client) {
  await assertConnectionIdentity(client, MIGRATOR_ROLE);
  await assertIsolatedCluster(client);
}

async function assertAppIdentity(pool, stages) {
  const client = await runStage(stages.connect, () => pool.connect());
  try {
    await runStage(stages.identity, () =>
      assertConnectionIdentity(client, APP_ROLE)
    );
    return await runStage(stages.privileges, () => readPrivileges(client));
  } finally {
    client.release();
  }
}

async function cleanupFixture(client, { deliveryId, eventId }) {
  await client.query("BEGIN");
  try {
    await client.query(
      "DELETE FROM public.email_webhook_events WHERE event_id=$1",
      [eventId]
    );
    await client.query("DELETE FROM public.email_deliveries WHERE id=$1", [
      deliveryId,
    ]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export async function runCleanupPhases({
  connect,
  assertIdentity,
  verifyBootstrap,
  cleanupFixture,
  close,
}) {
  const failures = [];
  let client;
  try {
    client = await connect();
  } catch (error) {
    failures.push(
      sanitizeVerificationFailure(VERIFICATION_STAGES.CLEANUP_CONNECT, error)
    );
    return failures;
  }

  try {
    await assertIdentity(client);
  } catch (error) {
    failures.push(
      sanitizeVerificationFailure(VERIFICATION_STAGES.CLEANUP_IDENTITY, error)
    );
    try {
      await close(client);
    } catch (closeError) {
      failures.push(
        sanitizeVerificationFailure(
          VERIFICATION_STAGES.CLEANUP_CLOSE,
          closeError
        )
      );
    }
    return failures;
  }

  try {
    await verifyBootstrap(client);
  } catch (error) {
    failures.push(
      sanitizeVerificationFailure(VERIFICATION_STAGES.CLEANUP_BOOTSTRAP, error)
    );
  }
  try {
    await cleanupFixture(client);
  } catch (error) {
    failures.push(
      sanitizeVerificationFailure(VERIFICATION_STAGES.CLEANUP_DELETE, error)
    );
  }
  try {
    await close(client);
  } catch (error) {
    failures.push(
      sanitizeVerificationFailure(VERIFICATION_STAGES.CLEANUP_CLOSE, error)
    );
  }
  return failures;
}

async function verifyRestored({
  pg,
  config,
  migratorPassword,
  fixture,
  baseline,
  failures,
}) {
  let migrator;
  let appPool;
  try {
    migrator = await runStage(VERIFICATION_STAGES.FRESH_CONNECT, () =>
      connectMigrator(pg, config, migratorPassword)
    );
    await runStage(VERIFICATION_STAGES.FRESH_IDENTITY, () =>
      assertMigratorIdentity(migrator)
    );
    await runStage(VERIFICATION_STAGES.FRESH_BOOTSTRAP, () =>
      verifyBootstrap(migrator)
    );
    await runStage(VERIFICATION_STAGES.BASELINE_RESTORE, async () => {
      assert.deepEqual(await readCounts(migrator), baseline);
      await assertFixtureAbsent(migrator, fixture);
    });
    appPool = await runStage(
      VERIFICATION_STAGES.FRESH_CONNECT,
      async () =>
        new pg.Pool({
          ...connectionOptions(
            config,
            APP_ROLE,
            config.SECURITY_TEST_DB_PASSWORD
          ),
          max: 1,
        })
    );
    await assertAppIdentity(appPool, {
      connect: VERIFICATION_STAGES.FRESH_CONNECT,
      identity: VERIFICATION_STAGES.FRESH_IDENTITY,
      privileges: VERIFICATION_STAGES.PRIVILEGE_POSTCHECK,
    });
  } catch (error) {
    appendFailures(failures, error, VERIFICATION_STAGES.UNEXPECTED);
  } finally {
    for (const close of [
      appPool && (() => appPool.end()),
      migrator && (() => migrator.end()),
    ]) {
      if (!close) continue;
      try {
        await close();
      } catch (error) {
        failures.push(
          sanitizeVerificationFailure(VERIFICATION_STAGES.FRESH_CLOSE, error)
        );
      }
    }
  }
}

async function readStandardInput() {
  let content = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) content += chunk;
  return content;
}

export async function verifyWebhookHotfix(
  { configText, migratorPassword },
  dependencies = {}
) {
  let config;
  let fixture;
  try {
    assertNoInheritedDatabaseEnvironment(
      dependencies.environment ?? process.env
    );
    assert.equal(typeof configText, "string");
    assert.ok(
      typeof migratorPassword === "string" && migratorPassword.length > 0,
      "A private migrator password is required"
    );
    config = offlinePreflight(configText);
    const fixtureId = (dependencies.makeId ?? randomUUID)();
    assert.match(
      fixtureId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
    );
    fixture = Object.freeze({
      deliveryId: fixtureId,
      eventId: `webhook-hotfix-event-${fixtureId}`,
      providerMessageId: `webhook-hotfix-provider-${fixtureId}`,
      deduplicationKey: createHash("sha256")
        .update(`webhook-hotfix-deduplication-${fixtureId}`)
        .digest("hex"),
      idempotencyKey: `email/webhook-hotfix/${fixtureId}`,
      recipientFingerprint: createHash("sha256")
        .update(`webhook-hotfix-recipient-${fixtureId}`)
        .digest("hex"),
    });
  } catch (error) {
    throw verificationError([
      sanitizeVerificationFailure(VERIFICATION_STAGES.INPUT_VALIDATION, error),
    ]);
  }

  let restoreNetwork;
  try {
    restoreNetwork = (dependencies.installGuards ?? installOutboundGuards)();
  } catch (error) {
    throw verificationError([
      sanitizeVerificationFailure(
        VERIFICATION_STAGES.NETWORK_GUARD_INSTALL,
        error
      ),
    ]);
  }

  const failures = [];
  let pg;
  let migrator;
  let appPool;
  let baseline;
  let cleanupRequired = false;
  let verified = false;

  try {
    pg = await runStage(
      VERIFICATION_STAGES.DRIVER_LOAD,
      async () => dependencies.pg ?? (await import("pg")).default
    );
    migrator = await runStage(VERIFICATION_STAGES.MIGRATOR_CONNECT, () =>
      connectMigrator(pg, config, migratorPassword)
    );
    await runStage(VERIFICATION_STAGES.MIGRATOR_IDENTITY, () =>
      assertMigratorIdentity(migrator)
    );
    await runStage(VERIFICATION_STAGES.INITIAL_BOOTSTRAP, () =>
      verifyBootstrap(migrator)
    );
    baseline = await runStage(VERIFICATION_STAGES.BASELINE_COUNTS, () =>
      readCounts(migrator)
    );

    appPool = await runStage(
      VERIFICATION_STAGES.APP_CONNECT,
      async () =>
        new pg.Pool({
          ...connectionOptions(
            config,
            APP_ROLE,
            config.SECURITY_TEST_DB_PASSWORD
          ),
          max: 1,
        })
    );
    await assertAppIdentity(appPool, {
      connect: VERIFICATION_STAGES.APP_CONNECT,
      identity: VERIFICATION_STAGES.APP_IDENTITY,
      privileges: VERIFICATION_STAGES.PRIVILEGE_PRECHECK,
    });
    await runStage(VERIFICATION_STAGES.FIXTURE_ABSENCE, () =>
      assertFixtureAbsent(migrator, fixture)
    );
    cleanupRequired = true;

    await runStage(VERIFICATION_STAGES.FIXTURE_INSERT, async () => {
      const inserted = await appPool.query(
        `INSERT INTO public.email_deliveries
          (id,message_type,template_key,recipient_fingerprint,
           deduplication_key,idempotency_key,state,provider_message_id,
           provider_state_rank,accepted_at)
         VALUES ($1,'customer_order_cancelled','webhook-hotfix-v1',$2,
                 $3,$4,'accepted',$5,1,clock_timestamp())`,
        [
          fixture.deliveryId,
          fixture.recipientFingerprint,
          fixture.deduplicationKey,
          fixture.idempotencyKey,
          fixture.providerMessageId,
        ]
      );
      assert.equal(inserted.rowCount, 1);
    });

    const { occurredAt, service, webhook } = await runStage(
      VERIFICATION_STAGES.FIXTURE_PREPARE,
      async () => {
        const created = await migrator.query(
          "SELECT created_at FROM public.email_deliveries WHERE id=$1",
          [fixture.deliveryId]
        );
        assert.equal(created.rowCount, 1);
        const occurredAt = new Date(
          created.rows[0].created_at.getTime() + 1000
        );
        const webhook = {
          eventId: fixture.eventId,
          event: {
            type: "email.delivered",
            created_at: occurredAt.toISOString(),
            data: { email_id: fixture.providerMessageId },
          },
        };
        const forbiddenDependency = new Proxy(
          {},
          {
            get() {
              throw new Error(
                "Webhook verification touched a forbidden dependency"
              );
            },
          }
        );
        return {
          occurredAt,
          webhook,
          service: createEmailDeliveryService({
            pool: appPool,
            emailProvider: forbiddenDependency,
            payloadCrypto: forbiddenDependency,
          }),
        };
      }
    );

    await runStage(VERIFICATION_STAGES.FIRST_WEBHOOK, async () => {
      assert.deepEqual(await service.recordWebhook(webhook), {
        accepted: true,
        duplicate: false,
      });
    });
    const firstSnapshot = await runStage(
      VERIFICATION_STAGES.FIRST_ASSERTIONS,
      async () => {
        const recorded = await migrator.query(
          `SELECT event_id,delivery_id,event_type,provider_occurred_at
             FROM public.email_webhook_events
            WHERE event_id=$1`,
          [fixture.eventId]
        );
        assert.equal(recorded.rowCount, 1);
        assert.deepEqual(
          {
            ...recorded.rows[0],
            provider_occurred_at:
              recorded.rows[0].provider_occurred_at.toISOString(),
          },
          {
            event_id: fixture.eventId,
            delivery_id: fixture.deliveryId,
            event_type: "email.delivered",
            provider_occurred_at: occurredAt.toISOString(),
          }
        );
        const snapshot = await readDelivery(migrator, fixture.deliveryId);
        assert.equal(snapshot.state, "delivered");
        assert.equal(snapshot.provider_message_id, fixture.providerMessageId);
        assert.equal(snapshot.provider_state_rank, 5);
        assert.equal(
          snapshot.provider_event_at.toISOString(),
          webhook.event.created_at
        );
        assert.equal(
          snapshot.delivered_at.toISOString(),
          webhook.event.created_at
        );
        assert.equal(snapshot.terminal_at, null);
        await assertNoDeliveryAttempt(migrator, fixture.deliveryId);
        assert.deepEqual(await readCounts(migrator), {
          deliveries: baseline.deliveries + 1,
          attempts: baseline.attempts,
          webhook_events: baseline.webhook_events + 1,
        });
        await assertAppIdentity(appPool, {
          connect: VERIFICATION_STAGES.FIRST_ASSERTIONS,
          identity: VERIFICATION_STAGES.FIRST_ASSERTIONS,
          privileges: VERIFICATION_STAGES.FIRST_ASSERTIONS,
        });
        return snapshot;
      }
    );

    await runStage(VERIFICATION_STAGES.DUPLICATE_WEBHOOK, async () => {
      assert.deepEqual(await service.recordWebhook(webhook), {
        accepted: true,
        duplicate: true,
      });
    });
    await runStage(VERIFICATION_STAGES.DUPLICATE_ASSERTIONS, async () => {
      const duplicateCount = await migrator.query(
        `SELECT count(*)::integer count
           FROM public.email_webhook_events
          WHERE event_id=$1`,
        [fixture.eventId]
      );
      assert.deepEqual(duplicateCount.rows, [{ count: 1 }]);
      assert.deepEqual(
        await readDelivery(migrator, fixture.deliveryId),
        firstSnapshot
      );
      await assertNoDeliveryAttempt(migrator, fixture.deliveryId);
      assert.deepEqual(await readCounts(migrator), {
        deliveries: baseline.deliveries + 1,
        attempts: baseline.attempts,
        webhook_events: baseline.webhook_events + 1,
      });
      await assertAppIdentity(appPool, {
        connect: VERIFICATION_STAGES.DUPLICATE_ASSERTIONS,
        identity: VERIFICATION_STAGES.DUPLICATE_ASSERTIONS,
        privileges: VERIFICATION_STAGES.DUPLICATE_ASSERTIONS,
      });
    });
    verified = true;
  } catch (error) {
    appendFailures(failures, error, VERIFICATION_STAGES.UNEXPECTED);
  } finally {
    for (const close of [
      appPool && (() => appPool.end()),
      migrator && (() => migrator.end()),
    ]) {
      if (!close) continue;
      try {
        await close();
      } catch (error) {
        failures.push(
          sanitizeVerificationFailure(VERIFICATION_STAGES.INITIAL_CLOSE, error)
        );
      }
    }

    if (cleanupRequired) {
      try {
        failures.push(
          ...(await runCleanupPhases({
            connect: () => connectMigrator(pg, config, migratorPassword),
            assertIdentity: assertMigratorIdentity,
            verifyBootstrap,
            cleanupFixture: (client) => cleanupFixture(client, fixture),
            close: (client) => client.end(),
          }))
        );
      } catch (error) {
        appendFailures(failures, error, VERIFICATION_STAGES.UNEXPECTED);
      }

      try {
        await verifyRestored({
          pg,
          config,
          migratorPassword,
          fixture,
          baseline,
          failures,
        });
      } catch (error) {
        appendFailures(failures, error, VERIFICATION_STAGES.UNEXPECTED);
      }
    }

    try {
      restoreNetwork();
    } catch (error) {
      failures.push(
        sanitizeVerificationFailure(
          VERIFICATION_STAGES.NETWORK_GUARD_RESTORE,
          error
        )
      );
    }
  }

  if (failures.length > 0) throw verificationError(failures);
  try {
    assert.equal(verified, true);
  } catch (error) {
    throw verificationError([
      sanitizeVerificationFailure(VERIFICATION_STAGES.UNEXPECTED, error),
    ]);
  }
  return { verified: true, cleaned: true, baselineRestored: true };
}

async function main() {
  let input;
  try {
    if (process.argv.length !== 2) {
      throw new Error("Use only the SEC1 WebhookHotfix PowerShell launcher");
    }
    input = JSON.parse(await readStandardInput());
    assert.deepEqual(Object.keys(input).sort(), [
      "configText",
      "migratorPassword",
    ]);
  } catch (error) {
    throw verificationError([
      sanitizeVerificationFailure(VERIFICATION_STAGES.INPUT_VALIDATION, error),
    ]);
  }
  const result = await verifyWebhookHotfix(input);
  console.log(JSON.stringify(result));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    const failures = [];
    appendFailures(failures, error, VERIFICATION_STAGES.UNEXPECTED);
    console.error(formatVerificationFailureReport(failures));
    process.exitCode = 1;
  });
}
