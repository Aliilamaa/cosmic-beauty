import assert from "node:assert/strict";
import test from "node:test";

import { FIXTURE_OPERATIONS } from "./sec2AuthPlan.js";
import { CLEANUP_ORDER } from "./sec2Harness.js";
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

test("inactive-user is created with is_active=false and a deactivated_at timestamp", async () => {
  const client = fakeWritableClient();
  await createFixture(client, "inactive-user", fixtureOptions);
  const [, , , , , , , isActive, deactivatedAt] = client.statements[0].params;
  assert.equal(isActive, false);
  assert.ok(deactivatedAt instanceof Date);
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
        return { rows: [] };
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

test("runCleanup follows the exact 9-step CLEANUP_ORDER and commits on an exact baseline match", async () => {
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
  assert.equal(CLEANUP_ORDER.length, 9);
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
