import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test, { after, before } from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createCatalogCategoryService } from "../services/catalogCategoryService.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
const REQUIRED_ROLE = "cosmic_beauty_app";
if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
)
  throw new Error("Disposable category database safety identity is invalid");

const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const migrationsDirectory = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);
const pool = new pg.Pool(databaseUrl);
const categoryService = createCatalogCategoryService({ pool });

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

// Taxonomy rows are retained records that the delete guard refuses to remove,
// so rebuilding the schema of this explicitly disposable database is the
// approved teardown. It can never run against a real database.
async function resetDisposableSchema() {
  if (
    process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
    process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
  )
    throw new Error("Refusing to reset a non-disposable database");
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate("up");
}

// Deliberately synthetic names: this suite never creates real Cosmic Beauty
// taxonomy.
const marker = `hier-${randomUUID().slice(0, 8)}`;
const actorId = "00000000-0000-4000-8000-000000000f09";
const level = Object.fromEntries(
  ["one", "two", "three", "four", "five", "other"].map((name) => [
    name,
    randomUUID(),
  ])
);

async function verifyTarget() {
  const identity = await pool.query(
    "SELECT current_database() database_name,current_user role_name"
  );
  assert.equal(identity.rows[0].database_name, REQUIRED_DATABASE);
  assert.equal(identity.rows[0].role_name, REQUIRED_ROLE);
  assert.equal(process.env.CONFIRM_DISPOSABLE_DATABASE, REQUIRED_DATABASE);
}

async function insertCategory(id, name, parentId, displayOrder = 0) {
  await pool.query(
    `INSERT INTO catalog_categories(id,name,parent_id,display_order)
     VALUES($1,$2,$3,$4)`,
    [id, `${name} ${marker}`, parentId, displayOrder]
  );
}

async function depthOf(id) {
  const result = await pool.query(
    `WITH RECURSIVE ancestors AS (
       SELECT id,parent_id,0 AS depth FROM catalog_categories WHERE id=$1
       UNION
       SELECT parent.id,parent.parent_id,child.depth+1
       FROM catalog_categories parent JOIN ancestors child ON child.parent_id=parent.id
     )
     SELECT max(depth)::integer AS depth FROM ancestors`,
    [id]
  );
  return result.rows[0].depth;
}

// Archiving is a paired state change: the archive check constraint refuses a
// half-archived row.
async function archive(id) {
  await pool.query(
    `UPDATE catalog_categories
        SET is_active=false,archived_at=now(),archived_by_user_id=$2
      WHERE id=$1`,
    [id, actorId]
  );
}

async function reactivate(id) {
  await pool.query(
    `UPDATE catalog_categories
        SET is_active=true,archived_at=NULL,archived_by_user_id=NULL
      WHERE id=$1`,
    [id]
  );
}

async function expectRejection(operation, pattern) {
  let failure;
  try {
    await operation();
  } catch (error) {
    failure = error;
  }
  assert.ok(failure, "expected the database to refuse this change");
  assert.match(failure.message, pattern);
}

before(async () => {
  await verifyTarget();
  await migrate("up");
  await pool.query(
    `INSERT INTO admin_users(id,name,username,email,role)
     VALUES($1,'Category Hierarchy Fixture','category_hierarchy_fixture',
            'category-hierarchy@example.test','admin')
     ON CONFLICT(id) DO NOTHING`,
    [actorId]
  );
});

after(async () => {
  // Hand the next suite the same clean schema this one was given.
  await resetDisposableSchema();
  await pool.end();
});

test("categories nest to arbitrary depth once 019 is applied", async () => {
  await insertCategory(level.one, "Level One", null, 0);
  await insertCategory(level.two, "Level Two", level.one);
  await insertCategory(level.three, "Level Three", level.two);
  await insertCategory(level.four, "Level Four", level.three);
  await insertCategory(level.five, "Level Five", level.four);
  await insertCategory(level.other, "Other Root", null, 1);

  assert.equal(await depthOf(level.five), 4);
  // The old model would have refused the third level outright.
  const chain = await pool.query(
    "SELECT count(*)::integer AS deep FROM catalog_categories child JOIN catalog_categories parent ON parent.id=child.parent_id WHERE parent.parent_id IS NOT NULL"
  );
  assert.ok(chain.rows[0].deep >= 3);
});

test("the database itself refuses every shape of cycle", async () => {
  await expectRejection(
    () =>
      pool.query("UPDATE catalog_categories SET parent_id=id WHERE id=$1", [
        level.three,
      ]),
    /cannot be its own parent/
  );
  // A -> B -> A, one level of indirection.
  await expectRejection(
    () =>
      pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
        level.two,
        level.three,
      ]),
    /beneath its own subcategory/
  );
  // A -> B -> C -> A, arbitrarily deep.
  await expectRejection(
    () =>
      pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
        level.two,
        level.five,
      ]),
    /beneath its own subcategory/
  );
  // Nothing was written by any of the refusals.
  const unchanged = await pool.query(
    "SELECT parent_id FROM catalog_categories WHERE id=$1",
    [level.two]
  );
  assert.equal(unchanged.rows[0].parent_id, level.one);
});

test("moving a category carries its whole subtree in one statement", async () => {
  const beforeMove = await pool.query(
    "SELECT count(*)::integer AS total FROM catalog_categories"
  );
  await pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
    level.three,
    level.other,
  ]);

  // An adjacency list moves a branch by moving its head: the descendants were
  // never touched, yet they moved with it.
  assert.equal(await depthOf(level.five), 3);
  const descendants = await pool.query(
    `WITH RECURSIVE subtree AS (
       SELECT id FROM catalog_categories WHERE id=$1
       UNION
       SELECT child.id FROM catalog_categories child JOIN subtree ON child.parent_id=subtree.id
     )
     SELECT count(*)::integer AS total FROM subtree`,
    [level.other]
  );
  assert.equal(descendants.rows[0].total, 4);
  const afterMove = await pool.query(
    "SELECT count(*)::integer AS total FROM catalog_categories"
  );
  assert.equal(afterMove.rows[0].total, beforeMove.rows[0].total);

  await pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
    level.three,
    level.two,
  ]);
  assert.equal(await depthOf(level.five), 4);
});

test("sibling name uniqueness is re-evaluated when a category moves", async () => {
  const collision = randomUUID();
  await insertCategory(collision, "Level Five", level.other);
  // "Level Five" already exists under Level Four, so the move collides.
  await expectRejection(
    () =>
      pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
        collision,
        level.four,
      ]),
    /catalog_categories_sibling_name_unique|duplicate key/
  );
  // Taxonomy rows are retained records, so the rejected mover simply stays
  // where it was rather than being deleted.
  const stayed = await pool.query(
    "SELECT parent_id FROM catalog_categories WHERE id=$1",
    [collision]
  );
  assert.equal(stayed.rows[0].parent_id, level.other);
});

test("an active category always has an active ancestor chain, at any depth", async () => {
  // The immediate-parent check the product activation validators use is
  // equivalent to a full ancestor walk, because rules 4 and 5 hold at every
  // level. This is the invariant those untouched migrations rely on.
  async function checksAgree() {
    const result = await pool.query(
      `WITH immediate AS (
         SELECT category.id,
                category.is_active AND (category.parent_id IS NULL OR parent.is_active) AS passes
         FROM catalog_categories category
         LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
       ), chain AS (
         SELECT category.id,
                NOT EXISTS (
                  WITH RECURSIVE ancestors AS (
                    SELECT id,parent_id,is_active FROM catalog_categories WHERE id=category.id
                    UNION
                    SELECT parent.id,parent.parent_id,parent.is_active
                    FROM catalog_categories parent
                    JOIN ancestors child ON child.parent_id=parent.id
                  )
                  SELECT 1 FROM ancestors WHERE NOT is_active
                ) AS passes
         FROM catalog_categories category
       )
       SELECT count(*)::integer AS disagreements
       FROM immediate JOIN chain ON chain.id=immediate.id
       WHERE immediate.passes IS DISTINCT FROM chain.passes`
    );
    return result.rows[0].disagreements;
  }
  assert.equal(await checksAgree(), 0, "all active");

  // Archiving must happen from the leaves up; a branch with active children
  // cannot be archived out from under them.
  await expectRejection(
    () => archive(level.two),
    /Archive active subcategories first/
  );
  for (const id of [level.five, level.four, level.three]) await archive(id);
  assert.equal(await checksAgree(), 0, "archived from the leaves up");

  // And a deep category cannot be reactivated while an ancestor is archived.
  await expectRejection(
    () => reactivate(level.five),
    /requires an active parent/
  );
  for (const id of [level.three, level.four, level.five]) await reactivate(id);
});

test("Admin counts and Shop filtering agree about the whole subtree", async () => {
  const productId = randomUUID();
  await pool.query(
    `INSERT INTO catalog_products
      (id,name,slug,base_price_cents,category_id,created_by_user_id,updated_by_user_id)
     VALUES($1,$2,$3,1500,$4,$5,$5)`,
    [
      productId,
      `Deep Product ${marker}`,
      `deep-product-${marker}`,
      level.five,
      actorId,
    ]
  );

  const categories = await categoryService.listCategories();
  const byId = new Map(categories.map((category) => [category.id, category]));
  // Every ancestor counts the depth-5 product, not just its immediate parent.
  for (const id of [level.one, level.two, level.three, level.four, level.five])
    assert.equal(byId.get(id).draftProductCount, 1, `counted at ${id}`);
  // An unrelated branch does not.
  assert.equal(byId.get(level.other).draftProductCount, 0);

  // The descendant CTE Shop filters with resolves the same product from the
  // root, which is why the two figures now agree.
  const shop = await pool.query(
    `SELECT count(*)::integer AS total FROM catalog_products
      WHERE category_id IN (
        WITH RECURSIVE descendants AS (
          SELECT id FROM catalog_categories WHERE id=$1 AND is_active
          UNION ALL
          SELECT child.id FROM catalog_categories child
          JOIN descendants parent ON child.parent_id=parent.id
          WHERE child.is_active
        )
        SELECT id FROM descendants
      )`,
    [level.one]
  );
  assert.equal(shop.rows[0].total, 1);
});

test("the 019 rollback refuses to strand deep categories, then succeeds once shallow", async () => {
  // 020 is the current head; step across it before exercising 019 itself.
  await migrate("down", 1);
  await assert.rejects(
    migrate("down", 1),
    /Migration 019 rollback would leave categories nested deeper/
  );
  // Refusing changed nothing: the tree is intact and still unlimited.
  assert.equal(await depthOf(level.five), 4);

  // Flatten by moving the deep branches to the top level -- no category is
  // deleted -- and the rollback is then honest and safe.
  for (const id of [level.five, level.four, level.three])
    await pool.query(
      "UPDATE catalog_categories SET parent_id=NULL WHERE id=$1",
      [id]
    );
  await migrate("down", 1);

  // The legacy one-subcategory-level rule is back exactly as 003 wrote it.
  await expectRejection(
    () =>
      pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
        level.three,
        level.two,
      ]),
    /Categories support only one subcategory level/
  );

  await migrate("up", 1);
  // And 019 restores unlimited nesting without any data conversion.
  await pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
    level.three,
    level.two,
  ]);
  await pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
    level.four,
    level.three,
  ]);
  await pool.query("UPDATE catalog_categories SET parent_id=$2 WHERE id=$1", [
    level.five,
    level.four,
  ]);
  assert.equal(await depthOf(level.five), 4);
  await migrate("up", 1);
});
