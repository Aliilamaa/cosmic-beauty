/* SEC2-C2A fixture lifecycle: creation of the 29 FIXTURE_OPERATIONS rows
 * against the final migrated schema, and cleanup composed entirely from the
 * existing SEC2-B/B1 harness primitives (buildCleanupPlan, certify*, and the
 * catalog-inventory SQL they require) -- CLEANUP_ORDER is never reimplemented.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { createOpaqueToken, hashToken } from "../utils/authTokens.js";
import { FIXTURE_OPERATIONS } from "./sec2AuthPlan.js";
import {
  APPLICATION_TABLES,
  FOREIGN_KEY_INVENTORY_SQL,
  OWNED_SEQUENCE_ALLOWLIST,
  OWNED_SEQUENCE_INVENTORY_SQL,
  OWNED_SEQUENCE_NAMES,
  BASELINE_CATEGORY_COLUMNS,
  baselineFingerprint,
  buildCleanupPlan,
  certifyForeignKeyInventory,
  certifyOwnedSequenceInventory,
  createFixtureLabel,
  sequenceSnapshotSql,
} from "./sec2Harness.js";
import { APP_ROLE, MIGRATIONS_TABLE } from "./schemaBootstrap.js";

const FIXTURE_IDS = Object.freeze(FIXTURE_OPERATIONS.map((f) => f.id));

/* Domain data new to C2A (flagged in the approved plan for its own review):
 * which role and active state each named fixture needs. Not part of the C1
 * cost contract -- FIXTURE_OPERATIONS tracks cost only, not identity shape.
 * Anything absent here defaults to an active staff account. */
const FIXTURE_PROFILES = Object.freeze({
  "inactive-user": { isActive: false },
  "cache-headers-admin-user": { role: "admin" },
  "setup-pending-user": { pending: true },
});

function quoteIdentifier(identifier) {
  assert.match(identifier, /^[a-z][a-z0-9_]*$/u);
  return `"${identifier}"`;
}

const qualified = (relation) => `public.${quoteIdentifier(relation)}`;

export function assertKnownFixtureId(fixtureId) {
  assert.ok(
    FIXTURE_IDS.includes(fixtureId),
    `${fixtureId} is not declared in FIXTURE_OPERATIONS`
  );
}

/* Fixture ids are harness-internal labels, not meant to double as login
 * usernames -- several exceed admin_users.username's 32-character limit
 * (e.g. "recovery-target-user-supersession"). A short deterministic hash
 * trivially satisfies every constraint added by migration 006: lowercase
 * alphanumeric only, so there is no doubled separator to violate, no
 * reserved word can match, and it is unique per distinct fixture id. */
export function deriveFixtureUsername(fixtureId) {
  return `u${createHash("sha256").update(fixtureId).digest("hex").slice(0, 20)}`;
}

export function createFixtureRegistry() {
  const byId = new Map();
  return Object.freeze({
    set(fixtureId, record) {
      byId.set(fixtureId, Object.freeze({ ...record }));
    },
    get(fixtureId) {
      const record = byId.get(fixtureId);
      assert.ok(record, `fixture ${fixtureId} was not created before use`);
      return record;
    },
    has(fixtureId) {
      return byId.has(fixtureId);
    },
    ids() {
      return [...byId.keys()];
    },
  });
}

/*
 * Creates exactly one fixture as exactly one statement/round-trip against the
 * verified application-role client, matching FIXTURE_OPERATIONS[].opsEach.
 * setup-pending-user uses one data-modifying CTE to create both the user and
 * its pending token atomically; every other fixture is one admin_users INSERT.
 */
export async function createFixture(
  client,
  fixtureId,
  {
    authConfig,
    now = () => new Date(),
    hashPassword,
    assertCanStart = () => {},
  }
) {
  assert.equal(typeof hashPassword, "function");
  assertKnownFixtureId(fixtureId);
  const label = createFixtureLabel("fixture", randomUUID);
  const username = deriveFixtureUsername(fixtureId);
  const email = `${username}@sec2-runner.invalid`;
  const name = `SEC2 Runner Fixture (${fixtureId})`;
  const id = randomUUID();
  const profile = FIXTURE_PROFILES[fixtureId] ?? {};
  const role = profile.role ?? "staff";

  if (profile.pending) {
    assertCanStart();
    const rawToken = createOpaqueToken();
    const tokenId = randomUUID();
    const expiresAt = new Date(
      now().getTime() + authConfig.passwordTokenTtlMilliseconds
    );
    assertCanStart();
    const result = await client.query(
      `WITH created_user AS (
         INSERT INTO admin_users (id, name, email, username, role, password_hash, password_set_at, is_active)
         VALUES ($1, $2, $3, $4, $5, NULL, NULL, true)
         RETURNING id
       )
       INSERT INTO admin_password_tokens (id, user_id, purpose, token_hash, expires_at)
       SELECT $6, created_user.id, 'setup', $7, $8 FROM created_user
       RETURNING user_id`,
      [id, name, email, username, role, tokenId, hashToken(rawToken), expiresAt]
    );
    assertCanStart();
    assert.equal(
      result.rowCount,
      1,
      `${fixtureId}: the atomic setup-token statement must affect exactly one row`
    );
    const record = {
      fixtureId,
      label,
      id,
      username,
      email,
      role,
      tokenId,
      rawToken,
    };
    return Object.freeze(record);
  }

  const isActive = profile.isActive ?? true;
  const knownPassword = `Sec2Fixture-${label}!`;
  assertCanStart();
  const passwordHash = await hashPassword(knownPassword, authConfig.bcryptCost);
  assertCanStart();
  /* password_set_at and deactivated_at are supplied by the database, not by
   * this process. admin_users defaults created_at/updated_at to now() and
   * migration 001's admin_users_timestamps_check requires
   * deactivated_at >= created_at. A JavaScript Date is necessarily captured
   * before the statement is serialised and sent, whereas now() is the
   * transaction timestamp of the statement that arrives afterwards, so a
   * client-generated value is always strictly earlier than created_at and the
   * inactive fixture could never satisfy the check. Using now() for both makes
   * every timestamp on the row identical and the check trivially true. Still
   * exactly one INSERT, so the FIXTURE_OPERATIONS opsEach=1 cost contract is
   * unchanged. */
  const result = await client.query(
    `INSERT INTO admin_users
      (id, name, email, username, role, password_hash, password_set_at, is_active, deactivated_at)
     VALUES ($1, $2, $3, $4, $5, $6, now(), $7, CASE WHEN $7 THEN NULL ELSE now() END)`,
    [id, name, email, username, role, passwordHash, isActive]
  );
  assertCanStart();
  assert.equal(
    result.rowCount,
    1,
    `${fixtureId}: fixture creation must be exactly one INSERT`
  );
  return Object.freeze({
    fixtureId,
    label,
    id,
    username,
    email,
    role,
    knownPassword,
  });
}

export async function createAllFixtures(
  client,
  { authConfig, now, hashPassword, assertCanStart } = {}
) {
  const registry = createFixtureRegistry();
  for (const fixtureId of FIXTURE_IDS) {
    registry.set(
      fixtureId,
      await createFixture(client, fixtureId, {
        authConfig,
        now,
        hashPassword,
        assertCanStart,
      })
    );
  }
  return registry;
}

/* Baseline capture and cleanup, composed from the existing SEC2-B/B1 harness.
 * assertCertifiedBaseline (invoked inside buildCleanupPlan) validates the
 * shape of `ledger`/`ownership`/`acls` only as non-null objects -- their
 * internal fields are C2A's own evidence choice, not a re-specification of
 * SEC2-B1's contract. */
export async function captureBaseline(migratorClient) {
  const categoryColumns =
    BASELINE_CATEGORY_COLUMNS.map(quoteIdentifier).join(", ");
  const categories = await migratorClient.query(
    `SELECT ${categoryColumns} FROM ${qualified("catalog_categories")} ORDER BY display_order`
  );

  const rowCounts = {};
  for (const table of APPLICATION_TABLES) {
    const result = await migratorClient.query(
      `SELECT count(*)::integer AS count FROM ${qualified(table)}`
    );
    rowCounts[table] = result.rows[0].count;
  }

  const ledger = await migratorClient.query(
    `SELECT count(*)::integer AS count FROM public.${MIGRATIONS_TABLE}`
  );
  const ownership = await migratorClient.query(
    `SELECT relation.relname AS table_name, owner.rolname AS owner
     FROM pg_class relation
     JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
     JOIN pg_roles owner ON owner.oid = relation.relowner
     WHERE namespace.nspname = 'public' AND relation.relname = ANY($1::text[])`,
    [APPLICATION_TABLES]
  );
  /* Ordered at the source so the capture does not depend on plan stability,
   * and sorted again on the way into the fingerprint below so the
   * representation is deterministic even if the catalog ever returned rows in
   * another order. baselineFingerprint canonicalises object keys but preserves
   * array order, so an unordered privilege list would silently make the
   * pre/post cleanup comparison order-sensitive. */
  const acls = await migratorClient.query(
    `SELECT table_name, privilege_type FROM information_schema.role_table_grants
     WHERE grantee = $1 AND table_schema = 'public' AND table_name = ANY($2::text[])
     ORDER BY table_name, privilege_type`,
    [APP_ROLE, APPLICATION_TABLES]
  );

  const sequences = {};
  const sequenceInventory = certifyOwnedSequenceInventory({
    sql: OWNED_SEQUENCE_INVENTORY_SQL,
    rows: (await migratorClient.query(OWNED_SEQUENCE_INVENTORY_SQL)).rows,
  });
  assert.deepEqual(
    [...sequenceInventory.sequences],
    [...OWNED_SEQUENCE_NAMES].sort()
  );
  for (const sequenceName of OWNED_SEQUENCE_NAMES) {
    const snapshot = await migratorClient.query(
      sequenceSnapshotSql(sequenceName)
    );
    sequences[sequenceName] = {
      last_value: snapshot.rows[0].last_value,
      is_called: snapshot.rows[0].is_called,
    };
  }

  return {
    categories: categories.rows,
    rowCounts,
    ledger: { migrationCount: ledger.rows[0].count },
    ownership: Object.fromEntries(
      ownership.rows.map((row) => [row.table_name, row.owner])
    ),
    acls: Object.fromEntries(
      Object.entries(
        acls.rows.reduce((acc, row) => {
          (acc[row.table_name] ??= []).push(row.privilege_type);
          return acc;
        }, {})
      ).map(([table, privileges]) => [table, [...privileges].sort()])
    ),
    sequences,
  };
}

/* Proves both TRUNCATE companions hold no rows. They are PROTECTED_OBJECTS, so
 * captureBaseline never counts them and baseline.rowCounts cannot answer this
 * -- the check has to read the catalog itself, through harness-owned SQL. A
 * non-empty companion fails closed: cleanup never truncates it, never deletes
 * its contents and never restores them; the caller rolls back and the state is
 * preserved for inspection. */
async function assertCompanionsEmpty(migratorClient, plan, phase) {
  for (const check of plan.companionZeroRowChecks) {
    const result = await migratorClient.query(check.text);
    assert.equal(
      result.rows[0].count,
      0,
      `SEC2 cleanup: protected companion relation ${check.relation} held rows ${phase} TRUNCATE; failing closed without deleting or restoring them`
    );
  }
}

/*
 * Runs SEC2-B1's own 11-step CLEANUP_ORDER, unmodified: capture baseline
 * (already done by the caller before fixtures/scenarios ran) -> begin
 * transaction -> prove the two protected TRUNCATE companions are empty ->
 * truncate -> prove them empty again -> restore categories -> restore
 * sequences -> compare -> commit only on exact match, else rollback and
 * preserve the failed state -> reverify on a fresh connection. This function performs
 * everything except the final fresh-connection reverify, which the
 * composition root does with its own newly opened migrator connection so the
 * "fresh connection" requirement is real, not simulated by reusing this one.
 */
export async function runCleanup({ migratorClient, baseline }) {
  const sequenceInventoryResult = await migratorClient.query(
    OWNED_SEQUENCE_INVENTORY_SQL
  );
  const sequenceInventory = certifyOwnedSequenceInventory({
    sql: OWNED_SEQUENCE_INVENTORY_SQL,
    rows: sequenceInventoryResult.rows,
  });
  const foreignKeyResult = await migratorClient.query(
    FOREIGN_KEY_INVENTORY_SQL
  );
  const foreignKeyInventory = certifyForeignKeyInventory({
    sql: FOREIGN_KEY_INVENTORY_SQL,
    rows: foreignKeyResult.rows,
  });
  const plan = buildCleanupPlan({
    baseline,
    relationInventory: APPLICATION_TABLES,
    foreignKeyInventory,
    sequenceInventory,
  });

  await migratorClient.query("BEGIN");
  try {
    await assertCompanionsEmpty(migratorClient, plan, "before");
    await migratorClient.query(plan.truncateSql);
    await assertCompanionsEmpty(migratorClient, plan, "after");
    for (const statement of plan.restoreCategories) {
      await migratorClient.query(statement.text, statement.values);
    }
    for (const statement of plan.restoreSequences) {
      await migratorClient.query(statement.text, statement.values);
    }
    const postState = await captureBaseline(migratorClient);
    const matches = baselineFingerprint(postState) === plan.baselineFingerprint;
    if (!matches) {
      throw new Error(
        "SEC2 cleanup: post-cleanup state did not match the certified baseline; rolled back and preserved the failed state for inspection"
      );
    }
    await migratorClient.query("COMMIT");
  } catch (error) {
    await migratorClient.query("ROLLBACK").catch(() => {});
    throw error;
  }
  return plan;
}

export { OWNED_SEQUENCE_ALLOWLIST };
