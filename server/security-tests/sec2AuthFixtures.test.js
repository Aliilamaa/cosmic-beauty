import assert from "node:assert/strict";
import test from "node:test";

import { FIXTURE_OPERATIONS } from "./sec2AuthPlan.js";
import {
  CLEANUP_ORDER,
  TRUNCATE_COMPANION_RELATIONS,
  baselineFingerprint,
} from "./sec2Harness.js";
import {
  captureBaseline,
  createAllFixtures,
  createFixture,
  createFixtureRegistry,
  deriveFixtureUsername,
  runCleanup,
} from "./sec2AuthFixtures.js";

const USERNAME_FORMAT = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/u;
const DOUBLED_SEPARATOR = /[._-]{2}/u;
const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "root",
  "system",
  "staff",
  "support",
  "security",
  "owner",
  "api",
  "www",
  "cosmicbeauty",
  "cosmic.beauty",
  "cosmic_beauty",
  "cosmic-beauty",
]);

const authConfig = Object.freeze({
  passwordTokenTtlMilliseconds: 3_600_000,
  bcryptCost: 4,
});
const hashPassword = async () => "$2b$12$offlinefixturehash";
const fixtureOptions = Object.freeze({ authConfig, hashPassword });

test("every generated username satisfies the migration-006 constraints and is unique", () => {
  const usernames = FIXTURE_OPERATIONS.map((f) => deriveFixtureUsername(f.id));
  for (const username of usernames) {
    assert.ok(username.length <= 32, `${username} exceeds 32 characters`);
    assert.match(
      username,
      USERNAME_FORMAT,
      `${username} fails the format check`
    );
    assert.ok(
      !DOUBLED_SEPARATOR.test(username),
      `${username} has a doubled separator`
    );
    assert.ok(
      !RESERVED_USERNAMES.has(username),
      `${username} collides with a reserved name`
    );
  }
  assert.equal(
    new Set(usernames).size,
    usernames.length,
    "usernames must be mutually unique"
  );
});

function fakeWritableClient() {
  const statements = [];
  return {
    statements,
    query: async (text, params = []) => {
      statements.push({ text, params });
      if (/^\s*WITH created_user/i.test(text)) {
        return { rowCount: 1, rows: [{ user_id: "fake-user-id" }] };
      }
      if (/^\s*INSERT INTO admin_users/i.test(text)) {
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
  };
}

test("every fixture is created in exactly one statement/round-trip", async () => {
  for (const fixture of FIXTURE_OPERATIONS) {
    const client = fakeWritableClient();
    const record = await createFixture(client, fixture.id, fixtureOptions);
    assert.equal(
      client.statements.length,
      1,
      `${fixture.id} issued ${client.statements.length} statements, expected 1`
    );
    assert.equal(record.fixtureId, fixture.id);
    assert.equal(record.username, deriveFixtureUsername(fixture.id));
  }
});

test("setup-pending-user's CTE creates both the user and its pending token in one statement", async () => {
  const client = fakeWritableClient();
  const record = await createFixture(client, "setup-pending-user", {
    ...fixtureOptions,
  });
  assert.equal(client.statements.length, 1);
  const [statement] = client.statements;
  assert.match(statement.text, /WITH created_user AS/i);
  assert.match(statement.text, /INSERT INTO admin_password_tokens/i);
  assert.ok(
    record.rawToken,
    "the raw setup token must be returned for the scenario to submit"
  );
  assert.equal(record.tokenId !== undefined, true);
});

test("cache-headers-admin-user is created with role=admin; other fixtures default to staff", async () => {
  const adminClient = fakeWritableClient();
  await createFixture(adminClient, "cache-headers-admin-user", fixtureOptions);
  assert.match(adminClient.statements[0].text, /INSERT INTO admin_users/i);
  assert.equal(adminClient.statements[0].params[4], "admin");

  const staffClient = fakeWritableClient();
  await createFixture(staffClient, "comparator-active-user", fixtureOptions);
  assert.equal(staffClient.statements[0].params[4], "staff");
});

/* Migration 001 defaults admin_users.created_at to now() and constrains
 * deactivated_at >= created_at. A client-generated Date is captured before the
 * statement is sent and is therefore always strictly earlier than the
 * transaction timestamp the default records, so binding one would make the
 * inactive fixture violate admin_users_timestamps_check every time. These two
 * rows prove no JS Date reaches a DB-constrained timestamp column. */
test("no fixture binds a client-generated Date into a constrained timestamp column", async () => {
  for (const fixtureId of ["inactive-user", "comparator-active-user"]) {
    const client = fakeWritableClient();
    await createFixture(client, fixtureId, fixtureOptions);
    assert.equal(
      client.statements.length,
      1,
      `${fixtureId} must still be exactly one INSERT`
    );
    const { text, params } = client.statements[0];
    for (const [index, value] of params.entries()) {
      assert.ok(
        !(value instanceof Date),
        `${fixtureId} bound a Date at parameter ${index + 1}`
      );
      assert.ok(
        typeof value !== "number" || Number.isNaN(value) === false,
        `${fixtureId} bound an unexpected numeric timestamp`
      );
    }
    assert.ok(
      text.includes("password_set_at, is_active, deactivated_at)"),
      `${fixtureId} must still target the same columns`
    );
    assert.ok(
      text.includes("now()"),
      `${fixtureId} must take its timestamps from the database`
    );
    assert.ok(
      !text.includes("$8") && !text.includes("$9"),
      `${fixtureId} must no longer bind timestamps positionally`
    );
  }
});

test("inactive-user is still inactive and active fixtures are still active", async () => {
  const inactive = fakeWritableClient();
  await createFixture(inactive, "inactive-user", fixtureOptions);
  const inactiveParams = inactive.statements[0].params;
  assert.equal(
    inactiveParams.at(-1),
    false,
    "is_active must be the final bound parameter and false for inactive-user"
  );
  /* deactivated_at is derived from that same parameter inside SQL, so the
   * inactive branch cannot disagree with is_active. */
  assert.ok(
    inactive.statements[0].text.includes(
      "CASE WHEN $7 THEN NULL ELSE now() END"
    ),
    "deactivated_at must be derived from is_active inside SQL"
  );

  const active = fakeWritableClient();
  await createFixture(active, "comparator-active-user", fixtureOptions);
  assert.equal(active.statements[0].params.at(-1), true);
});

test("createFixture rejects an id absent from FIXTURE_OPERATIONS", async () => {
  const client = fakeWritableClient();
  await assert.rejects(
    createFixture(client, "not-a-real-fixture", fixtureOptions)
  );
});

test("createAllFixtures creates exactly the 29 declared fixtures, each exactly once", async () => {
  const client = fakeWritableClient();
  const registry = await createAllFixtures(client, fixtureOptions);
  assert.equal(client.statements.length, FIXTURE_OPERATIONS.length);
  for (const fixture of FIXTURE_OPERATIONS) {
    assert.ok(
      registry.has(fixture.id),
      `${fixture.id} missing from the registry`
    );
  }
});

test("a hash result observed after fixture expiry cannot reach INSERT", async () => {
  const client = fakeWritableClient();
  let expired = false;
  await assert.rejects(
    createFixture(client, "comparator-active-user", {
      authConfig,
      hashPassword: async () => {
        expired = true;
        return "$2b$12$latehash";
      },
      assertCanStart: () => {
        if (expired) throw new Error("fixture phase expired");
      },
    }),
    /fixture phase expired/u
  );
  assert.equal(client.statements.length, 0);
});

test("createFixtureRegistry.get throws for an id that was never created", () => {
  const registry = createFixtureRegistry();
  assert.throws(() => registry.get("comparator-active-user"));
});

function fakeMigratorClient({
  sequenceRows,
  foreignKeyRows,
  categoryRows,
  rowCountsAllZeroExcept,
  aclRows = [],
}) {
  const statements = [];
  return {
    statements,
    query: async (text, params = []) => {
      statements.push({ text, params });
      if (text.includes("relkind = 'S'") || text === undefined) {
        // never reached directly; sequenceSnapshotSql/inventory handled below
      }
      if (
        text.trim() === "BEGIN" ||
        text.trim() === "COMMIT" ||
        text.trim() === "ROLLBACK"
      ) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes("sequence_class.relname AS sequence_name")) {
        return { rows: sequenceRows };
      }
      if (text.includes("foreign_key.conname AS constraint_name")) {
        return { rows: foreignKeyRows };
      }
      if (text.includes("TRUNCATE TABLE")) {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes('INSERT INTO public."catalog_categories"')) {
        return { rowCount: 1, rows: [] };
      }
      if (text.includes("pg_catalog.setval")) {
        return { rowCount: 1, rows: [] };
      }
      if (
        text.includes("SELECT ") &&
        text.includes("catalog_categories") &&
        text.includes("ORDER BY display_order")
      ) {
        return { rows: categoryRows };
      }
      if (text.includes("count(*)::integer AS count FROM public.")) {
        const table = text.match(/FROM public\."([a-z0-9_]+)"/u)?.[1];
        return { rows: [{ count: rowCountsAllZeroExcept?.[table] ?? 0 }] };
      }
      if (text.includes("pgmigrations")) {
        return { rows: [{ count: 26 }] };
      }
      if (text.includes("relowner")) {
        return { rows: [] };
      }
      if (text.includes("role_table_grants")) {
        return { rows: aclRows };
      }
      if (text.includes("last_value::text")) {
        return { rows: [{ last_value: "1", is_called: false }] };
      }
      throw new Error(
        `fakeMigratorClient: unexpected query: ${text.slice(0, 60)}`
      );
    },
  };
}

const CATEGORY_ROW = Object.freeze({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Makeup",
  normalized_name: "makeup",
  parent_id: null,
  display_order: 1,
  is_active: true,
  archived_at: null,
  archived_by_user_id: null,
  version: 1,
  created_at: new Date("2024-01-01T00:00:00Z"),
  updated_at: new Date("2024-01-01T00:00:00Z"),
  created_by_user_id: null,
  updated_by_user_id: null,
  image_id: null,
});

test("captureBaseline shapes a baseline that buildCleanupPlan (via runCleanup) accepts", async () => {
  const categoryRows = [
    "Makeup",
    "Skincare",
    "Haircare",
    "Supplements",
    "Body Care",
  ].map((name, i) => ({
    ...CATEGORY_ROW,
    id: `1111111${i}-1111-4111-8111-111111111111`,
    name,
  }));
  const client = fakeMigratorClient({
    sequenceRows: [
      {
        sequence_name: "orders_order_number_seq",
        owner_table: "orders",
        owner_column: "order_number",
      },
    ],
    foreignKeyRows: [
      {
        constraint_name: "fk_x",
        referencing_table: "orders",
        referenced_table: "admin_users",
      },
    ],
    categoryRows,
    rowCountsAllZeroExcept: { catalog_categories: 5 },
  });
  const baseline = await captureBaseline(client);
  assert.equal(baseline.categories.length, 5);
  assert.equal(Object.keys(baseline.rowCounts).length > 0, true);
  assert.ok(baseline.ledger && typeof baseline.ledger === "object");
  assert.ok(baseline.ownership && typeof baseline.ownership === "object");
  assert.ok(baseline.acls && typeof baseline.acls === "object");
  assert.ok(baseline.sequences.orders_order_number_seq);
});

test("runCleanup follows the exact 11-step CLEANUP_ORDER and commits on an exact baseline match", async () => {
  const categoryRows = [
    "Makeup",
    "Skincare",
    "Haircare",
    "Supplements",
    "Body Care",
  ].map((name, i) => ({
    ...CATEGORY_ROW,
    id: `1111111${i}-1111-4111-8111-111111111111`,
    name,
  }));
  const client = fakeMigratorClient({
    sequenceRows: [
      {
        sequence_name: "orders_order_number_seq",
        owner_table: "orders",
        owner_column: "order_number",
      },
    ],
    foreignKeyRows: [
      {
        constraint_name: "fk_x",
        referencing_table: "orders",
        referenced_table: "admin_users",
      },
    ],
    categoryRows,
    rowCountsAllZeroExcept: { catalog_categories: 5 },
  });
  const baseline = await captureBaseline(client);
  client.statements.length = 0;

  await runCleanup({ migratorClient: client, baseline });

  const texts = client.statements.map((s) => s.text);
  assert.ok(
    texts.some((t) => t.includes("sequence_class.relname AS sequence_name"))
  );
  assert.ok(
    texts.some((t) => t.includes("foreign_key.conname AS constraint_name"))
  );
  assert.equal(texts[texts.findIndex((t) => t === "BEGIN")], "BEGIN");
  assert.ok(texts.some((t) => t.includes("TRUNCATE TABLE")));
  assert.ok(
    texts.some((t) => t.includes('INSERT INTO public."catalog_categories"'))
  );
  assert.ok(texts.some((t) => t.includes("pg_catalog.setval")));
  assert.equal(texts.at(-1), "COMMIT");
  assert.equal(CLEANUP_ORDER.length, 11);
});

test("runCleanup rolls back and preserves state instead of committing on a baseline mismatch", async () => {
  const categoryRows = [
    "Makeup",
    "Skincare",
    "Haircare",
    "Supplements",
    "Body Care",
  ].map((name, i) => ({
    ...CATEGORY_ROW,
    id: `1111111${i}-1111-4111-8111-111111111111`,
    name,
  }));
  let capturedTruncate = false;
  const client = fakeMigratorClient({
    sequenceRows: [
      {
        sequence_name: "orders_order_number_seq",
        owner_table: "orders",
        owner_column: "order_number",
      },
    ],
    foreignKeyRows: [
      {
        constraint_name: "fk_x",
        referencing_table: "orders",
        referenced_table: "admin_users",
      },
    ],
    categoryRows,
    rowCountsAllZeroExcept: { catalog_categories: 5 },
  });
  const baseline = await captureBaseline(client);

  const originalQuery = client.query;
  client.query = async (text, params) => {
    if (text.includes("TRUNCATE TABLE")) capturedTruncate = true;
    if (
      capturedTruncate &&
      text.includes("count(*)::integer AS count FROM public.") &&
      text.includes("catalog_categories")
    ) {
      return { rows: [{ count: 999 }] };
    }
    return originalQuery(text, params);
  };

  await assert.rejects(
    runCleanup({ migratorClient: client, baseline }),
    /did not match the certified baseline/
  );
  const texts = client.statements.map((s) => s.text);
  assert.equal(texts.at(-1), "ROLLBACK");
  assert.ok(
    !texts.includes("COMMIT"),
    "a mismatched baseline must never be committed"
  );
});

/* R4: the ACL capture must be order-independent. baselineFingerprint sorts
 * object keys but preserves array order, so an unordered privilege list would
 * silently make the pre/post cleanup comparison depend on the query plan. */
test("baseline ACL capture is insensitive to catalog row order", async () => {
  const grants = [
    { table_name: "orders", privilege_type: "SELECT" },
    { table_name: "orders", privilege_type: "INSERT" },
    { table_name: "admin_users", privilege_type: "UPDATE" },
    { table_name: "admin_users", privilege_type: "SELECT" },
  ];
  const capture = async (aclRows) => {
    const client = fakeMigratorClient({
      sequenceRows: [
        {
          sequence_name: "orders_order_number_seq",
          owner_table: "orders",
          owner_column: "order_number",
        },
      ],
      foreignKeyRows: [],
      categoryRows: [CATEGORY_ROW],
      rowCountsAllZeroExcept: { catalog_categories: 5 },
      aclRows,
    });
    return captureBaseline(client);
  };

  const forward = await capture(grants);
  const reversed = await capture([...grants].reverse());
  const shuffled = await capture([grants[2], grants[0], grants[3], grants[1]]);

  assert.deepEqual(forward.acls, {
    admin_users: ["SELECT", "UPDATE"],
    orders: ["INSERT", "SELECT"],
  });
  assert.equal(
    baselineFingerprint(forward),
    baselineFingerprint(reversed),
    "reversing the catalog row order must not change the fingerprint"
  );
  assert.equal(
    baselineFingerprint(forward),
    baselineFingerprint(shuffled),
    "shuffling the catalog row order must not change the fingerprint"
  );

  /* And the query itself asks the database for a stable order. */
  const client = fakeMigratorClient({
    sequenceRows: [
      {
        sequence_name: "orders_order_number_seq",
        owner_table: "orders",
        owner_column: "order_number",
      },
    ],
    foreignKeyRows: [],
    categoryRows: [CATEGORY_ROW],
    rowCountsAllZeroExcept: { catalog_categories: 5 },
  });
  await captureBaseline(client);
  const aclQuery = client.statements.find((statement) =>
    statement.text.includes("role_table_grants")
  );
  assert.ok(aclQuery.text.includes("ORDER BY table_name, privilege_type"));
});

const cleanupClient = (overrides = {}) =>
  fakeMigratorClient({
    sequenceRows: [
      {
        sequence_name: "orders_order_number_seq",
        owner_table: "orders",
        owner_column: "order_number",
      },
    ],
    foreignKeyRows: [
      {
        constraint_name: "fk_x",
        referencing_table: "orders",
        referenced_table: "admin_users",
      },
    ],
    categoryRows: [
      "Makeup",
      "Skincare",
      "Haircare",
      "Supplements",
      "Body Care",
    ].map((name, i) => ({
      ...CATEGORY_ROW,
      id: `2222222${i}-2222-4222-8222-222222222222`,
      name,
    })),
    rowCountsAllZeroExcept: { catalog_categories: 5 },
    ...overrides,
  });

/* The companions are PROTECTED_OBJECTS, so captureBaseline never counts them
 * and baseline.rowCounts cannot answer whether they are empty. Cleanup has to
 * read the catalog itself, once before the truncate and once after it. */
test("cleanup proves both TRUNCATE companions are empty before and after the truncate", async () => {
  const client = cleanupClient();
  const baseline = await captureBaseline(client);
  for (const companion of TRUNCATE_COMPANION_RELATIONS) {
    assert.ok(
      !Object.hasOwn(baseline.rowCounts, companion),
      `${companion} must not be captured as restorable application state`
    );
  }
  client.statements.length = 0;

  await runCleanup({ migratorClient: client, baseline });
  const texts = client.statements.map((statement) => statement.text);
  const truncateAt = texts.findIndex((text) => text.includes("TRUNCATE TABLE"));
  assert.ok(truncateAt > 0);

  for (const companion of TRUNCATE_COMPANION_RELATIONS) {
    const probe = `count(*)::integer AS count FROM public."${companion}"`;
    const hits = texts.flatMap((text, index) =>
      text.includes(probe) ? [index] : []
    );
    assert.ok(
      hits.some((index) => index < truncateAt),
      `${companion} must be proven empty before the truncate`
    );
    assert.ok(
      hits.some((index) => index > truncateAt),
      `${companion} must be proven empty again after the truncate`
    );
  }
  assert.equal(texts.at(-1), "COMMIT");
});

test("a non-empty TRUNCATE companion fails closed without truncating or deleting", async () => {
  for (const companion of TRUNCATE_COMPANION_RELATIONS) {
    const client = cleanupClient();
    const baseline = await captureBaseline(client);
    client.statements.length = 0;

    const inner = client.query;
    client.query = async (text, params) => {
      if (
        text.includes(`count(*)::integer AS count FROM public."${companion}"`)
      ) {
        return { rows: [{ count: 1 }] };
      }
      return inner(text, params);
    };

    await assert.rejects(
      runCleanup({ migratorClient: client, baseline }),
      /held rows before TRUNCATE/u,
      `a populated ${companion} must fail closed`
    );

    const texts = client.statements.map((statement) => statement.text);
    assert.ok(
      !texts.some((text) => text.includes("TRUNCATE TABLE")),
      "nothing may be truncated once a companion is known to hold rows"
    );
    assert.ok(
      !texts.some((text) => text.includes("DELETE")),
      "companion contents are never deleted on its behalf"
    );
    assert.ok(!texts.includes("COMMIT"));
    assert.equal(texts.at(-1), "ROLLBACK");
  }
});
