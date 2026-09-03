import test from "node:test";
import assert from "node:assert/strict";
import {
  up,
  down,
} from "../db/migrations/020_configurable_and_custom_set_model.js";

function recorder() {
  const calls = [];
  const pgm = new Proxy(
    { func: (value) => value },
    {
      get(target, key) {
        if (key in target) return target[key];
        return (...args) => calls.push([key, ...args]);
      },
    }
  );
  return { pgm, calls };
}

test("migration 020 defines guarded Custom Set groups and immutable order snapshots", async () => {
  const { pgm, calls } = recorder();
  await up(pgm);
  const sql = calls
    .filter(([name]) => name === "sql")
    .map(([, value]) => value)
    .join("\n");
  assert.match(sql, /custom_set_component_groups/);
  assert.match(sql, /custom_set_group_choices/);
  assert.ok(
    calls.some(
      ([name, table, constraint, definition]) =>
        name === "addConstraint" &&
        table === "order_items" &&
        constraint === "order_items_sku_snapshot_check" &&
        /set_type_snapshot='custom' OR sku_snapshot IS NOT NULL/.test(
          definition.check
        )
    )
  );
  assert.match(sql, /mode_conversion/);
  assert.match(
    sql,
    /Migration 020 cannot convert a Custom Set with parent inventory/
  );
  assert.ok(
    calls.some(
      ([name, table]) =>
        name === "createTable" && table === "custom_set_component_groups"
    )
  );
});

test("migration 020 down refuses lossy Custom Set or null-SKU order rollback", async () => {
  const { pgm, calls } = recorder();
  await down(pgm);
  const sql = calls
    .filter(([name]) => name === "sql")
    .map(([, value]) => value)
    .join("\n");
  assert.match(sql, /count\(\*\).*<>1/s);
  assert.match(sql, /sku_snapshot IS NULL/);
  assert.match(
    sql,
    /sellable_mode='configurable' AND base_price_cents IS NULL/
  );
  assert.match(
    sql,
    /rollback would lose Custom Set choice or order snapshot data/
  );
});
