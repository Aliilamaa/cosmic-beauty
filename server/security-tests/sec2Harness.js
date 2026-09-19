import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import {
  INTERNAL_RELATIONS,
  MIGRATIONS_TABLE,
  SEQUENCES,
  TABLE_GRANTS,
  VIEW_RELATIONS,
} from "./schemaBootstrap.js";
import { installNoOutboundGuards } from "./testEnvironment.js";
import {
  COVERAGE_MANIFEST,
  PERMISSION_MANIFEST,
  SEC2_LIMITS,
} from "./sec2Manifest.js";

/* The grant and capture surface: every relation the application role holds a
 * table grant on. This is NOT the truncation set -- it includes a view, and it
 * excludes the retained relations that hold foreign keys into it. */
export const APPLICATION_TABLES = Object.freeze(Object.keys(TABLE_GRANTS));

/* Protection means, exactly:
 *   - never captured as restorable application state (absent from the baseline
 *     categories, rowCounts, ownership, ACL and sequence snapshots), and
 *   - never restored (absent from the category and sequence restoration sets).
 *
 * It does NOT mean "never named in any statement". The two migration-020
 * retained relations in TRUNCATE_COMPANION_RELATIONS below are named in the
 * cleanup TRUNCATE, and only there, because PostgreSQL's RESTRICT refuses to
 * truncate a relation that is referenced by a foreign key from a relation
 * outside the same statement -- and both of them reference catalog_products,
 * catalog_skus and admin_users. They may participate solely because cleanup
 * certifies each of them to hold zero rows immediately before the truncate and
 * again immediately after it; their contents are never captured, never
 * restored and never deleted on their behalf.
 *
 * pgmigrations and pgmigrations_id_seq are NOT companions. pgmigrations is
 * never named in the truncate, so the ledger and its sequence are untouched. */
export const PROTECTED_OBJECTS = Object.freeze([
  ...INTERNAL_RELATIONS,
  "pgmigrations_id_seq",
]);

/* Application relations that are real base tables, so TRUNCATE can name them.
 * product_set_components is a view from migration 020 onward (VIEW_RELATIONS is
 * the single shared declaration, also consumed by Fresh's relkind
 * certification), and truncating a view fails with "is not a table". */
export const TRUNCATABLE_TABLES = Object.freeze(
  APPLICATION_TABLES.filter((relation) => !VIEW_RELATIONS.includes(relation))
);

/* Exactly the two retained relations migration 020 leaves behind holding
 * foreign keys into truncated application tables. Named in TRUNCATE only, and
 * only after the zero-row proof described above. */
export const TRUNCATE_COMPANION_RELATIONS = Object.freeze([
  "migration_020_custom_set_legacy_state",
  "migration_020_legacy_product_set_components",
]);

/* The exact relation list the cleanup TRUNCATE statement names. This is also
 * the foreign-key dependency boundary: RESTRICT is satisfied precisely when no
 * certified foreign key crosses it. */
export const TRUNCATE_RELATIONS = Object.freeze([
  ...TRUNCATABLE_TABLES,
  ...TRUNCATE_COMPANION_RELATIONS,
]);

/* Sequences that TRUNCATE ... RESTART IDENTITY will reset, keyed by the
 * application relation whose column owns them. Ownership is asserted against
 * the live catalog by certifyOwnedSequenceInventory; this allowlist only fixes
 * what the harness is willing to touch. pgmigrations_id_seq is owned by
 * pgmigrations, which is never named in the cleanup TRUNCATE, so it is never
 * reset -- and being listed in PROTECTED_OBJECTS it is never captured or
 * restored either. The unfiltered catalog inventory still reports it, because
 * pgmigrations.id is SERIAL; certifyOwnedSequenceInventory excludes it by
 * owner, not by pretending the catalog does not contain it. */
export const OWNED_SEQUENCE_ALLOWLIST = Object.freeze({
  orders_order_number_seq: Object.freeze({
    ownerTable: "orders",
    ownerColumn: "order_number",
  }),
});
export const OWNED_SEQUENCE_NAMES = Object.freeze(
  Object.keys(OWNED_SEQUENCE_ALLOWLIST)
);

export const BASELINE_CATEGORY_NAMES = Object.freeze([
  "Makeup",
  "Skincare",
  "Haircare",
  "Supplements",
  "Body Care",
]);
export const BASELINE_CATEGORY_COLUMNS = Object.freeze([
  "id",
  "name",
  "normalized_name",
  "parent_id",
  "display_order",
  "is_active",
  "archived_at",
  "archived_by_user_id",
  "version",
  "created_at",
  "updated_at",
  "created_by_user_id",
  "updated_by_user_id",
  "image_id",
]);
const RESTORABLE_CATEGORY_COLUMNS = BASELINE_CATEGORY_COLUMNS.filter(
  (column) => column !== "normalized_name"
);
const SIDE_EFFECT_TYPES = Object.freeze([
  "database",
  "audit",
  "email",
  "notification",
  "websocket",
  "storage",
]);

/* The explicit, caller-owned order the live runner must follow. Exported so a
 * later mode cannot silently reorder restoration and comparison. */
export const CLEANUP_ORDER = Object.freeze([
  "capture-certified-baseline-before-mutation",
  "begin-cleanup-transaction",
  "prove-truncate-companions-empty-before-truncate",
  "truncate-application-tables-restart-identity-restrict",
  "prove-truncate-companions-empty-after-truncate",
  "restore-migration-owned-category-rows",
  "restore-certified-owned-sequences",
  "compare-data-categories-sequences-ledger-ownership-acl",
  "commit-only-on-exact-match",
  "otherwise-rollback-and-preserve-failed-state",
  "reverify-from-fresh-connection-before-shutdown",
]);

const MAX_BIGINT = 9223372036854775807n;

/* Only an inventory produced by the harness-owned certification path carries
 * this brand, so buildCleanupPlan cannot consume a caller-assembled array. */
const CERTIFIED = Symbol("sec2-certified-inventory");

const quoteIdentifier = (identifier) => {
  assert.match(identifier, /^[a-z][a-z0-9_]*$/u);
  return `"${identifier}"`;
};

const qualified = (relation) => `public.${quoteIdentifier(relation)}`;

/* Unfiltered public-schema catalog queries. The certification path requires the
 * caller to hand back the exact SQL it ran, which is what proves the inventory
 * was not narrowed by a WHERE clause before the harness ever saw it. */
export const OWNED_SEQUENCE_INVENTORY_SQL = `
  SELECT sequence_class.relname AS sequence_name,
         owner_class.relname AS owner_table,
         owner_attribute.attname AS owner_column
  FROM pg_class AS sequence_class
  JOIN pg_namespace AS sequence_namespace
    ON sequence_namespace.oid = sequence_class.relnamespace
  JOIN pg_depend AS dependency
    ON dependency.classid = 'pg_class'::regclass
   AND dependency.objid = sequence_class.oid
   AND dependency.deptype IN ('a', 'i')
  JOIN pg_class AS owner_class ON owner_class.oid = dependency.refobjid
  JOIN pg_attribute AS owner_attribute
    ON owner_attribute.attrelid = owner_class.oid
   AND owner_attribute.attnum = dependency.refobjsubid
  WHERE sequence_class.relkind = 'S'
    AND sequence_namespace.nspname = 'public'
  ORDER BY sequence_name
`;

export const FOREIGN_KEY_INVENTORY_SQL = `
  SELECT foreign_key.conname AS constraint_name,
         referencing.relname AS referencing_table,
         referenced.relname AS referenced_table
  FROM pg_constraint AS foreign_key
  JOIN pg_class AS referencing ON referencing.oid = foreign_key.conrelid
  JOIN pg_class AS referenced ON referenced.oid = foreign_key.confrelid
  JOIN pg_namespace AS referencing_namespace
    ON referencing_namespace.oid = referencing.relnamespace
  JOIN pg_namespace AS referenced_namespace
    ON referenced_namespace.oid = referenced.relnamespace
  WHERE foreign_key.contype = 'f'
    AND referencing_namespace.nspname = 'public'
    AND referenced_namespace.nspname = 'public'
  ORDER BY constraint_name
`;

/* Harness-owned zero-row probe for a TRUNCATE companion. The companions are
 * deliberately absent from the captured baseline -- they are protected, so they
 * are not restorable application state and captureBaseline never counts them --
 * which is exactly why their emptiness has to be proven explicitly here rather
 * than read out of baseline.rowCounts. */
export const companionCountSql = (relation) => {
  assert.ok(
    TRUNCATE_COMPANION_RELATIONS.includes(relation),
    `${relation} is not a TRUNCATE companion relation`
  );
  return `SELECT count(*)::integer AS count FROM ${qualified(relation)}`;
};

export const sequenceSnapshotSql = (sequenceName) => {
  assert.ok(
    Object.hasOwn(OWNED_SEQUENCE_ALLOWLIST, sequenceName),
    `${sequenceName} is not an allowlisted owned sequence`
  );
  return `SELECT last_value::text AS last_value, is_called FROM ${qualified(sequenceName)}`;
};

const assertCanonicalBigint = (value, description) => {
  assert.equal(typeof value, "string", `${description} must be a string`);
  assert.match(value, /^(0|[1-9][0-9]*)$/u, `${description} is not canonical`);
  assert.ok(BigInt(value) <= MAX_BIGINT, `${description} exceeds bigint range`);
  return value;
};

const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
};

export const baselineFingerprint = (baseline) =>
  createHash("sha256")
    .update(JSON.stringify(canonicalize(baseline)))
    .digest("hex");

export const assertBaselineRestored = (expected, actual) =>
  assert.equal(
    baselineFingerprint(actual),
    assertCertifiedBaseline(expected),
    "post-cleanup data, ledger, ownership, ACL, or sequence state differs from the certified baseline"
  );

export const createFixtureLabel = (kind, makeId = randomUUID) => {
  assert.match(kind, /^[a-z][a-z0-9-]{1,31}$/u);
  const id = makeId();
  assert.match(
    id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
  );
  return `sec2:${kind}:${id}`;
};

export const createSideEffectTracker = () => {
  const events = [];
  return Object.freeze({
    record(type, fixtureLabel) {
      assert.ok(
        SIDE_EFFECT_TYPES.includes(type),
        `unknown side effect ${type}`
      );
      assert.match(fixtureLabel, /^sec2:[a-z][a-z0-9-]{1,31}:[0-9a-f-]{36}$/iu);
      events.push(Object.freeze({ type, fixtureLabel }));
    },
    snapshot: () => Object.freeze(events.slice()),
    assertNone: () =>
      assert.equal(events.length, 0, "denied action created a side effect"),
  });
};

export const createBoundedCounter = (maximum, name) => {
  assert.ok(Number.isSafeInteger(maximum) && maximum > 0);
  let used = 0;
  return Object.freeze({
    take(amount = 1) {
      assert.ok(Number.isSafeInteger(amount) && amount > 0);
      assert.ok(used + amount <= maximum, `${name} limit exceeded`);
      used += amount;
      return used;
    },
    get used() {
      return used;
    },
    maximum,
  });
};

const assertExactRelationInventory = (relationInventory) => {
  assert.deepEqual(
    [...new Set(relationInventory)].sort(),
    [...APPLICATION_TABLES].sort(),
    "cleanup relation inventory must exactly match the reviewed SEC1 application manifest"
  );
};

const assertUnfiltered = (sql, expectedSql, description) =>
  assert.equal(
    String(sql).replaceAll(/\s+/gu, " ").trim(),
    expectedSql.replaceAll(/\s+/gu, " ").trim(),
    `${description} was not produced by the harness-owned unfiltered query`
  );

/* Establishes owned-sequence completeness from the catalog rather than by
 * filtering SEC1's SEQUENCES list against PROTECTED_OBJECTS, which proves
 * nothing about ownership. A future identity/serial/owned sequence appears here
 * as an unknown owned sequence and fails closed. */
export const certifyOwnedSequenceInventory = ({ sql, rows }) => {
  assertUnfiltered(sql, OWNED_SEQUENCE_INVENTORY_SQL, "sequence inventory");
  assert.ok(Array.isArray(rows), "sequence inventory rows are required");

  const ownedByTruncated = new Map();
  for (const row of rows) {
    assert.ok(
      row &&
        typeof row.sequence_name === "string" &&
        typeof row.owner_table === "string" &&
        typeof row.owner_column === "string",
      "malformed sequence inventory record"
    );
    /* Exclude by owner first. The inventory is deliberately unfiltered, so it
     * always reports pgmigrations_id_seq (pgmigrations.id is SERIAL) even
     * though pgmigrations is never truncated and its sequence is therefore
     * never reset. Only a sequence owned by a relation this cleanup actually
     * truncates can be reset, so only those are candidates for restoration --
     * and only those need to be tested against PROTECTED_OBJECTS. A protected
     * sequence reported as owned by a truncated relation still fails closed
     * below, which is the case that would matter. */
    if (!TRUNCATE_RELATIONS.includes(row.owner_table)) continue;
    assert.equal(
      PROTECTED_OBJECTS.includes(row.sequence_name),
      false,
      `protected sequence ${row.sequence_name} must never be captured or restored`
    );
    assert.equal(
      ownedByTruncated.has(row.sequence_name),
      false,
      `sequence ${row.sequence_name} is owned by more than one column`
    );
    ownedByTruncated.set(row.sequence_name, {
      ownerTable: row.owner_table,
      ownerColumn: row.owner_column,
    });
  }

  assert.deepEqual(
    [...ownedByTruncated.keys()].sort(),
    [...OWNED_SEQUENCE_NAMES].sort(),
    "catalog-owned sequences differ from the certified restoration set"
  );
  for (const [name, owner] of ownedByTruncated) {
    assert.deepEqual(
      owner,
      OWNED_SEQUENCE_ALLOWLIST[name],
      `sequence ${name} is not owned by the expected allowlisted column`
    );
  }

  /* SEC1 declared these sequences; any that is not protected must be accounted
   * for as either owned-by-a-truncated-relation or explicitly unaffected. */
  for (const declared of SEQUENCES) {
    assert.ok(
      PROTECTED_OBJECTS.includes(declared) || ownedByTruncated.has(declared),
      `SEC1 sequence ${declared} is neither protected nor certified for restoration`
    );
  }

  return Object.freeze({
    [CERTIFIED]: "owned-sequences",
    sequences: Object.freeze([...OWNED_SEQUENCE_NAMES].sort()),
  });
};

/* Establishes dependency completeness from the catalog. RESTRICT would fail
 * closed at the database anyway; this proves the plan, not just the engine.
 *
 * The boundary is TRUNCATE_RELATIONS -- the exact relation list the cleanup
 * TRUNCATE names -- not APPLICATION_TABLES. RESTRICT is satisfied exactly when
 * every foreign key touching a truncated relation has both ends inside that
 * list, so the two migration-020 companions belong inside the boundary rather
 * than being treated as violations of it. Anything still crossing it fails
 * closed, which is what a newly added relation outside the reviewed cleanup
 * model would do. */
export const certifyForeignKeyInventory = ({ sql, rows }) => {
  assertUnfiltered(sql, FOREIGN_KEY_INVENTORY_SQL, "foreign-key inventory");
  assert.ok(
    Array.isArray(rows) && rows.length > 0,
    "a non-empty certified foreign-key inventory is required"
  );

  const relevant = [];
  for (const row of rows) {
    assert.ok(
      row &&
        typeof row.constraint_name === "string" &&
        typeof row.referencing_table === "string" &&
        typeof row.referenced_table === "string",
      "malformed foreign-key inventory record"
    );
    const referencingIsTruncated = TRUNCATE_RELATIONS.includes(
      row.referencing_table
    );
    const referencedIsTruncated = TRUNCATE_RELATIONS.includes(
      row.referenced_table
    );
    if (!referencingIsTruncated && !referencedIsTruncated) continue;
    assert.ok(
      referencingIsTruncated && referencedIsTruncated,
      `${row.constraint_name}: ${row.referencing_table} -> ${row.referenced_table} crosses the cleanup truncation boundary`
    );
    relevant.push(
      Object.freeze({
        constraintName: row.constraint_name,
        referencingTable: row.referencing_table,
        referencedTable: row.referenced_table,
      })
    );
  }

  assert.ok(
    relevant.length > 0,
    "no application foreign keys were reported; the inventory was filtered"
  );
  /* The RESTRICT safety proof, stated over the certified set rather than left
   * to the engine: every relation on either end of a certified foreign key is
   * named in the same TRUNCATE statement. */
  for (const constraint of relevant) {
    assert.ok(
      TRUNCATE_RELATIONS.includes(constraint.referencingTable) &&
        TRUNCATE_RELATIONS.includes(constraint.referencedTable),
      `${constraint.constraintName} is certified but not fully covered by the TRUNCATE relation list`
    );
  }
  return Object.freeze({
    [CERTIFIED]: "foreign-keys",
    constraints: Object.freeze(relevant),
  });
};

const assertCertifiedInventory = (inventory, kind) =>
  assert.equal(
    inventory?.[CERTIFIED],
    kind,
    `${kind} inventory must come from the harness-owned certification path`
  );

export const assertCertifiedBaseline = (baseline) => {
  assert.ok(baseline && typeof baseline === "object");
  assert.equal(
    baseline.categories?.length,
    5,
    "exactly five baseline categories are required"
  );
  assert.deepEqual(
    baseline.categories.map(({ name }) => name).sort(),
    [...BASELINE_CATEGORY_NAMES].sort(),
    "baseline category names must match migration 003"
  );
  assert.equal(new Set(baseline.categories.map(({ id }) => id)).size, 5);
  for (const category of baseline.categories) {
    assert.deepEqual(
      Object.keys(category).sort(),
      [...BASELINE_CATEGORY_COLUMNS].sort(),
      "every category column must be snapshotted"
    );
  }
  assertExactRelationInventory(Object.keys(baseline.rowCounts ?? {}));
  for (const table of APPLICATION_TABLES) {
    assert.equal(
      baseline.rowCounts[table],
      table === "catalog_categories" ? 5 : 0,
      `unexpected pre-run rows in ${table}`
    );
  }
  for (const field of ["ledger", "ownership", "acls", "sequences"]) {
    assert.ok(
      baseline[field] && typeof baseline[field] === "object",
      `${field} baseline is required`
    );
  }

  assert.deepEqual(
    Object.keys(baseline.sequences).sort(),
    [...OWNED_SEQUENCE_NAMES].sort(),
    "sequence baseline must cover exactly the allowlisted owned sequences"
  );
  for (const [name, state] of Object.entries(baseline.sequences)) {
    assert.ok(
      state && typeof state === "object" && !Array.isArray(state),
      `sequence ${name} baseline must be a {last_value, is_called} record`
    );
    assert.deepEqual(
      Object.keys(state).sort(),
      ["is_called", "last_value"],
      `sequence ${name} baseline has unexpected fields`
    );
    assertCanonicalBigint(state.last_value, `sequence ${name} last_value`);
    assert.equal(
      typeof state.is_called,
      "boolean",
      `sequence ${name} is_called must be a boolean`
    );
  }

  return baselineFingerprint(baseline);
};

export const buildCleanupPlan = ({
  baseline,
  relationInventory,
  foreignKeyInventory,
  sequenceInventory,
}) => {
  const fingerprint = assertCertifiedBaseline(baseline);
  assertExactRelationInventory(relationInventory);
  assertCertifiedInventory(foreignKeyInventory, "foreign-keys");
  assertCertifiedInventory(sequenceInventory, "owned-sequences");
  assert.deepEqual(
    [...sequenceInventory.sequences],
    Object.keys(baseline.sequences).sort(),
    "certified sequence set and sequence baseline differ"
  );
  for (const protectedObject of PROTECTED_OBJECTS) {
    assert.equal(
      APPLICATION_TABLES.includes(protectedObject),
      false,
      `protected object ${protectedObject} entered the cleanup allowlist`
    );
    assert.equal(
      sequenceInventory.sequences.includes(protectedObject),
      false,
      `protected object ${protectedObject} entered the sequence restoration set`
    );
  }

  /* A view can never be truncated, and the shared VIEW_RELATIONS declaration is
   * what keeps this in step with Fresh's relkind certification. */
  for (const view of VIEW_RELATIONS) {
    assert.equal(
      TRUNCATE_RELATIONS.includes(view),
      false,
      `view ${view} entered the TRUNCATE relation list`
    );
  }

  /* The only protected objects the TRUNCATE may name are the two reviewed
   * companions -- never the ledger, never its sequence, never anything else. */
  assert.deepEqual(
    TRUNCATE_RELATIONS.filter((relation) =>
      PROTECTED_OBJECTS.includes(relation)
    ).sort(),
    [...TRUNCATE_COMPANION_RELATIONS].sort(),
    "only the reviewed zero-row companions may be truncated among protected objects"
  );
  for (const companion of TRUNCATE_COMPANION_RELATIONS) {
    assert.equal(
      Object.hasOwn(baseline.rowCounts, companion),
      false,
      `companion ${companion} must never be captured as restorable application state`
    );
  }

  const qualifiedTables = TRUNCATE_RELATIONS.map(qualified).join(", ");
  const restoreSql = `INSERT INTO ${qualified("catalog_categories")} (${RESTORABLE_CATEGORY_COLUMNS.map(quoteIdentifier).join(", ")}) VALUES (${RESTORABLE_CATEGORY_COLUMNS.map((_, index) => `$${index + 1}`).join(", ")})`;
  const setvalSql =
    "SELECT pg_catalog.setval($1::regclass, $2::bigint, $3::boolean)";

  return Object.freeze({
    baselineFingerprint: fingerprint,
    order: CLEANUP_ORDER,
    truncateSql: `TRUNCATE TABLE ${qualifiedTables} RESTART IDENTITY RESTRICT`,
    restoreCategories: Object.freeze(
      baseline.categories.map((category) =>
        Object.freeze({
          text: restoreSql,
          values: Object.freeze(
            RESTORABLE_CATEGORY_COLUMNS.map((column) => category[column])
          ),
        })
      )
    ),
    restoreSequences: Object.freeze(
      sequenceInventory.sequences.map((name) =>
        Object.freeze({
          sequence: name,
          text: setvalSql,
          values: Object.freeze([
            qualified(name),
            baseline.sequences[name].last_value,
            baseline.sequences[name].is_called,
          ]),
          snapshotSql: sequenceSnapshotSql(name),
        })
      )
    ),
    companionZeroRowChecks: Object.freeze(
      TRUNCATE_COMPANION_RELATIONS.map((relation) =>
        Object.freeze({ relation, text: companionCountSql(relation) })
      )
    ),
    verification: Object.freeze({
      proveCompanionsEmptyBeforeTruncate: true,
      proveCompanionsEmptyAfterTruncate: true,
      compareDataToBaseline: true,
      compareCategoriesToBaseline: true,
      compareLedgerToBaseline: true,
      compareOwnershipToBaseline: true,
      compareAclsToBaseline: true,
      compareSequencesToBaseline: true,
      commitOnlyAfterExactMatch: true,
      verifyAgainOnNewConnection: true,
    }),
    onUnsafeCleanup: "ROLLBACK_AND_PRESERVE_FAILED_STATE",
  });
};

export const runSec2Offline = () => {
  const restoreOutbound = installNoOutboundGuards();
  try {
    assert.equal(PROTECTED_OBJECTS.includes(MIGRATIONS_TABLE), true);
    assert.equal(
      PERMISSION_MANIFEST.every(({ status }) => status === "policy-blocked"),
      true
    );
    assert.equal(
      new Set(COVERAGE_MANIFEST.map(({ id }) => id)).size,
      COVERAGE_MANIFEST.length
    );
    return Object.freeze({
      applicationTables: APPLICATION_TABLES.length,
      protectedObjects: PROTECTED_OBJECTS.length,
      ownedSequences: OWNED_SEQUENCE_NAMES.length,
      permissionFamilies: PERMISSION_MANIFEST.length,
      coverageItems: COVERAGE_MANIFEST.length,
      limits: SEC2_LIMITS,
    });
  } finally {
    restoreOutbound();
  }
};
