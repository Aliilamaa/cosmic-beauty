import assert from "node:assert/strict";

import {
  captureBaseline,
  deriveFixtureUsername,
  runCleanup,
} from "./sec2AuthFixtures.js";
import {
  assertConnectedIdentity,
  assertIsolatedConnectionTarget,
} from "./sec2AuthPreflight.js";
import {
  APPLICATION_TABLES,
  assertCertifiedBaseline,
  certifyOwnedSequenceInventory,
  OWNED_SEQUENCE_INVENTORY_SQL,
  OWNED_SEQUENCE_NAMES,
} from "./sec2Harness.js";
import { FIXTURE_OPERATIONS, PLAN_TOTALS } from "./sec2AuthPlan.js";
import { SEC2_LIMITS } from "./sec2Manifest.js";
import {
  APP_ROLE,
  DATABASE,
  EXPECTED_MIGRATIONS,
  MIGRATOR_ROLE,
  verifyBootstrap,
} from "./schemaBootstrap.js";
import {
  assertExpectedConfig,
  parseDedicatedConfig,
  verifyDatabaseIdentity,
} from "./testEnvironment.js";

export const SEC2_RECOVERY_AUTHORIZATION = "SEC2-C2A-R6-RECOVERY-AUTHORIZED";

export const RECOVERY_SEQUENCE_BASELINE = Object.freeze({
  orders_order_number_seq: Object.freeze({
    ownerTable: "orders",
    ownerColumn: "order_number",
    last_value: "1",
    is_called: false,
    mayAdvanceDuringC2B: false,
  }),
});

const RECOVERY_ROW_CEILINGS = Object.freeze({
  admin_notifications: 0,
  admin_password_tokens:
    FIXTURE_OPERATIONS.length + PLAN_TOTALS.serviceOperationsOwn,
  admin_session_csrf_tokens: PLAN_TOTALS.authAttempts,
  admin_sessions: PLAN_TOTALS.authAttempts,
  admin_users: FIXTURE_OPERATIONS.length,
  audit_events: PLAN_TOTALS.authAttempts + PLAN_TOTALS.serviceOperationsOwn,
  auth_rate_limits: 0,
  email_deliveries: PLAN_TOTALS.serviceOperationsOwn,
  email_delivery_attempts: 0,
});
const RESIDUE_TABLES = new Set(Object.keys(RECOVERY_ROW_CEILINGS));

export const RECOVERY_RESIDUE_SQL = `
WITH expected_fixture AS (
  SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::boolean[])
    AS fixture(username, name, role, is_active)
), expected_users AS (
  SELECT users.id
    FROM admin_users users
    JOIN expected_fixture fixture ON fixture.username = users.username
   WHERE users.name = fixture.name
     AND users.email = fixture.username || '@sec2-runner.invalid'
     AND users.role = fixture.role
     AND users.is_active = fixture.is_active
     AND users.created_by IS NULL
     AND users.deactivated_by IS NULL
     AND (users.password_hash IS NULL) = (users.password_set_at IS NULL)
), inspected AS (
  SELECT 'admin_users'::text table_name, count(*)::integer total,
         count(expected_users.id)::integer attributable
    FROM admin_users rows LEFT JOIN expected_users ON expected_users.id = rows.id
  UNION ALL
  SELECT 'admin_sessions', count(*)::integer, count(expected_users.id)::integer
    FROM admin_sessions rows LEFT JOIN expected_users ON expected_users.id = rows.user_id
  UNION ALL
  SELECT 'admin_session_csrf_tokens', count(*)::integer, count(expected_users.id)::integer
    FROM admin_session_csrf_tokens rows
    LEFT JOIN admin_sessions sessions ON sessions.id = rows.session_id
    LEFT JOIN expected_users ON expected_users.id = sessions.user_id
  UNION ALL
  SELECT 'admin_password_tokens', count(*)::integer,
         count(*) FILTER (WHERE expected_users.id IS NOT NULL AND rows.created_by IS NULL
           AND rows.purpose IN ('setup', 'reset'))::integer
    FROM admin_password_tokens rows LEFT JOIN expected_users ON expected_users.id = rows.user_id
  UNION ALL
  SELECT 'email_deliveries', count(*)::integer,
         count(*) FILTER (WHERE expected_users.id IS NOT NULL
           AND tokens.user_id = rows.admin_user_id
           AND rows.message_type = 'admin_password_reset')::integer
    FROM email_deliveries rows
    LEFT JOIN expected_users ON expected_users.id = rows.admin_user_id
    LEFT JOIN admin_password_tokens tokens ON tokens.id = rows.password_token_id
  UNION ALL
  SELECT 'audit_events', count(*)::integer,
         count(*) FILTER (WHERE
           (rows.action = 'auth.login_failed' AND rows.actor_user_id IS NULL
             AND (rows.target_id IS NULL OR target_users.id IS NOT NULL))
           OR (rows.action = 'auth.login_succeeded' AND actor_users.id IS NOT NULL
             AND sessions.id IS NOT NULL)
           OR (rows.action = 'auth.logout' AND actor_users.id IS NOT NULL
             AND sessions.id IS NOT NULL)
           OR (rows.action IN ('auth.password_setup_completed',
                                'auth.password_reset_completed',
                                'auth.password_changed')
             AND actor_users.id IS NOT NULL AND target_users.id = actor_users.id)
           OR (rows.action = 'auth.password_reset_requested'
             AND rows.actor_user_id IS NULL AND target_users.id IS NOT NULL)
         )::integer
    FROM audit_events rows
    LEFT JOIN expected_users actor_users ON actor_users.id = rows.actor_user_id
    LEFT JOIN expected_users target_users ON target_users.id::text = rows.target_id
    LEFT JOIN admin_sessions sessions ON sessions.id::text = rows.target_id
      AND sessions.user_id = actor_users.id
  UNION ALL
  SELECT 'admin_notifications', count(*)::integer, 0::integer FROM admin_notifications
  UNION ALL
  SELECT 'auth_rate_limits', count(*)::integer, 0::integer FROM auth_rate_limits
  UNION ALL
  SELECT 'email_delivery_attempts', count(*)::integer, 0::integer FROM email_delivery_attempts
)
SELECT table_name, total, attributable FROM inspected ORDER BY table_name`;

export const createRecoveryResult = (outcome, code = null) => ({
  schemaVersion: "sec2-baseline-recovery-v1",
  mode: "SEC2-BASELINE-RECOVERY",
  outcome,
  baseline: outcome === "PASS" ? "CERTIFIED" : "UNPROVEN",
  recovery: outcome === "PASS" ? "COMPLETE" : "NOT_PERFORMED",
  deadline: { expired: false, containmentGraceUsed: false },
  lifecycle: {
    shutdown: "PENDING",
    lastStage: "NODE_INITIALIZATION",
    stageResult: outcome === "PASS" ? "PASS" : "FAILED",
    stageElapsedMs: 0,
  },
  errors: {
    primary: code
      ? { code, message: "Baseline recovery could not be safely completed" }
      : null,
    poolDrain: null,
    cleanup: null,
    freshVerification: null,
    shutdown: null,
  },
});

export function classifyRecoverySequences({ inventory, states }) {
  const certified = certifyOwnedSequenceInventory({
    sql: OWNED_SEQUENCE_INVENTORY_SQL,
    rows: inventory,
  });
  assert.deepEqual([...certified.sequences], [...OWNED_SEQUENCE_NAMES].sort());
  assert.deepEqual(
    Object.keys(RECOVERY_SEQUENCE_BASELINE).sort(),
    [...OWNED_SEQUENCE_NAMES].sort()
  );
  return Object.freeze(
    Object.fromEntries(
      certified.sequences.map((name) => {
        const expected = RECOVERY_SEQUENCE_BASELINE[name];
        const actual = states[name];
        assert.deepEqual(
          {
            ownerTable: expected.ownerTable,
            ownerColumn: expected.ownerColumn,
          },
          {
            ownerTable: inventory.find((row) => row.sequence_name === name)
              ?.owner_table,
            ownerColumn: inventory.find((row) => row.sequence_name === name)
              ?.owner_column,
          }
        );
        const exact =
          actual?.last_value === expected.last_value &&
          actual?.is_called === expected.is_called;
        return [
          name,
          exact
            ? "EXACT_CANONICAL"
            : expected.mayAdvanceDuringC2B
              ? "ATTRIBUTABLE_C2B_RESIDUE"
              : "UNEXPLAINED",
        ];
      })
    )
  );
}

export function certifyRecoveryResidue({ rowCounts, inspections }) {
  assert.deepEqual(
    inspections.map(({ table_name }) => table_name).sort(),
    [...RESIDUE_TABLES].sort()
  );
  for (const { table_name: table, total, attributable } of inspections) {
    assert.equal(
      total,
      rowCounts[table],
      `${table} count changed during inspection`
    );
    assert.equal(attributable, total, `${table} contains unexplained rows`);
    assert.ok(
      Number.isInteger(total) &&
        total >= 0 &&
        total <= RECOVERY_ROW_CEILINGS[table],
      `${table} exceeds the approved residue ceiling`
    );
  }
  return true;
}

export function certifyRecoveryCategories(categories) {
  const expectedNames = [
    "Makeup",
    "Skincare",
    "Haircare",
    "Supplements",
    "Body Care",
  ];
  assert.equal(categories.length, expectedNames.length);
  for (const [displayOrder, category] of [...categories]
    .sort((left, right) => left.display_order - right.display_order)
    .entries()) {
    assert.equal(category.name, expectedNames[displayOrder]);
    assert.equal(category.normalized_name, category.name.toLowerCase());
    assert.equal(category.display_order, displayOrder);
    assert.equal(category.parent_id, null);
    assert.equal(category.is_active, true);
    assert.equal(category.archived_at, null);
    assert.equal(category.archived_by_user_id, null);
    assert.equal(category.created_by_user_id, null);
    assert.equal(category.updated_by_user_id, null);
    assert.equal(category.image_id, null);
    assert.equal(category.version, 1);
    assert.equal(String(category.created_at), String(category.updated_at));
  }
  return true;
}

async function inspectRecoveryResidue(client) {
  const fixtures = FIXTURE_OPERATIONS.map(({ id }) => ({
    username: deriveFixtureUsername(id),
    name: `SEC2 Runner Fixture (${id})`,
    role: id === "cache-headers-admin-user" ? "admin" : "staff",
    isActive: id !== "inactive-user",
  }));
  return (
    await client.query(RECOVERY_RESIDUE_SQL, [
      fixtures.map(({ username }) => username),
      fixtures.map(({ name }) => name),
      fixtures.map(({ role }) => role),
      fixtures.map(({ isActive }) => isActive),
    ])
  ).rows;
}

export function buildRecoveryBaseline(current, inspections) {
  certifyRecoveryCategories(current.categories);
  certifyRecoveryResidue({ rowCounts: current.rowCounts, inspections });
  const rowCounts = Object.fromEntries(
    APPLICATION_TABLES.map((table) => [
      table,
      table === "catalog_categories" ? 5 : 0,
    ])
  );
  for (const [table, count] of Object.entries(current.rowCounts)) {
    if (count === rowCounts[table]) continue;
    assert.ok(RESIDUE_TABLES.has(table), `${table} is unexplained residue`);
    assert.ok(Number.isInteger(count) && count > 0);
  }
  const baseline = {
    ...current,
    rowCounts,
    sequences: Object.fromEntries(
      Object.entries(RECOVERY_SEQUENCE_BASELINE).map(([name, state]) => [
        name,
        { last_value: state.last_value, is_called: state.is_called },
      ])
    ),
  };
  assertCertifiedBaseline(baseline);
  return baseline;
}

const options = (config, user, password) => ({
  host: config.SECURITY_TEST_DB_HOST,
  port: Number(config.SECURITY_TEST_DB_PORT),
  database: config.SECURITY_TEST_DB_NAME,
  user,
  password,
  connectionTimeoutMillis: SEC2_LIMITS.databaseConnectTimeoutMs,
  statement_timeout: SEC2_LIMITS.databaseStatementTimeoutMs,
  query_timeout: SEC2_LIMITS.databaseStatementTimeoutMs,
});

async function captureProtectedState(client) {
  const ledger = (
    await client.query(
      "SELECT id, name, run_on FROM public.pgmigrations ORDER BY run_on, id LIMIT $1",
      [EXPECTED_MIGRATIONS.length + 1]
    )
  ).rows;
  assert.equal(ledger.length, EXPECTED_MIGRATIONS.length);
  assert.deepEqual(
    ledger.map(({ name }) => `${name}.js`),
    EXPECTED_MIGRATIONS
  );
  const legacy = (
    await client.query(`SELECT
      EXISTS (SELECT 1 FROM public.migration_020_custom_set_legacy_state) AS custom_state,
      EXISTS (SELECT 1 FROM public.migration_020_legacy_product_set_components) AS components`)
  ).rows;
  assert.deepEqual(legacy, [{ custom_state: false, components: false }]);
  const sequence = (
    await client.query(
      "SELECT last_value::text AS last_value, is_called FROM public.pgmigrations_id_seq"
    )
  ).rows;
  assert.equal(sequence.length, 1);
  assert.match(sequence[0].last_value, /^(0|[1-9][0-9]*)$/u);
  assert.ok(BigInt(sequence[0].last_value) <= 9223372036854775807n);
  assert.equal(typeof sequence[0].is_called, "boolean");
  return { ledger, legacy, sequence };
}

async function useClient(Client, config, callback) {
  const client = new Client(config);
  await client.connect();
  try {
    return await callback(client);
  } finally {
    await client.end();
  }
}

export async function runSec2BaselineRecovery(input, dependencies = {}) {
  if (input.authorization !== SEC2_RECOVERY_AUTHORIZATION)
    return createRecoveryResult("ABORT", "RECOVERY_AUTHORIZATION_REJECTED");
  try {
    const emitStage = dependencies.emitStage ?? (async () => {});
    await emitStage("NODE_INITIALIZATION");
    assert.ok(Number.isFinite(input.deadlineEpochMilliseconds));
    assert.ok(Date.now() < input.deadlineEpochMilliseconds);
    const dedicated = assertExpectedConfig(
      parseDedicatedConfig(input.configText)
    );
    assertIsolatedConnectionTarget(
      {
        host: dedicated.SECURITY_TEST_DB_HOST,
        port: Number(dedicated.SECURITY_TEST_DB_PORT),
        database: dedicated.SECURITY_TEST_DB_NAME,
        user: dedicated.SECURITY_TEST_DB_USER,
      },
      input.environment
    );
    assert.equal(DATABASE, dedicated.SECURITY_TEST_DB_NAME);
    const { Client } = await (dependencies.importPg ?? (() => import("pg")))();
    await emitStage("APP_CONNECTION");
    await useClient(
      Client,
      options(dedicated, APP_ROLE, dedicated.SECURITY_TEST_DB_PASSWORD),
      async (client) => {
        await emitStage("APP_IDENTITY");
        await client.query("BEGIN READ ONLY");
        try {
          await (
            dependencies.assertConnectedIdentity ?? assertConnectedIdentity
          )(client, { role: APP_ROLE, readOnly: true });
          await (dependencies.verifyDatabaseIdentity ?? verifyDatabaseIdentity)(
            client
          );
        } finally {
          await client.query("ROLLBACK");
        }
      }
    );

    let current;
    let inventory;
    let residue;
    let protectedState;
    await emitStage("MIGRATOR_CONNECTION");
    await useClient(
      Client,
      options(dedicated, MIGRATOR_ROLE, input.migratorPassword),
      async (client) => {
        await emitStage("MIGRATOR_BOOTSTRAP");
        await client.query("BEGIN READ ONLY");
        try {
          await (
            dependencies.assertConnectedIdentity ?? assertConnectedIdentity
          )(client, { role: MIGRATOR_ROLE, readOnly: true });
          await (dependencies.verifyBootstrap ?? verifyBootstrap)(client);
          await emitStage("BASELINE_CAPTURE");
          current = await (dependencies.captureBaseline ?? captureBaseline)(
            client
          );
          protectedState = structuredClone(await captureProtectedState(client));
          inventory = (await client.query(OWNED_SEQUENCE_INVENTORY_SQL)).rows;
          residue = await (
            dependencies.inspectRecoveryResidue ?? inspectRecoveryResidue
          )(client);
        } finally {
          await client.query("ROLLBACK");
        }
      }
    );
    const classifications = classifyRecoverySequences({
      inventory,
      states: current.sequences,
    });
    assert.ok(
      Object.values(classifications).every(
        (classification) => classification === "EXACT_CANONICAL"
      ),
      "unexplained sequence state"
    );
    const baseline = structuredClone(buildRecoveryBaseline(current, residue));
    const exact =
      JSON.stringify(current.rowCounts) ===
        JSON.stringify(baseline.rowCounts) &&
      JSON.stringify(current.sequences) === JSON.stringify(baseline.sequences);
    if (!exact) {
      await emitStage("CLEANUP");
      await useClient(
        Client,
        options(dedicated, MIGRATOR_ROLE, input.migratorPassword),
        async (client) => {
          await (
            dependencies.assertConnectedIdentity ?? assertConnectedIdentity
          )(client, { role: MIGRATOR_ROLE, readOnly: false });
          await (dependencies.runCleanup ?? runCleanup)({
            migratorClient: client,
            baseline: structuredClone(baseline),
          });
        }
      );
    }
    await emitStage("FRESH_VERIFICATION");
    assertIsolatedConnectionTarget(
      options(dedicated, MIGRATOR_ROLE, input.migratorPassword),
      input.environment
    );
    await useClient(
      Client,
      options(dedicated, MIGRATOR_ROLE, input.migratorPassword),
      async (client) => {
        await client.query("BEGIN READ ONLY");
        try {
          await (
            dependencies.assertConnectedIdentity ?? assertConnectedIdentity
          )(client, { role: MIGRATOR_ROLE, readOnly: true });
          await (dependencies.verifyBootstrap ?? verifyBootstrap)(client);
          const verified = await (
            dependencies.captureBaseline ?? captureBaseline
          )(client);
          const verifiedInventory = (
            await client.query(OWNED_SEQUENCE_INVENTORY_SQL)
          ).rows;
          const verifiedClassifications = classifyRecoverySequences({
            inventory: verifiedInventory,
            states: verified.sequences,
          });
          assert.ok(
            Object.values(verifiedClassifications).every(
              (classification) => classification === "EXACT_CANONICAL"
            )
          );
          assertCertifiedBaseline(verified);
          assert.deepEqual(verified, baseline);
          assert.deepEqual(await captureProtectedState(client), protectedState);
        } finally {
          await client.query("ROLLBACK");
        }
      }
    );
    assert.ok(Date.now() < input.deadlineEpochMilliseconds);
    const result = createRecoveryResult("PASS");
    result.recovery = exact ? "VERIFIED_UNCHANGED" : "COMPLETE";
    return result;
  } catch {
    return createRecoveryResult("ABORT", "RECOVERY_UNPROVEN");
  }
}
