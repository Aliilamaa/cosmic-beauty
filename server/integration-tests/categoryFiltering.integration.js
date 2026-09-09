import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";

import { config as loadEnvironment } from "dotenv";
import pg from "pg";

import { categoryDescendantIdsSql } from "../utils/catalogCategorySql.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
) {
  throw new Error("Disposable category-filter database identity is invalid");
}

const pool = new pg.Pool({
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
});

after(async () => pool.end());

const CATEGORY = {
  makeup: "10000000-0000-4000-8000-000000000001",
  lips: "10000000-0000-4000-8000-000000000002",
  gloss: "10000000-0000-4000-8000-000000000003",
  lipstick: "10000000-0000-4000-8000-000000000004",
  liquid: "10000000-0000-4000-8000-000000000005",
  inactive: "10000000-0000-4000-8000-000000000006",
  unrelated: "10000000-0000-4000-8000-000000000007",
};

test("recursive category filtering returns each subtree exactly once", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const identity = await client.query(
      "SELECT current_database() database,current_user role"
    );
    assert.equal(identity.rows[0].database, REQUIRED_DATABASE);

    await client.query(`
      CREATE TEMP TABLE catalog_categories(
        id uuid PRIMARY KEY,
        parent_id uuid,
        is_active boolean NOT NULL
      ) ON COMMIT DROP;
      CREATE TEMP TABLE catalog_products(
        id uuid PRIMARY KEY,
        name text NOT NULL,
        status text NOT NULL,
        category_id uuid NOT NULL
      ) ON COMMIT DROP;
    `);
    await client.query(
      `INSERT INTO catalog_categories(id,parent_id,is_active) VALUES
       ($1,NULL,true),($2,$1,true),($3,$2,true),($4,$2,true),
       ($5,$4,true),($6,$2,false),($7,NULL,true)`,
      Object.values(CATEGORY)
    );
    await client.query(
      `INSERT INTO catalog_products(id,name,status,category_id) VALUES
       ('20000000-0000-4000-8000-000000000001','Makeup product','active',$1),
       ('20000000-0000-4000-8000-000000000002','Lips product','active',$2),
       ('20000000-0000-4000-8000-000000000003','Gloss product','draft',$3),
       ('20000000-0000-4000-8000-000000000004','Lipstick product','active',$4),
       ('20000000-0000-4000-8000-000000000005','Liquid product','active',$5),
       ('20000000-0000-4000-8000-000000000006','Inactive branch product','active',$6),
       ('20000000-0000-4000-8000-000000000007','Unrelated product','active',$7),
       ('20000000-0000-4000-8000-000000000008','Archived liquid','archived',$5)`,
      Object.values(CATEGORY)
    );

    async function names(rootId, { activeOnly = false, status = null } = {}) {
      const statusSql = status
        ? "product.status=$2"
        : "product.status<>'archived'";
      const values = status ? [rootId, status] : [rootId];
      const result = await client.query(
        `SELECT product.name
           FROM catalog_products product
          WHERE ${statusSql}
            AND product.category_id IN (${categoryDescendantIdsSql("$1", {
              activeOnly,
            })})
          ORDER BY product.name`,
        values
      );
      return result.rows.map((row) => row.name);
    }

    assert.deepEqual(await names(CATEGORY.makeup), [
      "Gloss product",
      "Inactive branch product",
      "Lips product",
      "Lipstick product",
      "Liquid product",
      "Makeup product",
    ]);
    assert.deepEqual(await names(CATEGORY.lips), [
      "Gloss product",
      "Inactive branch product",
      "Lips product",
      "Lipstick product",
      "Liquid product",
    ]);
    assert.deepEqual(await names(CATEGORY.lipstick), [
      "Lipstick product",
      "Liquid product",
    ]);
    assert.deepEqual(await names(CATEGORY.liquid), ["Liquid product"]);
    assert.deepEqual(
      await names(CATEGORY.lips, { activeOnly: true, status: "active" }),
      ["Lips product", "Lipstick product", "Liquid product"]
    );

    const page = await client.query(
      `SELECT product.name,count(*) OVER()::integer total
         FROM catalog_products product
        WHERE product.status<>'archived'
          AND product.category_id IN (${categoryDescendantIdsSql("$1")})
        ORDER BY product.name
        LIMIT 2 OFFSET 2`,
      [CATEGORY.lips]
    );
    assert.equal(page.rows.length, 2);
    assert.ok(page.rows.every((row) => row.total === 5));
    assert.equal(new Set(page.rows.map((row) => row.name)).size, 2);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
});
