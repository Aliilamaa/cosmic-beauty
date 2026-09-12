import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_ROLE,
  EXECUTE_GRANTS,
  EXPECTED_MIGRATIONS,
  INTERNAL_RELATIONS,
  TABLE_GRANTS,
  assertNoInheritedDatabaseEnvironment,
  buildPrivilegeStatements,
  createRunnerTransactionClient,
  migrationRunnerOptions,
  runSchemaOffline,
  validateMigrationEntries,
} from "./schemaBootstrap.js";

const safeMigration = (name) => ({
  name,
  source:
    name === "003_catalog_categories_brands.js"
      ? 'import { randomUUID } from "node:crypto";\nexport async function up(pgm) { pgm.sql("SELECT 1") }'
      : 'export async function up(pgm) { pgm.sql("SELECT 1") }',
});

test("SchemaOffline accepts the reviewed real migration and evidence inventory", async () => {
  const result = await runSchemaOffline({ environment: {} });
  assert.deepEqual(result, {
    migrations: 26,
    applicationRelations: Object.keys(TABLE_GRANTS).length,
    retainedRelations: 3,
  });
});

test("migration validation accepts only 001-026 in exact order", () => {
  const valid = EXPECTED_MIGRATIONS.map(safeMigration);
  assert.doesNotThrow(() => validateMigrationEntries(valid));
  assert.throws(
    () => validateMigrationEntries(valid.toReversed()),
    /exact order/u
  );
  assert.throws(
    () =>
      validateMigrationEntries([...valid, safeMigration("027_unreviewed.js")]),
    /exact order/u
  );
});

test("migration validation rejects transaction opt-outs and external effects", () => {
  const cases = [
    "pgm.noTransaction()",
    'pgm.sql("COMMIT;")',
    'import fs from "node:fs"',
    'await import("node:https")',
    "process.env.DB_NAME",
    'fetch("https://example.com")',
    'require("child_process")',
  ];
  for (const source of cases) {
    const entries = EXPECTED_MIGRATIONS.map(safeMigration);
    entries[0] = {
      name: entries[0].name,
      source: `export async function up(pgm) { ${source}; pgm.sql("SELECT 1") }`,
    };
    assert.throws(() => validateMigrationEntries(entries));
  }
});

test("inherited database and Node preload variables fail closed", () => {
  for (const name of [
    "DB_HOST",
    "DB_EXTRA",
    "TEST_DB_NAME",
    "TEST_DB_EXTRA",
    "NODE_OPTIONS",
    "NODE_PATH",
  ]) {
    assert.throws(
      () => assertNoInheritedDatabaseEnvironment({ [name]: "unsafe" }),
      new RegExp(name, "u")
    );
  }
  assert.doesNotThrow(() =>
    assertNoInheritedDatabaseEnvironment({ DB_HOST: "", PATH: "allowed" })
  );
});

test("grant manifest excludes ledger and retained migration tables", () => {
  for (const relation of INTERNAL_RELATIONS)
    assert.equal(Object.hasOwn(TABLE_GRANTS, relation), false);
  assert.deepEqual(TABLE_GRANTS.product_set_components, ["SELECT"]);
  assert.deepEqual(TABLE_GRANTS.catalog_skus, [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
  ]);
  assert.ok(TABLE_GRANTS.inventory_levels.includes("INSERT"));
  assert.deepEqual(EXECUTE_GRANTS, [
    "validate_product_activation_for(uuid)",
    "validate_set_integrity_for(uuid)",
    "validate_variant_integrity_for(uuid)",
  ]);
});

test("grant SQL is explicit, isolated and creates no future privileges", () => {
  const statements = buildPrivilegeStatements();
  const sql = statements.join(";\n");
  assert.match(
    sql,
    /REVOKE ALL PRIVILEGES ON DATABASE cosmic_beauty_test FROM PUBLIC/u
  );
  assert.match(sql, /GRANT CONNECT ON DATABASE cosmic_beauty_test/u);
  assert.match(sql, /GRANT USAGE ON SEQUENCE public\.orders_order_number_seq/u);
  assert.match(
    sql,
    /REVOKE ALL PRIVILEGES ON TABLE public\.pgmigrations FROM cosmic_beauty_test_app/u
  );
  assert.doesNotMatch(sql, /cosmic_beauty(?!_test)/u);
  assert.doesNotMatch(sql, /ALTER\s+DEFAULT\s+PRIVILEGES/iu);
  assert.doesNotMatch(sql, /ON\s+ALL\s+/iu);
  assert.ok(
    statements.every(
      (statement) =>
        statement.includes("cosmic_beauty_test") ||
        statement.includes("public.") ||
        statement.includes("SCHEMA public")
    )
  );
});

test("runner is forward-only, ordered, single-transaction and quiet", () => {
  const client = {};
  const options = migrationRunnerOptions(client);
  assert.equal(options.dbClient, client);
  assert.equal(options.direction, "up");
  assert.equal(options.count, 26);
  assert.equal(options.checkOrder, true);
  assert.equal(options.singleTransaction, true);
  assert.equal(options.verbose, false);
  assert.equal(options.migrationsTable, "pgmigrations");
  for (const method of ["debug", "info", "warn", "error"])
    assert.equal(options.logger[method]("secret"), undefined);
  assert.equal(APP_ROLE, "cosmic_beauty_test_app");
});

test("runner transaction adapter defers commit and preserves rollback", async () => {
  const queries = [];
  const transactionClient = createRunnerTransactionClient({
    query: async (query) => {
      queries.push(query);
      return { rows: [] };
    },
  });
  await transactionClient.query("BEGIN");
  await transactionClient.query("SELECT 1");
  await transactionClient.query("COMMIT");
  assert.equal(transactionClient.transactionOpen, true);
  assert.deepEqual(queries, ["SELECT 1"]);
  await transactionClient.query("ROLLBACK");
  assert.equal(transactionClient.transactionOpen, false);
  assert.deepEqual(queries, ["SELECT 1", "ROLLBACK"]);
});
