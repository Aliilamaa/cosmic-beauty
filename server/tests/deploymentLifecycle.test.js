import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../app.js";
import { loadConfig } from "../config/env.js";
import {
  CHECKED_TABLE_PRIVILEGES,
  RUNTIME_RELATIONS,
  RUNTIME_ROUTINE_EXECUTE,
  RUNTIME_SEQUENCE_PRIVILEGES,
  RUNTIME_TABLE_PRIVILEGES,
  RUNTIME_VIEW_PRIVILEGES,
  LEDGER_TABLE_PRIVILEGES,
} from "../config/readinessManifest.js";
import {
  canonicalRoutineSignature,
  createDeadline,
  createDeploymentReadinessService,
} from "../services/deploymentReadinessService.js";
import { startRuntime } from "../runtime.js";

/* Deployment lifecycle.
 *
 * Everything here is offline: the pool, the storage adapter and the process exit are
 * fakes. No PostgreSQL, no R2, no Resend, no production server. The HTTP pieces bind
 * 127.0.0.1:0, matching the existing suite.
 */

const ENVIRONMENT = {
  NODE_ENV: "development",
  ADMIN_COOKIE_SAME_SITE: "lax",
  AUTH_RATE_LIMIT_HMAC_KEY: "12345678901234567890123456789012",
  DB_HOST: "localhost",
  DB_PORT: "5432",
  DB_NAME: "cosmic_beauty",
  DB_USER: "cosmic_beauty_app",
  DB_PASSWORD: "test-password",
  CATALOG_IMAGE_STORAGE_DIR: "C:\\test-data\\catalog-images",
  CONTENT_IMAGE_STORAGE_DIR: "C:\\test-data\\content-images",
  EMAIL_PROVIDER: "disabled",
};

const PRODUCTION_ENVIRONMENT = {
  ...ENVIRONMENT,
  NODE_ENV: "production",
  APP_ENV: "production",
  TRUST_PROXY_MODE: "loopback",
  CLIENT_URL: "https://example.com",
  DB_NAME: "cosmic_beauty_prod",
  IMAGE_STORAGE_PROVIDER: "r2",
  R2_ACCOUNT_ID: "abc123def456",
  R2_IMAGE_BUCKET: "cosmic-beauty-images",
  R2_ACCESS_KEY_ID: "synthetic-access-key-id",
  R2_SECRET_ACCESS_KEY: "synthetic-secret-access-key",
};

const MIGRATIONS = Array.from(
  { length: 26 },
  (_value, index) => `${String(index + 1).padStart(3, "0")}_migration.js`
);
const APPLIED = MIGRATIONS.map((name) => name.slice(0, -3));

const PRIVILEGE_COLUMNS = {
  SELECT: "p_select",
  INSERT: "p_insert",
  UPDATE: "p_update",
  DELETE: "p_delete",
  TRUNCATE: "p_truncate",
};

/* The routine rows the readiness query returns: the three manifested helpers
/* Catalog-shaped routine rows, written out literally.
 *
 * Deliberately NOT generated from RUNTIME_ROUTINE_EXECUTE: the previous fixture built
 * itself from the same constant the assertion compares against, so both sides agreed
 * by construction and a rendering defect was structurally invisible. These rows carry
 * what pg_proc actually yields -- a bare proname and an array of formatted input
 * types -- plus a decoy identity_arguments field carrying the parameter name, which
 * the service must never read. */
const HELPER_ROUTINES = [
  {
    name: "validate_product_activation_for",
    argument_types: ["uuid"],
    identity_arguments: "product_uuid uuid",
  },
  {
    name: "validate_set_integrity_for",
    argument_types: ["uuid"],
    identity_arguments: "product_uuid uuid",
  },
  {
    name: "validate_variant_integrity_for",
    argument_types: ["uuid"],
    identity_arguments: "product_uuid uuid",
  },
];

const TRIGGER_ROUTINES = [
  { name: "sync_catalog_sku", argument_types: [], identity_arguments: "" },
  {
    name: "ensure_variant_inventory",
    argument_types: [],
    identity_arguments: "",
  },
  { name: "enforce_set_integrity", argument_types: [], identity_arguments: "" },
  {
    name: "enforce_variant_integrity",
    argument_types: [],
    identity_arguments: "",
  },
];

const routineRow = (base, overrides = {}) => ({
  ...base,
  argument_types: [...base.argument_types],
  role_executable: false,
  public_executable: false,
  prosecdef: false,
  ...overrides,
});

function healthyRoutines() {
  return [
    ...HELPER_ROUTINES.map((r) => routineRow(r, { role_executable: true })),
    ...TRIGGER_ROUTINES.map((r) => routineRow(r)),
  ];
}

const findRoutine = (catalog, name) =>
  catalog.routines.find((r) => r.name === name);

/* A catalog shaped exactly as a correctly provisioned production database would be,
   so every failure case below is a single deliberate deviation from it. */
function healthyCatalog(overrides = {}) {
  const relations = RUNTIME_RELATIONS.map((relation) => {
    const held = new Set(relation.privileges);
    const row = { relname: relation.name, relkind: relation.kind };
    for (const privilege of CHECKED_TABLE_PRIVILEGES) {
      row[PRIVILEGE_COLUMNS[privilege]] = held.has(privilege);
    }
    return row;
  });
  const sequences = Object.entries(RUNTIME_SEQUENCE_PRIVILEGES).map(
    ([name, privileges]) => ({
      relname: name,
      p_usage: privileges.includes("USAGE"),
      p_select: privileges.includes("SELECT"),
      p_update: privileges.includes("UPDATE"),
    })
  );
  return {
    identity: {
      database_name: "cosmic_beauty_prod",
      current_role_name: "cosmic_beauty_app",
      session_role_name: "cosmic_beauty_app",
    },
    attributes: {
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
    },
    memberships: [],
    schema: { usage_granted: true, create_granted: false },
    owned: [],
    routines: healthyRoutines(),
    relations,
    sequences,
    applied: APPLIED,
    ...overrides,
  };
}

let routineQuerySql = null;

function fakePool(catalog, { onQuery } = {}) {
  const queries = [];
  const released = [];
  const client = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (onQuery) {
        const override = await onQuery(sql, values);
        if (override !== undefined) return override;
      }
      if (sql.startsWith("SET statement_timeout"))
        return { rowCount: 0, rows: [] };
      if (sql === "SELECT 1") return { rowCount: 1, rows: [{ "?column?": 1 }] };
      if (sql.includes("SELECT NOW()"))
        return { rowCount: 1, rows: [{ now: new Date() }] };
      if (sql.includes("current_database()"))
        return { rowCount: 1, rows: [catalog.identity] };
      if (sql.includes("rolsuper"))
        return { rowCount: 1, rows: [catalog.attributes] };
      if (sql.includes("pg_has_role"))
        return {
          rowCount: catalog.memberships.length,
          rows: catalog.memberships,
        };
      if (sql.includes("has_schema_privilege"))
        return { rowCount: 1, rows: [catalog.schema] };
      if (sql.includes("c.relowner ="))
        return { rowCount: catalog.owned.length, rows: catalog.owned };
      if (sql.includes("proargtypes")) {
        routineQuerySql = sql;
        return { rowCount: catalog.routines.length, rows: catalog.routines };
      }
      if (sql.includes("has_any_column_privilege"))
        return { rowCount: catalog.relations.length, rows: catalog.relations };
      if (sql.includes("has_sequence_privilege"))
        return { rowCount: catalog.sequences.length, rows: catalog.sequences };
      if (sql.includes("FROM public.pgmigrations"))
        return {
          rowCount: catalog.applied.length,
          rows: catalog.applied.map((name) => ({ name })),
        };
      return { rowCount: 0, rows: [] };
    },
    release(error) {
      released.push(error ?? null);
    },
  };
  return {
    queries,
    released,
    client,
    ended: false,
    async connect() {
      return client;
    },
    async query(sql, values) {
      return client.query(sql, values);
    },
    async end() {
      this.ended = true;
    },
  };
}

function fakeStorage() {
  const objects = new Map();
  return {
    objects,
    initialize: async () => {},
    put: async (key, body) => {
      objects.set(key, Buffer.from(body));
    },
    read: async (key) => {
      if (!objects.has(key)) throw new Error("missing");
      return objects.get(key);
    },
    delete: async (key) => {
      objects.delete(key);
    },
    exists: async (key) => objects.has(key),
  };
}

function readinessService(catalog, options = {}) {
  const pool = options.pool ?? fakePool(catalog, options);
  const storage = options.storage ?? fakeStorage();
  const service = createDeploymentReadinessService({
    pool,
    config: options.config ?? loadConfig(PRODUCTION_ENVIRONMENT),
    imageStorage: storage,
    listMigrationFiles: async () => options.files ?? MIGRATIONS,
  });
  return { service, pool, storage };
}

async function verify(catalog, options = {}) {
  const context = readinessService(catalog, options);
  const deadline = createDeadline(options.deadlineMilliseconds ?? 10_000);
  try {
    await context.service.verify(deadline);
    return { ok: true, context };
  } catch (error) {
    return { ok: false, reason: error.reason ?? error.message, context };
  } finally {
    deadline.dispose();
  }
}

// ---------------------------------------------------------------- manifest

test("the manifest covers 46 tables and 1 view", () => {
  assert.equal(Object.keys(RUNTIME_TABLE_PRIVILEGES).length, 46);
  assert.equal(Object.keys(RUNTIME_VIEW_PRIVILEGES).length, 1);
  assert.equal(RUNTIME_VIEW_PRIVILEGES.product_set_components.length, 1);
  // Orphaned by migration 020's rename: it must hold nothing at all.
  assert.deepEqual(
    RUNTIME_TABLE_PRIVILEGES.migration_020_legacy_product_set_components,
    []
  );
  assert.deepEqual(RUNTIME_SEQUENCE_PRIVILEGES.orders_order_number_seq, [
    "USAGE",
  ]);
  assert.deepEqual(RUNTIME_SEQUENCE_PRIVILEGES.pgmigrations_id_seq, []);
});

test("a correctly provisioned production database is ready", async () => {
  const result = await verify(healthyCatalog());
  assert.ok(result.ok, result.reason);
});

// ------------------------------------------------------- relation privileges

test("a missing required privilege fails", async () => {
  const catalog = healthyCatalog();
  const row = catalog.relations.find((entry) => entry.relname === "orders");
  row.p_insert = false;
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.match(result.reason, /orders lacks required INSERT/);
});

test("every kind of excess DML privilege fails", async () => {
  for (const privilege of ["SELECT", "UPDATE", "DELETE"]) {
    const catalog = healthyCatalog();
    // audit_events is INSERT-only, so any of these is pure excess.
    const row = catalog.relations.find(
      (entry) => entry.relname === "audit_events"
    );
    row[PRIVILEGE_COLUMNS[privilege]] = true;
    const result = await verify(catalog);
    assert.equal(result.ok, false, `${privilege} excess was accepted`);
    assert.match(
      result.reason,
      new RegExp(`audit_events holds excess ${privilege}`)
    );
  }
  const extraInsert = healthyCatalog();
  extraInsert.relations.find(
    (entry) => entry.relname === "product_slug_history"
  ).p_insert = true;
  const result = await verify(extraInsert);
  assert.equal(result.ok, false);
  assert.match(result.reason, /product_slug_history holds excess INSERT/);
});

test("a column-level-only grant counts as excess", async () => {
  const catalog = healthyCatalog();
  /* has_any_column_privilege reports true for a grant on a single column, which is
     exactly why it is used instead of has_table_privilege. */
  catalog.relations.find((entry) => entry.relname === "audit_events").p_select =
    true;
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.match(result.reason, /audit_events holds excess SELECT/);
});

test("TRUNCATE is forbidden on every relation", async () => {
  const catalog = healthyCatalog();
  catalog.relations.find((entry) => entry.relname === "orders").p_truncate =
    true;
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.match(result.reason, /orders holds excess TRUNCATE/);
});

test("the legacy migration-020 table must hold nothing", async () => {
  const catalog = healthyCatalog();
  catalog.relations.find(
    (entry) => entry.relname === "migration_020_legacy_product_set_components"
  ).p_select = true;
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.match(
    result.reason,
    /migration_020_legacy_product_set_components holds excess SELECT/
  );
});

test("a relation whose relkind changed fails", async () => {
  const asTable = healthyCatalog();
  asTable.relations.find(
    (entry) => entry.relname === "product_set_components"
  ).relkind = "r";
  const viewBecameTable = await verify(asTable);
  assert.equal(viewBecameTable.ok, false);
  assert.match(
    viewBecameTable.reason,
    /product_set_components is relkind r, expected v/
  );

  const asView = healthyCatalog();
  asView.relations.find((entry) => entry.relname === "orders").relkind = "v";
  const tableBecameView = await verify(asView);
  assert.equal(tableBecameView.ok, false);
  assert.match(tableBecameView.reason, /orders is relkind v, expected r/);
});

test("an unmanifested or absent relation fails", async () => {
  const extra = healthyCatalog();
  extra.relations.push({
    relname: "surprise_table",
    relkind: "r",
    p_select: true,
    p_insert: false,
    p_update: false,
    p_delete: false,
    p_truncate: false,
  });
  const unlisted = await verify(extra);
  assert.equal(unlisted.ok, false);
  assert.match(unlisted.reason, /surprise_table is absent from the manifest/);

  const missing = healthyCatalog();
  missing.relations = missing.relations.filter(
    (entry) => entry.relname !== "orders"
  );
  const absent = await verify(missing);
  assert.equal(absent.ok, false);
  assert.match(absent.reason, /relation orders is absent/);
});

// ------------------------------------------------------------------ schema

test("schema USAGE is required and CREATE is forbidden", async () => {
  const noUsage = healthyCatalog();
  noUsage.schema = { usage_granted: false, create_granted: false };
  assert.match((await verify(noUsage)).reason, /lacks USAGE on schema public/);

  const withCreate = healthyCatalog();
  withCreate.schema = { usage_granted: true, create_granted: true };
  assert.match(
    (await verify(withCreate)).reason,
    /holds CREATE on schema public/
  );
});

// ------------------------------------------------------- role and ownership

test("any role membership fails, however it is reachable", async () => {
  for (const rolname of [
    "cosmic_beauty_migrator", // direct
    "some_intermediate_role", // transitive
    "noinherit_but_settable", // NOINHERIT yet SET ROLE-able
    "pg_read_all_data", // predefined
  ]) {
    const catalog = healthyCatalog();
    catalog.memberships = [{ rolname }];
    const result = await verify(catalog);
    assert.equal(result.ok, false, `${rolname} membership was accepted`);
    assert.match(result.reason, new RegExp(`member of ${rolname}`));
  }
});

test("every privileged role attribute fails", async () => {
  for (const attribute of [
    "rolsuper",
    "rolcreatedb",
    "rolcreaterole",
    "rolreplication",
    "rolbypassrls",
  ]) {
    const catalog = healthyCatalog();
    catalog.attributes = { ...catalog.attributes, [attribute]: true };
    const result = await verify(catalog);
    assert.equal(result.ok, false, `${attribute} was accepted`);
    assert.match(result.reason, new RegExp(attribute));
  }
});

test("owning any relation in public fails", async () => {
  const catalog = healthyCatalog();
  catalog.owned = [{ relname: "orders" }];
  assert.match((await verify(catalog)).reason, /runtime role owns orders/);
});

// ---------------------------------------------------------------- routines

// ------------------------------------------- canonical signature builder

test("a catalog row canonicalizes to the manifest form, ignoring parameter names", () => {
  /* The exact shape pg_proc yields for the helper whose parameter is named
     product_uuid. The name must not reach the identity. */
  const row = {
    name: "validate_set_integrity_for",
    argument_types: ["uuid"],
    identity_arguments: "product_uuid uuid",
  };
  assert.equal(
    canonicalRoutineSignature(row),
    "validate_set_integrity_for(uuid)"
  );
  assert.ok(RUNTIME_ROUTINE_EXECUTE.includes(canonicalRoutineSignature(row)));
});

test("renaming a parameter does not change the canonical signature", () => {
  const a = {
    name: "f",
    argument_types: ["uuid"],
    identity_arguments: "product_uuid uuid",
  };
  const b = {
    name: "f",
    argument_types: ["uuid"],
    identity_arguments: "id uuid",
  };
  const c = { name: "f", argument_types: ["uuid"], identity_arguments: "uuid" };
  assert.equal(canonicalRoutineSignature(a), canonicalRoutineSignature(b));
  assert.equal(canonicalRoutineSignature(b), canonicalRoutineSignature(c));
  assert.equal(canonicalRoutineSignature(a), "f(uuid)");
});

test("different argument types are distinct overload identities", () => {
  assert.notEqual(
    canonicalRoutineSignature({ name: "f", argument_types: ["uuid"] }),
    canonicalRoutineSignature({ name: "f", argument_types: ["text"] })
  );
  assert.notEqual(
    canonicalRoutineSignature({ name: "f", argument_types: ["uuid"] }),
    canonicalRoutineSignature({
      name: "f",
      argument_types: ["uuid", "boolean"],
    })
  );
});

test("multiple arguments preserve order", () => {
  assert.equal(
    canonicalRoutineSignature({
      name: "f",
      argument_types: ["uuid", "boolean", "text"],
    }),
    "f(uuid, boolean, text)"
  );
  assert.notEqual(
    canonicalRoutineSignature({
      name: "f",
      argument_types: ["boolean", "uuid"],
    }),
    canonicalRoutineSignature({
      name: "f",
      argument_types: ["uuid", "boolean"],
    })
  );
});

test("a zero-argument routine renders as name()", () => {
  assert.equal(
    canonicalRoutineSignature({ name: "sync_catalog_sku", argument_types: [] }),
    "sync_catalog_sku()"
  );
  // A driver that returned no array at all must not yield "undefined".
  assert.equal(canonicalRoutineSignature({ name: "f" }), "f()");
});

// ------------------------------------------------------ routine contract

test("the exact manifested helper EXECUTE set passes", async () => {
  const result = await verify(healthyCatalog());
  assert.ok(result.ok, result.reason);
  assert.deepEqual(
    [...RUNTIME_ROUTINE_EXECUTE],
    [
      "validate_product_activation_for(uuid)",
      "validate_set_integrity_for(uuid)",
      "validate_variant_integrity_for(uuid)",
    ]
  );
});

test("a required helper losing EXECUTE fails readiness", async () => {
  /* The regression INFRA-2B hit, in production shape: without this grant the trigger
     body's PERFORM is denied and every product write fails. */
  for (const helper of HELPER_ROUTINES) {
    const catalog = healthyCatalog();
    findRoutine(catalog, helper.name).role_executable = false;
    const result = await verify(catalog);
    assert.equal(
      result.ok,
      false,
      `${helper.name} was allowed to lack EXECUTE`
    );
    assert.match(result.reason, /lacks required EXECUTE/);
    assert.ok(result.reason.includes(`${helper.name}(uuid)`));
  }
});

test("EXECUTE on a non-approved application routine fails readiness", async () => {
  const catalog = healthyCatalog();
  findRoutine(catalog, "sync_catalog_sku").role_executable = true;
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.match(result.reason, /holds excess EXECUTE/);
  assert.ok(result.reason.includes("sync_catalog_sku()"));
});

test("an overload of a manifested helper is excess, not covered by the name", async () => {
  const catalog = healthyCatalog();
  catalog.routines.push(
    routineRow(
      {
        name: "validate_set_integrity_for",
        argument_types: ["uuid", "boolean"],
        identity_arguments: "product_uuid uuid, strict boolean",
      },
      { role_executable: true }
    )
  );
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.ok(
    result.reason.includes("validate_set_integrity_for(uuid, boolean)")
  );
  assert.match(result.reason, /holds excess EXECUTE/);
});

test("PUBLIC-derived EXECUTE fails readiness, manifested helpers included", async () => {
  for (const name of ["sync_catalog_sku", "validate_set_integrity_for"]) {
    const catalog = healthyCatalog();
    findRoutine(catalog, name).public_executable = true;
    const result = await verify(catalog);
    assert.equal(result.ok, false, `PUBLIC EXECUTE on ${name} was accepted`);
    assert.match(result.reason, /PUBLIC holds EXECUTE on/);
  }
});

test("a manifested routine missing from the database fails readiness", async () => {
  const catalog = healthyCatalog();
  catalog.routines = catalog.routines.filter(
    (r) => r.name !== "validate_set_integrity_for"
  );
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.match(result.reason, /manifested routine .* is absent/);
});

test("a SECURITY DEFINER application routine fails", async () => {
  const catalog = healthyCatalog();
  findRoutine(catalog, "sync_catalog_sku").prosecdef = true;
  const result = await verify(catalog);
  assert.equal(result.ok, false);
  assert.match(result.reason, /SECURITY DEFINER routine present/);
});

test("the routine query asks the catalog for types, not a rendered identity", async () => {
  /* Guards the defect class directly: the identity must be assembled from argument
     types in JavaScript, never handed over pre-rendered by PostgreSQL. */
  await verify(healthyCatalog());
  assert.ok(routineQuerySql, "the routine query was never issued");
  assert.match(routineQuerySql, /p\.proargtypes::oid\[\]/);
  assert.match(routineQuerySql, /format_type\(/);
  assert.doesNotMatch(routineQuerySql, /pg_get_function_identity_arguments/);
  assert.doesNotMatch(routineQuerySql, /regprocedure/);
  // No final identity composed SQL-side.
  assert.doesNotMatch(routineQuerySql, /proname\s*\|\|/);
});

// --------------------------------------------------------------- identity

test("production identity is pinned, not taken from configuration", async () => {
  // A host pointed at the wrong database whose config agrees with itself.
  const wrongDatabase = await verify(
    healthyCatalog({
      identity: {
        database_name: "cosmic_beauty_staging",
        current_role_name: "cosmic_beauty_app",
        session_role_name: "cosmic_beauty_app",
      },
    }),
    {
      config: loadConfig({
        ...PRODUCTION_ENVIRONMENT,
        DB_NAME: "cosmic_beauty_staging",
      }),
    }
  );
  assert.equal(wrongDatabase.ok, false);
  assert.match(
    wrongDatabase.reason,
    /configured database is not the production database/
  );

  const wrongRole = await verify(
    healthyCatalog({
      identity: {
        database_name: "cosmic_beauty_prod",
        current_role_name: "cosmic_beauty_admin",
        session_role_name: "cosmic_beauty_admin",
      },
    }),
    {
      config: loadConfig({
        ...PRODUCTION_ENVIRONMENT,
        DB_USER: "cosmic_beauty_admin",
      }),
    }
  );
  assert.equal(wrongRole.ok, false);
  assert.match(
    wrongRole.reason,
    /configured role is not the production runtime role/
  );
});

test("a SET ROLE'd connection is rejected on session_user", async () => {
  const result = await verify(
    healthyCatalog({
      identity: {
        database_name: "cosmic_beauty_prod",
        current_role_name: "cosmic_beauty_app",
        session_role_name: "cosmic_beauty_migrator",
      },
    })
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /session_user is cosmic_beauty_migrator/);
});

// --------------------------------------------------------------- sequences

test("sequence privileges are matched exactly", async () => {
  const excessSelect = healthyCatalog();
  excessSelect.sequences.find(
    (entry) => entry.relname === "orders_order_number_seq"
  ).p_select = true;
  assert.match(
    (await verify(excessSelect)).reason,
    /orders_order_number_seq holds excess SELECT/
  );

  const excessUpdate = healthyCatalog();
  excessUpdate.sequences.find(
    (entry) => entry.relname === "orders_order_number_seq"
  ).p_update = true;
  assert.match(
    (await verify(excessUpdate)).reason,
    /orders_order_number_seq holds excess UPDATE/
  );

  const missingUsage = healthyCatalog();
  missingUsage.sequences.find(
    (entry) => entry.relname === "orders_order_number_seq"
  ).p_usage = false;
  assert.match(
    (await verify(missingUsage)).reason,
    /orders_order_number_seq lacks required USAGE/
  );

  const ledgerAccess = healthyCatalog();
  ledgerAccess.sequences.find(
    (entry) => entry.relname === "pgmigrations_id_seq"
  ).p_usage = true;
  assert.match(
    (await verify(ledgerAccess)).reason,
    /pgmigrations_id_seq holds excess USAGE/
  );
});

// -------------------------------------------------------- migration ledger

test("the migration ledger is compared as an ordered sequence", async () => {
  const missing = healthyCatalog({ applied: APPLIED.slice(0, 25) });
  assert.match(
    (await verify(missing)).reason,
    /026_migration has not been applied/
  );

  // A count check would pass this: same length, one middle migration replaced.
  const gap = healthyCatalog({
    applied: [...APPLIED.slice(0, 12), "012_other", ...APPLIED.slice(13)],
  });
  assert.equal((await verify(gap)).ok, false);

  const ahead = healthyCatalog({ applied: [...APPLIED, "027_unreleased"] });
  assert.match(
    (await verify(ahead)).reason,
    /database is ahead of this release/
  );

  const outOfOrder = healthyCatalog({
    applied: [APPLIED[1], APPLIED[0], ...APPLIED.slice(2)],
  });
  assert.equal((await verify(outOfOrder)).ok, false);
});

// ----------------------------------------------------------- storage probe

test("the storage probe round-trips and cleans up after itself", async () => {
  const storage = fakeStorage();
  const result = await verify(healthyCatalog(), { storage });
  assert.ok(result.ok, result.reason);
  assert.equal(storage.objects.size, 0, "the probe object was not deleted");

  const reserved = result.context.pool.queries.filter((entry) =>
    entry.sql.includes("INSERT INTO catalog_image_cleanup_queue")
  );
  const released = result.context.pool.queries.filter((entry) =>
    entry.sql.includes("DELETE FROM catalog_image_cleanup_queue")
  );
  assert.equal(
    reserved.length,
    1,
    "ownership was not reserved before the write"
  );
  assert.equal(
    released.length,
    1,
    "ownership was not released after the delete"
  );
  // A fresh uuid under the catalog namespace, never a reused catalog object.
  assert.match(reserved[0].values[0], /^[0-9a-f-]{36}\/main\.webp$/);
});

test("every storage failure fails readiness and keeps cleanup ownership", async () => {
  const cases = [
    ["put", "could not write an object"],
    ["read", "could not read the object back"],
    ["delete", "could not delete the object"],
  ];
  for (const [operation, expected] of cases) {
    const storage = fakeStorage();
    const original = storage[operation];
    storage[operation] = async (...args) => {
      if (operation !== "put") await original(...args);
      throw new Error("synthetic storage failure");
    };
    const result = await verify(healthyCatalog(), { storage });
    assert.equal(result.ok, false, `${operation} failure was accepted`);
    assert.match(result.reason, new RegExp(expected));
    const released = result.context.pool.queries.filter((entry) =>
      entry.sql.includes("DELETE FROM catalog_image_cleanup_queue")
    );
    assert.equal(
      released.length,
      0,
      "ownership was released despite a failure"
    );
  }
});

test("a byte mismatch fails readiness", async () => {
  const storage = fakeStorage();
  storage.read = async () => Buffer.from("not the probe image");
  const result = await verify(healthyCatalog(), { storage });
  assert.equal(result.ok, false);
  assert.match(result.reason, /read back different bytes/);
});

// -------------------------------------------------------- development profile

test("development runs only connectivity, ledger and probe", async () => {
  /* A developer's own database: they own every table and can CREATE in public. The
     deployed checks would refuse to start it, so they must not run here. */
  const devShaped = healthyCatalog({
    identity: {
      database_name: "somebody_elses_name",
      current_role_name: "developer",
      session_role_name: "developer",
    },
    attributes: {
      rolsuper: true,
      rolcreatedb: true,
      rolcreaterole: true,
      rolreplication: true,
      rolbypassrls: true,
    },
    memberships: [{ rolname: "pg_read_all_data" }],
    schema: { usage_granted: true, create_granted: true },
    owned: [{ relname: "orders" }],
    routines: healthyRoutines().map((r) => ({
      ...r,
      role_executable: true,
      prosecdef: true,
    })),
  });
  const result = await verify(devShaped, { config: loadConfig(ENVIRONMENT) });
  assert.ok(result.ok, result.reason);

  // …but the ledger still matters, because that is an environment-independent bug.
  const unmigrated = await verify(
    healthyCatalog({ applied: [], identity: devShaped.identity }),
    { config: loadConfig(ENVIRONMENT) }
  );
  assert.equal(unmigrated.ok, false);
  assert.match(unmigrated.reason, /has not been applied/);
});

// -------------------------------------------------- late pg query settlement

test("a query still pending at the deadline destroys its client and is observed", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);

  let rejectLateQuery;
  const catalog = healthyCatalog();
  const pool = fakePool(catalog, {
    onQuery: (sql) =>
      sql === "SELECT 1"
        ? new Promise((_resolve, reject) => {
            rejectLateQuery = reject;
          })
        : undefined,
  });

  // The deadline must be able to fire, so the loop is held open meanwhile.
  const keepAlive = setTimeout(() => {}, 5_000);
  const result = await verify(catalog, { pool, deadlineMilliseconds: 40 });
  clearTimeout(keepAlive);

  assert.equal(result.ok, false);
  assert.match(result.reason, /deadline/);

  // The client was destroyed, never recycled.
  assert.equal(pool.released.length, 1);
  assert.ok(
    pool.released[0] instanceof Error,
    "client was released cleanly despite an unresolved query"
  );

  // Now let the abandoned query fail, as a cancelled statement eventually would.
  rejectLateQuery(new Error("query cancelled long after the deadline"));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", onUnhandled);

  assert.deepEqual(
    unhandled,
    [],
    "late rejection surfaced as an unhandledRejection"
  );
});

// ------------------------------------------------------------ runtime start

/* `t` registers teardown so a failing assertion cannot leave a listening server
   behind -- an unclosed one holds the event loop open and hangs the whole file
   rather than reporting the failure. */
function runtimeHarness(t, overrides = {}) {
  const readiness = { ready: false, shuttingDown: false };
  const pool = overrides.pool ?? fakePool(healthyCatalog());
  const app = createApp({
    clientUrl: "http://localhost:5173",
    pool,
    authConfig: {
      bcryptCost: 12,
      cookieSameSite: "lax",
      cookieSecure: false,
      passwordTokenTtlMilliseconds: 3_600_000,
      rateLimitHmacKey: "12345678901234567890123456789012",
      sessionTtlMilliseconds: 28_800_000,
    },
    readiness,
    imageStorage: fakeStorage(),
  });
  const server = createServer(app);
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const exits = [];
  const started = [];
  const stopped = [];
  const storageClient = {
    destroyed: false,
    destroy() {
      this.destroyed = true;
    },
  };
  return {
    readiness,
    pool,
    app,
    server,
    exits,
    started,
    stopped,
    storageClient,
    options: {
      config: { port: 0, bindHost: "127.0.0.1" },
      pool,
      app,
      server,
      realtimeServer: {
        stopAccepting() {},
        close: async () => {},
      },
      readinessService: overrides.readinessService ?? {
        verify: async () => {},
      },
      storageClient,
      startMaintenance: () => {
        started.push("maintenance");
        return () => {
          stopped.push("maintenance");
          return Promise.resolve();
        };
      },
      startEmailWorker: () => {
        started.push("email");
        return () => {
          stopped.push("email");
          return Promise.resolve();
        };
      },
      logger: { log() {}, error() {} },
      exitProcess: (code) => {
        exits.push(code);
        return code;
      },
      installSignalHandlers: false,
      ...overrides.options,
    },
  };
}

const baseUrl = (server) => `http://127.0.0.1:${server.address().port}`;

test("readiness is false until every checkpoint passes, then admits traffic", async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const harness = runtimeHarness(t, {
    readinessService: { verify: async () => gate },
  });

  const startup = startRuntime(harness.options);
  await once(harness.server, "listening");
  const url = baseUrl(harness.server);

  assert.equal((await fetch(`${url}/api/health`)).status, 200);
  assert.equal((await fetch(`${url}/api/ready`)).status, 503);
  assert.equal((await fetch(`${url}/api/admin/catalog/products`)).status, 503);
  assert.deepEqual(
    harness.started,
    [],
    "a worker started before the checks passed"
  );

  release();
  const runtime = await startup;

  assert.equal((await fetch(`${url}/api/ready`)).status, 200);
  assert.deepEqual(harness.started, ["maintenance", "email"]);
  assert.equal(harness.readiness.ready, true);

  await runtime.shutdown("SIGTERM");
});

test("a failing checkpoint never becomes ready and exits non-zero", async (t) => {
  const harness = runtimeHarness(t, {
    readinessService: {
      verify: async () => {
        throw new Error("synthetic checkpoint failure");
      },
    },
  });
  await startRuntime(harness.options);
  assert.equal(harness.readiness.ready, false);
  assert.deepEqual(harness.exits, [1]);
  assert.deepEqual(
    harness.started,
    [],
    "workers started despite a failed checkpoint"
  );
  assert.equal(harness.pool.ended, true);
  assert.equal(harness.storageClient.destroyed, true);
});

test("a worker that throws on start never yields a ready application", async (t) => {
  const harness = runtimeHarness(t);
  harness.options.startEmailWorker = () => {
    throw new Error("worker refused to start");
  };
  await startRuntime(harness.options);
  assert.equal(harness.readiness.ready, false);
  assert.deepEqual(harness.exits, [1]);
});

// --------------------------------------------------------------- shutdown

test("shutdown withdraws admission, settles workers and tears down in order", async (t) => {
  const harness = runtimeHarness(t);
  let idleClosed = false;
  let allClosed = false;
  harness.server.closeIdleConnections = () => {
    idleClosed = true;
  };
  harness.server.closeAllConnections = () => {
    allClosed = true;
  };
  let realtimeStopped = false;
  let realtimeClosed = false;
  harness.options.realtimeServer = {
    stopAccepting() {
      realtimeStopped = true;
    },
    close: async () => {
      realtimeClosed = true;
    },
  };

  const runtime = await startRuntime(harness.options);
  const url = baseUrl(harness.server);
  assert.equal((await fetch(`${url}/api/ready`)).status, 200);

  await runtime.shutdown("SIGTERM");

  assert.equal(harness.readiness.ready, false);
  assert.equal(harness.readiness.shuttingDown, true);
  assert.equal(realtimeStopped, true, "websocket admission was not stopped");
  assert.equal(realtimeClosed, true);
  assert.equal(idleClosed, true, "keep-alive sockets were not released");
  assert.equal(allClosed, true);
  assert.deepEqual(harness.stopped.sort(), ["email", "maintenance"]);
  assert.equal(harness.pool.ended, true);
  assert.equal(harness.storageClient.destroyed, true);
  assert.deepEqual(harness.exits, [0]);
});

test("db-health reports 503 during shutdown without touching the pool", async (t) => {
  const harness = runtimeHarness(t);
  const runtime = await startRuntime(harness.options);
  const url = baseUrl(harness.server);

  /* Anonymous either way: while running it is refused by authentication, while
     draining it is refused earlier still. Both answers must leave the pool alone. */
  const healthy = await fetch(`${url}/api/db-health`);
  assert.equal(healthy.status, 401);

  harness.readiness.shuttingDown = true;
  const before = harness.pool.queries.length;
  const draining = await fetch(`${url}/api/db-health`);
  assert.equal(draining.status, 503);
  assert.deepEqual(await draining.json(), {
    status: "error",
    message: "PostgreSQL connection failed",
  });
  assert.equal(
    harness.pool.queries.length,
    before,
    "an ending pool was queried"
  );

  await runtime.shutdown("SIGTERM");
});

test("a shutdown that cannot settle exits non-zero", async (t) => {
  const harness = runtimeHarness(t);
  harness.options.shutdownDeadlineMilliseconds = 60;
  harness.options.realtimeServer = {
    stopAccepting() {},
    close: () => new Promise(() => {}),
  };
  const runtime = await startRuntime(harness.options);
  const keepAlive = setTimeout(() => {}, 5_000);
  await runtime.shutdown("SIGTERM");
  clearTimeout(keepAlive);
  assert.deepEqual(harness.exits, [1]);
});

test("shutdown is entered once however many signals arrive", async (t) => {
  const harness = runtimeHarness(t);
  const runtime = await startRuntime(harness.options);
  const first = runtime.shutdown("SIGTERM");
  const second = runtime.shutdown("SIGTERM");
  const third = runtime.shutdown("SIGINT");
  await Promise.all([first, second, third]);
  /* Re-entry is what matters, not promise identity: the process must exit once and
     the pool must be ended once, however many signals arrive. */
  assert.equal(harness.exits.length, 1, "the process exited more than once");
  assert.deepEqual(harness.stopped.sort(), ["email", "maintenance"]);
  assert.equal(harness.pool.ended, true);
});

// ------------------------------------------------------------------- bind

test("a deployed profile binds 127.0.0.1 and nothing else", () => {
  assert.equal(loadConfig(PRODUCTION_ENVIRONMENT).bindHost, "127.0.0.1");
  assert.equal(
    loadConfig({ ...PRODUCTION_ENVIRONMENT, BIND_HOST: "127.0.0.1" }).bindHost,
    "127.0.0.1"
  );
  for (const host of [
    "localhost",
    "::1",
    "0.0.0.0",
    "::",
    "192.168.1.20",
    "203.0.113.10",
  ]) {
    assert.throws(
      () => loadConfig({ ...PRODUCTION_ENVIRONMENT, BIND_HOST: host }),
      /BIND_HOST must be 127\.0\.0\.1 when APP_ENV is staging or production/,
      `${host} was accepted on a deployed profile`
    );
    assert.throws(
      () =>
        loadConfig({
          ...PRODUCTION_ENVIRONMENT,
          APP_ENV: "staging",
          BIND_HOST: host,
        }),
      /BIND_HOST must be 127\.0\.0\.1/
    );
  }
});

test("development keeps its default and its override", () => {
  assert.equal(loadConfig(ENVIRONMENT).bindHost, "127.0.0.1");
  assert.equal(
    loadConfig({ ...ENVIRONMENT, BIND_HOST: "0.0.0.0" }).bindHost,
    "0.0.0.0"
  );
});

// ------------------------------------------------- manifest completeness

test("the migration-020 rollback scaffolding holds no runtime privilege", () => {
  assert.deepEqual(
    RUNTIME_TABLE_PRIVILEGES.migration_020_custom_set_legacy_state,
    []
  );
});

test("any privilege on the migration-020 scaffolding fails readiness", async () => {
  for (const privilege of [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
  ]) {
    const catalog = healthyCatalog();
    catalog.relations.find(
      (entry) => entry.relname === "migration_020_custom_set_legacy_state"
    )[PRIVILEGE_COLUMNS[privilege]] = true;
    const result = await verify(catalog);
    assert.equal(result.ok, false, `${privilege} was accepted`);
    assert.match(result.reason, /holds excess/);
    assert.ok(result.reason.includes("migration_020_custom_set_legacy_state"));
  }
});

/* Derives the relations migrations 001-026 actually leave behind and compares them to
   the manifest, in both directions.
 *
 * This exists because the original manifest was authored with a name pattern of
 * [a-z_]+, which silently excluded every name containing a digit and so missed
 * migration_020_custom_set_legacy_state. The parser below therefore has to model the
 * things that derivation got wrong: digits in names, a raw CREATE VIEW, and a raw
 * ALTER TABLE ... RENAME TO. It reads only the non-down() portion of each migration,
 * so a rename that down() reverses cannot cancel out the one up() performs.
 *
 * It is a guard, not the source of truth -- readiness compares against the live
 * database, and where the two disagree the database wins. */
function relationsCreatedByMigrations() {
  const directory = fileURLToPath(new URL("../db/migrations", import.meta.url));
  const tables = new Set();
  const views = new Set();
  const renames = [];

  for (const file of readdirSync(directory).filter((n) => n.endsWith(".js"))) {
    const source = readFileSync(join(directory, file), "utf8");
    const downAt = source.indexOf("export async function down");
    const up = downAt === -1 ? source : source.slice(0, downAt);

    for (const [, name] of up.matchAll(
      /pgm\.createTable\(\s*"([a-z0-9_]+)"/g
    )) {
      tables.add(name);
    }
    for (const [, name] of up.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-z0-9_]+)"?/gi
    )) {
      tables.add(name);
    }
    for (const [, name] of up.matchAll(
      /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+"?([a-z0-9_]+)"?/gi
    )) {
      views.add(name);
    }
    for (const [, from, to] of up.matchAll(
      /ALTER\s+TABLE\s+"?([a-z0-9_]+)"?\s+RENAME\s+TO\s+"?([a-z0-9_]+)"?/gi
    )) {
      renames.push([from, to]);
    }
  }

  for (const [from, to] of renames) {
    tables.delete(from);
    tables.add(to);
  }
  // Created by node-pg-migrate itself, not by any migration file.
  tables.add("pgmigrations");
  for (const name of views) tables.delete(name);
  return { tables, views };
}

test("the manifest matches the relations migrations actually create", () => {
  const { tables, views } = relationsCreatedByMigrations();
  const manifestTables = new Set([
    ...Object.keys(RUNTIME_TABLE_PRIVILEGES),
    ...Object.keys(LEDGER_TABLE_PRIVILEGES),
  ]);
  const manifestViews = new Set(Object.keys(RUNTIME_VIEW_PRIVILEGES));

  assert.deepEqual(
    [...tables].filter((n) => !manifestTables.has(n)),
    [],
    "migrations create a table the manifest does not list"
  );
  assert.deepEqual(
    [...manifestTables].filter((n) => !tables.has(n)),
    [],
    "the manifest lists a table migrations do not create"
  );
  assert.deepEqual([...views].sort(), [...manifestViews].sort());
  assert.equal(tables.size + views.size, RUNTIME_RELATIONS.length);
});

test("a relation name containing digits cannot be silently omitted", () => {
  const { tables } = relationsCreatedByMigrations();
  const withDigits = [...tables].filter((name) => /\d/.test(name)).sort();
  /* The exact names the original [a-z_]+ pattern could never have matched. If this
     list ever shrinks, the parser has regressed to the defect it exists to catch. */
  assert.deepEqual(withDigits, [
    "migration_020_custom_set_legacy_state",
    "migration_020_legacy_product_set_components",
  ]);
  for (const name of withDigits) {
    assert.ok(
      name in RUNTIME_TABLE_PRIVILEGES,
      `${name} is created by a migration but absent from the manifest`
    );
  }
});

test("the migration-020 view and its renamed-away table are both accounted for", () => {
  const { tables, views } = relationsCreatedByMigrations();
  // CREATE VIEW made this a view; it must not also be counted as a table.
  assert.ok(views.has("product_set_components"));
  assert.ok(!tables.has("product_set_components"));
  // ALTER TABLE ... RENAME TO produced this name, which no createTable call mentions.
  assert.ok(tables.has("migration_020_legacy_product_set_components"));
});
