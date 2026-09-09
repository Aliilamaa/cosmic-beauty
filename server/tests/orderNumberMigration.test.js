import assert from "node:assert/strict";
import test from "node:test";

import { down, up } from "../db/migrations/025_friendly_order_numbers.js";

function capture(run) {
  const statements = [];
  run({ sql: (statement) => statements.push(statement) });
  return statements.join("\n");
}

test("migration 025 assigns stable positive unique Order numbers", () => {
  const sql = capture(up);
  assert.match(sql, /CREATE SEQUENCE orders_order_number_seq AS bigint/);
  assert.match(
    sql,
    /row_number\(\) OVER \(ORDER BY placed_at,id\)::bigint order_number/
  );
  assert.match(sql, /ALTER COLUMN order_number SET NOT NULL/);
  assert.match(
    sql,
    /ALTER COLUMN order_number SET DEFAULT nextval\('orders_order_number_seq'\)/
  );
  assert.match(sql, /CHECK\(order_number>0\)/);
  assert.match(sql, /UNIQUE\(order_number\)/);
});

test("migration 025 rollback removes the friendly number and its owned sequence", () => {
  const sql = capture(down);
  assert.match(sql, /DROP CONSTRAINT orders_order_number_unique/);
  assert.match(sql, /DROP CONSTRAINT orders_order_number_positive/);
  assert.match(sql, /DROP COLUMN order_number/);
});
