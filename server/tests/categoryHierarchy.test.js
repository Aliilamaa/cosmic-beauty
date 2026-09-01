import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogCategoryService } from "../services/catalogCategoryService.js";
import { down, up } from "../db/migrations/019_unlimited_category_hierarchy.js";

const MAKEUP = "00000000-0000-4000-8000-000000000001";
const FACE = "00000000-0000-4000-8000-000000000002";
const FOUNDATION = "00000000-0000-4000-8000-000000000003";
const ACTOR = "00000000-0000-4000-8000-0000000000ff";

function captureMigration(run) {
  const statements = [];
  run({ sql: (text) => statements.push(text) });
  return statements;
}

// A client whose recursive subtree probe answers "yes" for the ids in
// `descendants`, so a move beneath one of them is a cycle.
function stubClient({ descendants = [] } = {}) {
  const statements = [];
  return {
    statements,
    async query(sql, values) {
      statements.push({ sql, values });
      if (sql.includes("WITH RECURSIVE subtree"))
        return descendants.includes(values[1])
          ? { rowCount: 1, rows: [{ "?column?": 1 }] }
          : { rowCount: 0, rows: [] };
      if (sql.startsWith("UPDATE catalog_categories"))
        return {
          rowCount: 1,
          rows: [
            {
              id: FOUNDATION,
              name: "Foundation",
              parent_id: values?.[2] ?? null,
              display_order: 0,
              is_active: true,
              version: 3,
            },
          ],
        };
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
}

function service(client) {
  return createCatalogCategoryService({
    pool: { connect: async () => client },
  });
}

test("migration 019 lifts the depth limit without touching schema or data", () => {
  const [statement, ...extra] = captureMigration(up);
  assert.equal(extra.length, 0, "one function replacement, nothing else");
  assert.match(
    statement,
    /CREATE OR REPLACE FUNCTION validate_catalog_category/
  );

  // The two rules that were the entire business limit are gone.
  assert.doesNotMatch(statement, /only one subcategory level/);
  assert.doesNotMatch(statement, /cannot become a subcategory/);

  // The three rules that are still needed are kept verbatim.
  assert.match(statement, /A category cannot be its own parent/);
  assert.match(statement, /An active subcategory requires an active parent/);
  assert.match(statement, /Archive active subcategories first/);

  // Cycles are refused by the database itself, under the existing lock.
  assert.match(statement, /pg_advisory_xact_lock\(2026082300\)/);
  assert.match(statement, /WITH RECURSIVE subtree AS/);
  assert.match(statement, /A category cannot move beneath its own subcategory/);
  // UNION, not UNION ALL: the walk terminates on corrupt data without a depth
  // cap that could silently truncate a legitimate tree.
  assert.doesNotMatch(statement, /UNION\s+ALL/);

  // No table, column, index or row is altered.
  for (const forbidden of [
    /ALTER TABLE/i,
    /CREATE TABLE/i,
    /CREATE INDEX/i,
    /DROP INDEX/i,
    /\bDELETE FROM\b/i,
    /\bINSERT INTO\b/i,
    /UPDATE catalog_categories/i,
  ])
    assert.doesNotMatch(statement, forbidden);
});

test("the 019 rollback refuses to strand deep categories rather than flattening them", () => {
  const [guard, restore] = captureMigration(down);

  // The guard runs first, before the legacy function is back in place.
  assert.match(guard, /RAISE EXCEPTION 'Migration 019 rollback/);
  assert.match(guard, /WHERE parent\.parent_id IS NOT NULL/);
  // Refusing is the whole point: nothing is reparented or removed.
  for (const forbidden of [
    /\bDELETE\b/i,
    /\bUPDATE\b/i,
    /\bTRUNCATE\b/i,
    /parent_id\s*=\s*NULL/i,
  ])
    assert.doesNotMatch(guard, forbidden);

  // Once the tree is shallow enough, the original 003 rules come back exactly.
  assert.match(restore, /CREATE OR REPLACE FUNCTION validate_catalog_category/);
  assert.match(restore, /Categories support only one subcategory level/);
  assert.match(
    restore,
    /A category with subcategories cannot become a subcategory/
  );
  assert.doesNotMatch(restore, /WITH RECURSIVE/);
});

test("a category cannot be moved beneath its own descendant", async () => {
  const client = stubClient({ descendants: [FOUNDATION] });
  await assert.rejects(
    service(client).updateCategory(
      FACE,
      { name: "Face", parentId: FOUNDATION, displayOrder: 0, version: 2 },
      ACTOR
    ),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "CATEGORY_CYCLE");
      assert.match(error.message, /beneath its own subcategory/);
      return true;
    }
  );
  // The write never happens, and the check is serialised by the same advisory
  // lock the trigger takes, so two concurrent moves cannot interleave.
  const lock = client.statements.findIndex(({ sql }) =>
    sql.includes("pg_advisory_xact_lock")
  );
  const probe = client.statements.findIndex(({ sql }) =>
    sql.includes("WITH RECURSIVE subtree")
  );
  assert.ok(lock >= 0 && lock < probe);
  assert.equal(
    client.statements.some(({ sql }) =>
      sql.startsWith("UPDATE catalog_categories")
    ),
    false
  );
  assert.ok(client.statements.some(({ sql }) => sql === "ROLLBACK"));
});

test("a category cannot be made its own parent, and no subtree query is needed", async () => {
  const client = stubClient();
  await assert.rejects(
    service(client).updateCategory(
      FACE,
      { name: "Face", parentId: FACE, displayOrder: 0, version: 2 },
      ACTOR
    ),
    (error) => error.status === 409 && error.code === "CATEGORY_CYCLE"
  );
  assert.equal(
    client.statements.some(({ sql }) => sql.includes("WITH RECURSIVE subtree")),
    false
  );
});

test("a legitimate deep move is allowed and carries its subtree implicitly", async () => {
  const client = stubClient({ descendants: [] });
  const category = await service(client).updateCategory(
    FOUNDATION,
    { name: "Foundation", parentId: FACE, displayOrder: 0, version: 2 },
    ACTOR
  );
  assert.equal(category.parentId, FACE);
  // One UPDATE of one row: an adjacency list moves a whole branch by moving
  // its head, so there is no cascade and no partial state.
  assert.equal(
    client.statements.filter(({ sql }) =>
      sql.startsWith("UPDATE catalog_categories")
    ).length,
    1
  );
  assert.ok(client.statements.some(({ sql }) => sql === "COMMIT"));
});

test("subtree counts are one set-based statement, never one query per category", async () => {
  let calls = 0;
  const pool = {
    async query() {
      calls += 1;
      return {
        rows: [
          {
            id: MAKEUP,
            name: "Makeup",
            parent_id: null,
            display_order: 0,
            is_active: true,
            version: 1,
            draft_product_count: 0,
            active_product_count: 42,
            archived_product_count: 0,
          },
          {
            id: FACE,
            name: "Face",
            parent_id: MAKEUP,
            display_order: 0,
            is_active: true,
            version: 1,
            draft_product_count: 0,
            active_product_count: 30,
            archived_product_count: 0,
          },
        ],
      };
    },
  };
  const categories = await createCatalogCategoryService({
    pool,
  }).listCategories();
  assert.equal(calls, 1, "no N+1 as the tree deepens");
  // Flat rows with parentId: the client assembles the nesting, so no second
  // endpoint and no shape change to the existing API contract.
  assert.deepEqual(
    categories.map(({ id, parentId, activeProductCount }) => [
      id,
      parentId,
      activeProductCount,
    ]),
    [
      [MAKEUP, null, 42],
      [FACE, MAKEUP, 30],
    ]
  );
});
