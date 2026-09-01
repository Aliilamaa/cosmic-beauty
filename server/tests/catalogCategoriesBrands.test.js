import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogCategoryService } from "../services/catalogCategoryService.js";
import { createCatalogBrandService } from "../services/catalogBrandService.js";

const ID = "00000000-0000-4000-8000-000000000001";

test("category counts include every status and aggregate the whole subtree", async () => {
  let statement = "";
  const pool = {
    query: async (sql) => {
      statement = sql;
      return {
        rows: [
          {
            id: ID,
            name: "Makeup",
            parent_id: null,
            display_order: 0,
            is_active: true,
            version: 4,
            draft_product_count: 3,
            active_product_count: 2,
            archived_product_count: 1,
          },
        ],
      };
    },
  };
  const [category] = await createCatalogCategoryService({
    pool,
  }).listCategories();
  assert.deepEqual(
    [
      category.draftProductCount,
      category.activeProductCount,
      category.archivedProductCount,
      category.version,
    ],
    [3, 2, 1, 4]
  );
  // Counts now cover the whole subtree at any depth, so the Admin figure
  // agrees with what Shop filtering returns for the same category.
  assert.match(statement, /WITH RECURSIVE subtree AS/);
  assert.match(statement, /JOIN subtree ON child\.parent_id = subtree\.id/);
  assert.match(statement, /JOIN subtree ON subtree\.id = product\.category_id/);
  // The retired two-level rollup must not linger.
  assert.doesNotMatch(statement, /assigned\.parent_id = category\.id/);
  // UNION, not UNION ALL: terminates even on corrupt data, and never truncates
  // a legitimate tree the way a depth cap would.
  assert.doesNotMatch(statement, /UNION ALL/);
  assert.match(statement, /product\.status = 'draft'/);
});

test("brand listing is searchable and exposes all protected Admin counts", async () => {
  let values;
  const pool = {
    query: async (_sql, parameters) => {
      values = parameters;
      return {
        rows: [
          {
            id: ID,
            name: "Cosmic",
            is_active: true,
            version: 2,
            draft_product_count: 1,
            active_product_count: 3,
            archived_product_count: 2,
          },
        ],
      };
    },
  };
  const [brand] = await createCatalogBrandService({ pool }).listBrands({
    search: "cos",
  });
  assert.deepEqual(values, ["cos"]);
  assert.deepEqual(
    [
      brand.draftProductCount,
      brand.activeProductCount,
      brand.archivedProductCount,
      brand.version,
    ],
    [1, 3, 2, 2]
  );
});

test("category and brand mutations require optimistic versions before SQL", async () => {
  let connected = false;
  const pool = {
    connect: async () => {
      connected = true;
      throw new Error("must not connect");
    },
  };
  await assert.rejects(
    createCatalogCategoryService({ pool }).updateCategory(
      ID,
      { name: "Makeup", displayOrder: 0 },
      ID
    ),
    /Version is required/
  );
  await assert.rejects(
    createCatalogBrandService({ pool }).setBrandActive(ID, false, {}, ID),
    /Version is required/
  );
  assert.equal(connected, false);
});

test("category ordering is one version-checked transaction over the complete sibling set", async () => {
  const secondId = "00000000-0000-4000-8000-000000000002";
  const statements = [];
  const client = {
    query: async (sql) => {
      statements.push(sql);
      if (sql.includes("SELECT id,version FROM catalog_categories"))
        return {
          rows: [
            { id: ID, version: 3 },
            { id: secondId, version: 7 },
          ],
          rowCount: 2,
        };
      if (sql.startsWith("UPDATE catalog_categories"))
        return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const result = await createCatalogCategoryService({
    pool: { connect: async () => client },
  }).reorderCategories(
    {
      parentId: null,
      categories: [
        { id: secondId, version: 7 },
        { id: ID, version: 3 },
      ],
    },
    ID
  );
  assert.deepEqual(result.orderedCategoryIds, [secondId, ID]);
  assert.equal(
    statements.filter((sql) => sql.startsWith("UPDATE catalog_categories"))
      .length,
    2
  );
  assert.ok(statements.includes("COMMIT"));
  assert.ok(statements.some((sql) => sql.includes("pg_advisory_xact_lock")));
});

test("category mutations take the shared advisory lock first and translate deadlocks", async () => {
  const statements = [];
  const client = {
    query: async (sql) => {
      statements.push(sql);
      if (sql.startsWith("UPDATE catalog_categories")) {
        const error = new Error("synthetic deadlock");
        error.code = "40P01";
        throw error;
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  await assert.rejects(
    createCatalogCategoryService({
      pool: { connect: async () => client },
    }).updateCategory(ID, { name: "Makeup", displayOrder: 0, version: 1 }, ID),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "CATEGORY_CONCURRENCY_CONFLICT");
      return true;
    }
  );
  assert.ok(
    statements.findIndex((sql) => sql.includes("pg_advisory_xact_lock")) <
      statements.findIndex((sql) => sql.startsWith("UPDATE catalog_categories"))
  );
  assert.ok(statements.includes("ROLLBACK"));
});

test("a missing category parent is a controlled conflict", async () => {
  const client = {
    query: async (sql) => {
      if (sql.startsWith("INSERT INTO catalog_categories")) {
        const error = new Error("synthetic foreign-key failure");
        error.code = "23503";
        throw error;
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  await assert.rejects(
    createCatalogCategoryService({
      pool: { connect: async () => client },
    }).createCategory({ name: "Synthetic", parentId: ID, displayOrder: 0 }, ID),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "CATEGORY_PARENT_CONFLICT");
      return true;
    }
  );
});

test("category deletion checks products before children and preserves exact guidance", async () => {
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql);
      if (sql.includes("SELECT id,name,version,is_active"))
        return {
          rows: [{ id: ID, name: "Makeup", version: 2, is_active: false }],
          rowCount: 1,
        };
      if (sql.includes("FROM catalog_products WHERE category_id"))
        return { rows: [{ value: true }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  await assert.rejects(
    createCatalogCategoryService({
      pool: { connect: async () => client },
    }).deleteCategory(ID, { version: 2 }, ID),
    (error) =>
      error.code === "CATEGORY_DELETE_HAS_PRODUCTS" &&
      error.message ===
        "This Category can’t be deleted because products are assigned to it. Reassign or unassign those products first."
  );
  assert.equal(
    statements.some((sql) =>
      sql.includes("FROM catalog_categories WHERE parent_id")
    ),
    false
  );
  assert.ok(statements.some((sql) => sql.includes("pg_advisory_xact_lock")));
  assert.ok(statements.includes("ROLLBACK"));
});

test("archived unused Brand deletion is versioned, audited, and transactional", async () => {
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql);
      if (sql.includes("SELECT id,name,version,is_active"))
        return {
          rows: [{ id: ID, name: "Cosmic", version: 3, is_active: false }],
          rowCount: 1,
        };
      if (sql.includes("SELECT EXISTS"))
        return { rows: [{ value: false }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  await createCatalogBrandService({
    pool: { connect: async () => client },
  }).deleteBrand(ID, { version: 3 }, ID);
  assert.ok(
    statements.some((sql) => sql.startsWith("DELETE FROM catalog_brands"))
  );
  assert.ok(statements.some((sql) => sql.includes("INSERT INTO audit_events")));
  assert.ok(statements.includes("COMMIT"));
});
