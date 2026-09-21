import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";

import { INTERNAL_RELATIONS, TABLE_GRANTS } from "./schemaBootstrap.js";
import { installNoOutboundGuards } from "./testEnvironment.js";
import {
  COVERAGE_MANIFEST,
  PERMISSION_MANIFEST,
  SEC2_LIMITS,
} from "./sec2Manifest.js";
import { VIEW_RELATIONS } from "./schemaBootstrap.js";
import {
  APPLICATION_TABLES,
  BASELINE_CATEGORY_COLUMNS,
  BASELINE_CATEGORY_NAMES,
  CLEANUP_ORDER,
  FOREIGN_KEY_INVENTORY_SQL,
  OWNED_SEQUENCE_INVENTORY_SQL,
  OWNED_SEQUENCE_NAMES,
  PROTECTED_OBJECTS,
  TRUNCATABLE_TABLES,
  TRUNCATE_COMPANION_RELATIONS,
  TRUNCATE_RELATIONS,
  assertBaselineRestored,
  buildCleanupPlan,
  certifyForeignKeyInventory,
  certifyOwnedSequenceInventory,
  createBoundedCounter,
  createFixtureLabel,
  createSideEffectTracker,
  runSec2Offline,
} from "./sec2Harness.js";

const category = (name, index) =>
  Object.fromEntries(
    BASELINE_CATEGORY_COLUMNS.map((column) => [
      column,
      {
        id: `00000000-0000-4000-8000-00000000000${index}`,
        name,
        normalized_name: name.toLowerCase(),
        parent_id: null,
        display_order: index,
        is_active: true,
        archived_at: null,
        archived_by_user_id: null,
        version: 1,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        created_by_user_id: null,
        updated_by_user_id: null,
        image_id: null,
      }[column],
    ])
  );

const baseline = () => ({
  categories: BASELINE_CATEGORY_NAMES.map(category),
  rowCounts: Object.fromEntries(
    APPLICATION_TABLES.map((table) => [
      table,
      table === "catalog_categories" ? 5 : 0,
    ])
  ),
  ledger: { migrations: 26, fingerprint: "synthetic" },
  ownership: { fingerprint: "synthetic" },
  acls: { fingerprint: "synthetic" },
  sequences: {
    orders_order_number_seq: { last_value: "1", is_called: false },
  },
});

/* Synthetic catalog results. No database is contacted anywhere in this suite.
 *
 * These rows mirror what the real public schema reports after migrations
 * 001-027, not a convenient subset. Both sequences are present because
 * OWNED_SEQUENCE_INVENTORY_SQL is deliberately unfiltered and pgmigrations.id
 * is SERIAL, so pgmigrations_id_seq always appears with pgmigrations as its
 * owner -- a fixture that omitted it would describe a catalog state that cannot
 * occur. */
const sequenceRows = (overrides = []) => [
  {
    sequence_name: "orders_order_number_seq",
    owner_table: "orders",
    owner_column: "order_number",
  },
  {
    sequence_name: "pgmigrations_id_seq",
    owner_table: "pgmigrations",
    owner_column: "id",
  },
  ...overrides,
];

/* The four real foreign keys the migration-020 retained relations still hold
 * into truncated application tables. 012 creates product_set_components with
 * three inline REFERENCES clauses, which PostgreSQL auto-names
 * <table>_<column>_fkey; 020 renames the table to
 * migration_020_legacy_product_set_components, and a table rename does not
 * rename its constraints, so the constraint names keep the original prefix
 * while conrelid follows the renamed relation. 020 also creates
 * migration_020_custom_set_legacy_state with product_id REFERENCES
 * catalog_products. None of the four is dropped by 020-026. */
const foreignKeyRows = (overrides = []) => [
  {
    constraint_name: "order_items_order_id_fkey",
    referencing_table: "order_items",
    referenced_table: "orders",
  },
  {
    constraint_name: "catalog_products_category_id_fkey",
    referencing_table: "catalog_products",
    referenced_table: "catalog_categories",
  },
  {
    constraint_name: "product_set_components_set_product_id_fkey",
    referencing_table: "migration_020_legacy_product_set_components",
    referenced_table: "catalog_products",
  },
  {
    constraint_name: "product_set_components_component_sku_fkey",
    referencing_table: "migration_020_legacy_product_set_components",
    referenced_table: "catalog_skus",
  },
  {
    constraint_name: "product_set_components_created_by_user_id_fkey",
    referencing_table: "migration_020_legacy_product_set_components",
    referenced_table: "admin_users",
  },
  {
    constraint_name: "migration_020_custom_set_legacy_state_product_id_fkey",
    referencing_table: "migration_020_custom_set_legacy_state",
    referenced_table: "catalog_products",
  },
  ...overrides,
];

const certifiedSequences = (rows = sequenceRows()) =>
  certifyOwnedSequenceInventory({ sql: OWNED_SEQUENCE_INVENTORY_SQL, rows });

const certifiedForeignKeys = (rows = foreignKeyRows()) =>
  certifyForeignKeyInventory({ sql: FOREIGN_KEY_INVENTORY_SQL, rows });

const plan = (overrides = {}) =>
  buildCleanupPlan({
    baseline: baseline(),
    relationInventory: APPLICATION_TABLES,
    foreignKeyInventory: certifiedForeignKeys(),
    sequenceInventory: certifiedSequences(),
    ...overrides,
  });

test("Sec2Offline validates complete manifests without live boundaries", () => {
  const result = runSec2Offline();
  assert.deepEqual(result, {
    applicationTables: Object.keys(TABLE_GRANTS).length,
    protectedObjects: 4,
    ownedSequences: 1,
    permissionFamilies: PERMISSION_MANIFEST.length,
    coverageItems: COVERAGE_MANIFEST.length,
    limits: SEC2_LIMITS,
  });
  assert.ok(
    PERMISSION_MANIFEST.every(
      ({ ownerApprovedPolicy }) => ownerApprovedPolicy === null
    )
  );
  assert.ok(
    PERMISSION_MANIFEST.every(
      ({ runtimeObservation }) => runtimeObservation === null
    )
  );
  assert.ok(
    PERMISSION_MANIFEST.every(
      ({ finalExpectedBehavior }) => finalExpectedBehavior === null
    )
  );
  assert.ok(
    PERMISSION_MANIFEST.every(({ status }) => status === "policy-blocked")
  );
});

test("fixed counters reject every attempt to exceed SEC2 ceilings", () => {
  const ceilings = [
    SEC2_LIMITS.maxConcurrentHttpRequests,
    SEC2_LIMITS.maxAuthOrRecoveryAttemptsPerScenario,
    SEC2_LIMITS.maxAuthOrRecoveryAttemptsTotal,
    SEC2_LIMITS.maxConcurrentWebSocketConnections,
    SEC2_LIMITS.maxWebSocketConnectionsTotal,
    SEC2_LIMITS.timingWarmupsPerCohort,
    SEC2_LIMITS.timingSamplesPerCohort,
    SEC2_LIMITS.timingComparisonDurationMs,
    SEC2_LIMITS.timingTotalDurationMs,
    SEC2_LIMITS.requestTimeoutMs,
    SEC2_LIMITS.concurrencyBatchTimeoutMs,
    SEC2_LIMITS.sec2OfflineDurationMs,
    SEC2_LIMITS.sec2AuthLiveDurationMs,
    SEC2_LIMITS.sec2PermissionsLiveDurationMs,
    SEC2_LIMITS.sec2RealtimeLiveDurationMs,
    SEC2_LIMITS.sec2TotalDurationMs,
  ];
  for (const maximum of ceilings) {
    const counter = createBoundedCounter(maximum, "synthetic");
    assert.equal(counter.take(maximum), maximum);
    assert.throws(() => counter.take(), /limit exceeded/u);
  }
});

test("SEC2 offline outbound guard blocks even the isolated database", () => {
  const delegated = () => assert.fail("outbound call was delegated");
  const modules = {
    globalObject: { fetch: delegated },
    httpModule: { request: delegated, get: delegated },
    httpsModule: { request: delegated, get: delegated },
    netModule: { connect: delegated, createConnection: delegated },
    tlsModule: { connect: delegated },
    dnsModule: { lookup: delegated, promises: { lookup: delegated } },
    http2Module: { connect: delegated },
    dgramModule: { createSocket: delegated },
    childProcessModule: {
      exec: delegated,
      execFile: delegated,
      execFileSync: delegated,
      execSync: delegated,
      fork: delegated,
      spawn: delegated,
      spawnSync: delegated,
    },
    workerThreadsModule: { Worker: delegated },
  };
  const restore = installNoOutboundGuards(modules);
  try {
    assert.throws(() => modules.globalObject.fetch("https://example.com"));
    assert.throws(() =>
      modules.netModule.connect({ host: "127.0.0.1", port: 55432 })
    );
    assert.throws(() => modules.dnsModule.lookup("127.0.0.1"));
    assert.throws(() => modules.http2Module.connect("https://example.com"));
    assert.throws(() => modules.dgramModule.createSocket("udp4"));
    for (const method of Object.keys(modules.childProcessModule)) {
      assert.throws(() => modules.childProcessModule[method]("cmd"));
    }
    assert.throws(() => new modules.workerThreadsModule.Worker("x.js"));
  } finally {
    restore();
  }
});

test("the real node:net module fails closed against the isolated target", () => {
  const restore = installNoOutboundGuards();
  try {
    assert.throws(
      () => net.connect({ host: "127.0.0.1", port: 55432 }),
      /blocked an external request/u
    );
    assert.throws(
      () => net.createConnection({ host: "127.0.0.1", port: 55432 }),
      /blocked an external request/u
    );
  } finally {
    restore();
  }
  assert.equal(typeof net.connect, "function");
});

test("fixture labels and denied-side-effect tracking are fail closed", () => {
  const label = createFixtureLabel(
    "auth",
    () => "12345678-1234-4123-8123-123456789abc"
  );
  assert.equal(label, "sec2:auth:12345678-1234-4123-8123-123456789abc");
  assert.throws(() => createFixtureLabel("BAD"));
  const tracker = createSideEffectTracker();
  tracker.assertNone();
  tracker.record("audit", label);
  assert.throws(() => tracker.assertNone(), /side effect/u);
  assert.deepEqual(tracker.snapshot(), [
    { type: "audit", fixtureLabel: label },
  ]);
  assert.throws(
    () => tracker.record("external", label),
    /unknown side effect/u
  );
});

test("cleanup uses the exact SEC1 allowlist, RESTRICT, and parameterized baseline restore", () => {
  const certifiedBaseline = baseline();
  const cleanup = plan({ baseline: certifiedBaseline });
  assert.match(cleanup.truncateSql, /^TRUNCATE TABLE /u);
  assert.match(cleanup.truncateSql, / RESTART IDENTITY RESTRICT$/u);
  assert.doesNotMatch(cleanup.truncateSql, /CASCADE/iu);

  /* The truncate list is the truncatable application tables plus exactly the
   * two reviewed zero-row companions -- never the view, never the ledger. */
  const truncated = [
    ...cleanup.truncateSql.matchAll(/public."([a-z0-9_]+)"/gu),
  ].map(([, name]) => name);
  assert.deepEqual(truncated, [...TRUNCATE_RELATIONS]);
  assert.deepEqual(
    [...TRUNCATABLE_TABLES].sort(),
    APPLICATION_TABLES.filter(
      (relation) => !VIEW_RELATIONS.includes(relation)
    ).sort()
  );
  for (const view of VIEW_RELATIONS) {
    assert.ok(
      APPLICATION_TABLES.includes(view),
      `${view} must keep its application grant`
    );
    assert.ok(
      !truncated.includes(view),
      `${view} is a view and must never be truncated`
    );
  }
  for (const protectedObject of PROTECTED_OBJECTS) {
    assert.equal(
      truncated.includes(protectedObject),
      TRUNCATE_COMPANION_RELATIONS.includes(protectedObject),
      `${protectedObject} presence in TRUNCATE must match the reviewed companion set`
    );
  }
  assert.ok(!truncated.includes("pgmigrations"));
  assert.ok(!truncated.includes("pgmigrations_id_seq"));

  /* Companions are truncated, but never captured and never restored. */
  for (const companion of TRUNCATE_COMPANION_RELATIONS) {
    assert.ok(!Object.hasOwn(certifiedBaseline.rowCounts, companion));
    assert.ok(
      !cleanup.restoreSequences.some(({ sequence }) => sequence === companion)
    );
  }
  assert.deepEqual(
    cleanup.companionZeroRowChecks.map(({ relation }) => relation),
    [...TRUNCATE_COMPANION_RELATIONS]
  );
  assert.equal(cleanup.verification.proveCompanionsEmptyBeforeTruncate, true);
  assert.equal(cleanup.verification.proveCompanionsEmptyAfterTruncate, true);
  assert.deepEqual(PROTECTED_OBJECTS, [
    ...INTERNAL_RELATIONS,
    "pgmigrations_id_seq",
  ]);
  assert.equal(cleanup.restoreCategories.length, 5);
  assert.ok(
    cleanup.restoreCategories.every(({ text }) =>
      /VALUES \(\$1, \$2,/u.test(text)
    )
  );
  assert.deepEqual(
    cleanup.restoreCategories.map(({ values }) => values[0]),
    certifiedBaseline.categories.map(({ id }) => id)
  );
  assert.equal(cleanup.verification.commitOnlyAfterExactMatch, true);
  assert.equal(cleanup.verification.verifyAgainOnNewConnection, true);
  assert.equal(cleanup.onUnsafeCleanup, "ROLLBACK_AND_PRESERVE_FAILED_STATE");
  assert.doesNotThrow(() =>
    assertBaselineRestored(
      certifiedBaseline,
      structuredClone(certifiedBaseline)
    )
  );
  const mismatched = structuredClone(certifiedBaseline);
  mismatched.acls.fingerprint = "changed";
  assert.throws(
    () => assertBaselineRestored(certifiedBaseline, mismatched),
    /differs from the certified baseline/u
  );
});

test("cleanup restores every owned sequence exactly, after truncate and before comparison", () => {
  const cleanup = plan();
  assert.deepEqual(
    cleanup.restoreSequences.map(({ sequence }) => sequence),
    [...OWNED_SEQUENCE_NAMES]
  );
  const [orderNumber] = cleanup.restoreSequences;
  assert.equal(
    orderNumber.text,
    "SELECT pg_catalog.setval($1::regclass, $2::bigint, $3::boolean)"
  );
  assert.deepEqual(orderNumber.values, [
    'public."orders_order_number_seq"',
    "1",
    false,
  ]);
  assert.equal(typeof orderNumber.values[1], "string");
  assert.match(orderNumber.snapshotSql, /last_value::text AS last_value/u);
  assert.match(orderNumber.snapshotSql, /is_called/u);

  assert.deepEqual(cleanup.order, CLEANUP_ORDER);
  const step = (name) => cleanup.order.indexOf(name);
  assert.ok(
    step("begin-cleanup-transaction") <
      step("prove-truncate-companions-empty-before-truncate"),
    "the companion proof runs inside the cleanup transaction"
  );
  assert.ok(
    step("prove-truncate-companions-empty-before-truncate") <
      step("truncate-application-tables-restart-identity-restrict"),
    "a non-empty companion must be discovered before anything is truncated"
  );
  assert.ok(
    step("truncate-application-tables-restart-identity-restrict") <
      step("prove-truncate-companions-empty-after-truncate")
  );
  assert.ok(
    step("prove-truncate-companions-empty-after-truncate") <
      step("compare-data-categories-sequences-ledger-ownership-acl"),
    "the post-truncate proof precedes the comparison and the commit"
  );
  assert.ok(
    step("truncate-application-tables-restart-identity-restrict") <
      step("restore-migration-owned-category-rows")
  );
  assert.ok(
    step("restore-migration-owned-category-rows") <
      step("restore-certified-owned-sequences")
  );
  assert.ok(
    step("restore-certified-owned-sequences") <
      step("compare-data-categories-sequences-ledger-ownership-acl")
  );
  assert.ok(
    step("compare-data-categories-sequences-ledger-ownership-acl") <
      step("commit-only-on-exact-match")
  );
  assert.ok(
    step("commit-only-on-exact-match") <
      step("reverify-from-fresh-connection-before-shutdown")
  );

  for (const { sequence, values } of cleanup.restoreSequences) {
    assert.notEqual(sequence, "pgmigrations_id_seq");
    assert.doesNotMatch(values[0], /pgmigrations/u);
  }
});

test("sequence baselines must be exact bigint/is_called records", () => {
  const scalar = baseline();
  scalar.sequences.orders_order_number_seq = 1;
  assert.throws(
    () => plan({ baseline: scalar }),
    /must be a \{last_value, is_called\} record/u
  );

  const numeric = baseline();
  numeric.sequences.orders_order_number_seq = {
    last_value: 1,
    is_called: false,
  };
  assert.throws(() => plan({ baseline: numeric }), /must be a string/u);

  const unsafe = baseline();
  unsafe.sequences.orders_order_number_seq = {
    last_value: "9223372036854775808",
    is_called: false,
  };
  assert.throws(() => plan({ baseline: unsafe }), /exceeds bigint range/u);

  const malformed = baseline();
  malformed.sequences.orders_order_number_seq = {
    last_value: "01",
    is_called: false,
  };
  assert.throws(() => plan({ baseline: malformed }), /is not canonical/u);

  const extraField = baseline();
  extraField.sequences.orders_order_number_seq = {
    last_value: "1",
    is_called: false,
    log_cnt: 32,
  };
  assert.throws(() => plan({ baseline: extraField }), /unexpected fields/u);

  const missing = baseline();
  missing.sequences = {};
  assert.throws(
    () => plan({ baseline: missing }),
    /must cover exactly the allowlisted owned sequences/u
  );

  const unexpected = baseline();
  unexpected.sequences.pgmigrations_id_seq = {
    last_value: "27",
    is_called: true,
  };
  assert.throws(
    () => plan({ baseline: unexpected }),
    /must cover exactly the allowlisted owned sequences/u
  );

  const nonBoolean = baseline();
  nonBoolean.sequences.orders_order_number_seq = {
    last_value: "1",
    is_called: "false",
  };
  assert.throws(() => plan({ baseline: nonBoolean }), /must be a boolean/u);
});

test("owned-sequence completeness is established from the catalog", () => {
  assert.deepEqual(certifiedSequences().sequences, [...OWNED_SEQUENCE_NAMES]);

  assert.throws(
    () =>
      certifiedSequences([
        {
          sequence_name: "pgmigrations_id_seq",
          owner_table: "pgmigrations",
          owner_column: "id",
        },
      ]),
    /differ from the certified restoration set/u,
    "a missing expected owned sequence must fail closed"
  );

  assert.throws(
    () =>
      certifiedSequences(
        sequenceRows([
          {
            sequence_name: "catalog_products_id_seq",
            owner_table: "catalog_products",
            owner_column: "id",
          },
        ])
      ),
    /differ from the certified restoration set/u,
    "a future identity/serial sequence must fail closed"
  );

  assert.throws(
    () =>
      certifiedSequences([
        {
          sequence_name: "orders_order_number_seq",
          owner_table: "catalog_products",
          owner_column: "id",
        },
      ]),
    /not owned by the expected allowlisted column/u
  );

  /* The real catalog always reports pgmigrations_id_seq, owned by pgmigrations.
   * pgmigrations is never truncated, so that sequence is never reset and must
   * be excluded from the restoration set silently -- not treated as an error.
   * sequenceRows() already contains it, so the default certification above
   * proves the exclusion; this asserts it explicitly. */
  assert.deepEqual(
    certifiedSequences(sequenceRows()).sequences,
    ["orders_order_number_seq"],
    "the ledger's own SERIAL sequence is observed by the unfiltered inventory but excluded by owner"
  );
  assert.ok(
    sequenceRows().some(
      ({ sequence_name }) => sequence_name === "pgmigrations_id_seq"
    ),
    "the fixture must represent the real two-sequence catalog"
  );

  /* The genuine failure: a protected sequence reported as owned by a relation
   * this cleanup actually truncates would be reset by RESTART IDENTITY, so it
   * must still fail closed. */
  assert.throws(
    () =>
      certifiedSequences([
        {
          sequence_name: "orders_order_number_seq",
          owner_table: "orders",
          owner_column: "order_number",
        },
        {
          sequence_name: "pgmigrations_id_seq",
          owner_table: "orders",
          owner_column: "id",
        },
      ]),
    /must never be captured or restored/u,
    "a protected sequence owned by a truncated relation must fail closed"
  );

  assert.throws(
    () =>
      certifiedSequences([
        {
          sequence_name: "orders_order_number_seq",
          owner_table: "orders",
          owner_column: "order_number",
        },
        {
          sequence_name: "pgmigrations_id_seq",
          owner_table: "migration_020_custom_set_legacy_state",
          owner_column: "id",
        },
      ]),
    /must never be captured or restored/u,
    "a protected sequence owned by a TRUNCATE companion must fail closed too"
  );

  assert.throws(
    () => certifiedSequences([{ sequence_name: "orders_order_number_seq" }]),
    /malformed sequence inventory record/u
  );

  assert.throws(
    () =>
      certifyOwnedSequenceInventory({
        sql: `${OWNED_SEQUENCE_INVENTORY_SQL} AND sequence_class.relname = 'x'`,
        rows: sequenceRows(),
      }),
    /not produced by the harness-owned unfiltered query/u
  );
});

test("foreign-key completeness is established from the catalog, not a caller array", () => {
  assert.ok(certifiedForeignKeys().constraints.length >= 2);

  assert.throws(
    () => certifiedForeignKeys([]),
    /non-empty certified foreign-key inventory/u
  );

  assert.throws(
    () =>
      certifiedForeignKeys(
        foreignKeyRows([
          {
            constraint_name: "outside_orders_fkey",
            referencing_table: "some_unreviewed_table",
            referenced_table: "orders",
          },
        ])
      ),
    /crosses the cleanup truncation boundary/u,
    "an outside relation referencing a truncated relation must fail closed"
  );

  assert.throws(
    () =>
      certifiedForeignKeys(
        foreignKeyRows([
          {
            constraint_name: "orders_outside_fkey",
            referencing_table: "orders",
            referenced_table: "some_unreviewed_table",
          },
        ])
      ),
    /crosses the cleanup truncation boundary/u
  );

  assert.throws(
    () => certifiedForeignKeys([{ constraint_name: "broken" }]),
    /malformed foreign-key inventory record/u
  );

  assert.throws(
    () =>
      certifyForeignKeyInventory({
        sql: "SELECT 1",
        rows: foreignKeyRows(),
      }),
    /not produced by the harness-owned unfiltered query/u
  );

  /* Both ends outside the truncation boundary: skipped, and an inventory that
   * yields nothing at all means it was narrowed before the harness saw it. */
  assert.throws(
    () =>
      certifiedForeignKeys([
        {
          constraint_name: "unreviewed_pair_fkey",
          referencing_table: "some_unreviewed_table",
          referenced_table: "another_unreviewed_table",
        },
      ]),
    /the inventory was filtered/u
  );

  /* The four real migration-020 companion -> application foreign keys certify,
   * because both ends are named in the same TRUNCATE statement. */
  const certified = certifiedForeignKeys().constraints;
  for (const companion of TRUNCATE_COMPANION_RELATIONS) {
    assert.ok(
      certified.some(({ referencingTable }) => referencingTable === companion),
      `${companion} must appear as a certified referencing relation`
    );
  }
  assert.deepEqual(
    certified
      .filter(({ referencingTable }) =>
        TRUNCATE_COMPANION_RELATIONS.includes(referencingTable)
      )
      .map(({ constraintName }) => constraintName)
      .sort(),
    [
      "migration_020_custom_set_legacy_state_product_id_fkey",
      "product_set_components_component_sku_fkey",
      "product_set_components_created_by_user_id_fkey",
      "product_set_components_set_product_id_fkey",
    ]
  );

  /* The RESTRICT safety proof: for every certified foreign key whose referenced
   * relation is truncated, the referencing relation is named in the same
   * TRUNCATE statement. PostgreSQL would refuse otherwise. */
  const truncateList = [...TRUNCATE_RELATIONS];
  for (const {
    constraintName,
    referencingTable,
    referencedTable,
  } of certified) {
    if (!truncateList.includes(referencedTable)) continue;
    assert.ok(
      truncateList.includes(referencingTable),
      `${constraintName}: ${referencingTable} references truncated ${referencedTable} but is not truncated in the same statement`
    );
  }
});

test("cleanup planning rejects uncertified inventories and altered baselines", () => {
  assert.throws(
    () => plan({ relationInventory: APPLICATION_TABLES.slice(1) }),
    /exactly match/u
  );

  const changed = baseline();
  changed.categories.pop();
  assert.throws(() => plan({ baseline: changed }), /five baseline categories/u);

  assert.throws(
    () =>
      plan({
        foreignKeyInventory: [
          { referencingTable: "orders", referencedTable: "orders" },
        ],
      }),
    /must come from the harness-owned certification path/u
  );

  assert.throws(
    () => plan({ sequenceInventory: { sequences: OWNED_SEQUENCE_NAMES } }),
    /must come from the harness-owned certification path/u
  );
});
