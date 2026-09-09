import assert from "node:assert/strict";
import test from "node:test";

import { createCatalogProductService } from "../services/catalogProductService.js";
import { categoryDescendantIdsSql } from "../utils/catalogCategorySql.js";

const LIPS_ID = "10000000-0000-4000-8000-000000000002";

test("the canonical category filter walks every descendant without a depth cap", () => {
  const adminSql = categoryDescendantIdsSql("$2");
  assert.match(adminSql, /WITH RECURSIVE descendants AS/);
  assert.match(adminSql, /root\.id=\$2/);
  assert.match(
    adminSql,
    /JOIN descendants parent ON child\.parent_id=parent\.id/
  );
  assert.match(adminSql, /\bUNION\b/);
  assert.doesNotMatch(
    adminSql,
    /UNION ALL|depth|root\.is_active|child\.is_active/
  );

  const storefrontSql = categoryDescendantIdsSql("$1", {
    activeOnly: true,
  });
  assert.match(storefrontSql, /root\.id=\$1 AND root\.is_active/);
  assert.match(storefrontSql, /WHERE child\.is_active/);
  assert.throws(
    () => categoryDescendantIdsSql(LIPS_ID),
    /must be a SQL parameter/
  );
});

test("Admin Products applies the recursive category set to page and count queries", async () => {
  const calls = [];
  const pool = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes("count(*)::integer total")) {
        return { rowCount: 1, rows: [{ total: 5 }] };
      }
      return { rowCount: 0, rows: [] };
    },
  };
  const result = await createCatalogProductService({ pool }).listProducts({
    status: "active",
    categoryId: LIPS_ID,
    page: "2",
    pageSize: "2",
  });

  assert.deepEqual(result.pagination, {
    page: 2,
    pageSize: 2,
    total: 5,
    totalPages: 3,
  });
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.match(
      call.sql,
      /product\.category_id IN \(WITH RECURSIVE descendants/
    );
    assert.match(call.sql, /product\.status=\$1/);
    assert.match(call.sql, /root\.id=\$2/);
  }
  assert.deepEqual(calls[0].values, ["active", LIPS_ID, 2, 2]);
  assert.deepEqual(calls[1].values, ["active", LIPS_ID]);
});
