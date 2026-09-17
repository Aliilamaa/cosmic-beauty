import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_ROLE,
  CANONICAL_CATEGORIES,
  EXECUTE_GRANTS,
  EXPECTED_MIGRATIONS,
  INTERNAL_RELATIONS,
  MIGRATOR_ROLE,
  TABLE_GRANTS,
  ZERO_ROW_RELATIONS,
  assertNoInheritedDatabaseEnvironment,
  assertResetRoleModel,
  buildPrivilegeStatements,
  createRunnerTransactionClient,
  executeResetTransaction,
  migrationRunnerOptions,
  resetBaseline,
  runSchemaOffline,
  validateMigrationEntries,
  verifyCanonicalBaseline,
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

const role = (rolname, capabilities = {}) => ({
  rolname,
  rolsuper: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolcanlogin: false,
  rolreplication: false,
  rolbypassrls: false,
  ...capabilities,
});

const expectedRoles = () => [
  role("pg_monitor"),
  role("sec1_cluster_bootstrap", {
    rolsuper: true,
    rolcreatedb: true,
    rolcreaterole: true,
    rolcanlogin: true,
    rolreplication: true,
    rolbypassrls: true,
  }),
  role(APP_ROLE, { rolcanlogin: true }),
  role(MIGRATOR_ROLE, { rolcanlogin: true }),
];

test("ResetBaseline role model accepts only predefined, bootstrap and application roles", () => {
  const projection = assertResetRoleModel(expectedRoles(), []);
  assert.equal(
    projection.find(({ rolsuper }) => rolsuper).rolname,
    "sec1_cluster_bootstrap"
  );
  assert.deepEqual(
    assertResetRoleModel(expectedRoles().toReversed(), [], projection),
    projection
  );
  assert.throws(() =>
    assertResetRoleModel([...expectedRoles(), role("unexpected")], [])
  );
  assert.throws(() =>
    assertResetRoleModel([
      ...expectedRoles(),
      role("second_bootstrap", {
        rolsuper: true,
        rolcreatedb: true,
        rolcreaterole: true,
        rolcanlogin: true,
        rolreplication: true,
        rolbypassrls: true,
      }),
    ])
  );
  const elevated = expectedRoles();
  elevated.find(({ rolname }) => rolname === APP_ROLE).rolsuper = true;
  assert.throws(() => assertResetRoleModel(elevated, []));
  assert.throws(() =>
    assertResetRoleModel(expectedRoles(), [
      { granted_role: "pg_monitor", member_role: APP_ROLE },
    ])
  );
});

const resetGateState = () => ({
  identity: {
    database: "cosmic_beauty_test",
    current_user: MIGRATOR_ROLE,
    session_user: MIGRATOR_ROLE,
    address: "127.0.0.1",
    port: 55432,
    transaction_read_only: "off",
  },
  safety: {
    dev_present: false,
    prod_present: false,
    database_owner: MIGRATOR_ROLE,
    client_connections: 1,
  },
  schemas: [{ name: "public", owner: "pg_database_owner" }],
  acl: {
    app_db_connect: true,
    app_db_create: false,
    app_db_temp: false,
    app_schema_usage: true,
    app_schema_create: false,
    public_database_grants: 0,
    unexpected_database_grants: 0,
    public_schema_grants: 0,
    unexpected_schema_grants: 0,
    default_acl_entries: 0,
  },
  roles: expectedRoles(),
  memberships: [],
});

const resetGateClient = (state) => {
  const queries = [];
  return {
    queries,
    async query(query) {
      const text = typeof query === "string" ? query : query.text;
      queries.push(text);
      if (text.includes("current_setting('transaction_read_only')"))
        return { rows: [state.identity] };
      if (text.includes("client_connections")) return { rows: [state.safety] };
      if (text.includes("namespace.nspname<>'information_schema'"))
        return { rows: state.schemas };
      if (text.includes("app_db_connect")) return { rows: [state.acl] };
      if (text.includes("FROM pg_roles") && text.includes("ORDER BY rolname"))
        return { rows: state.roles };
      if (text.includes("FROM pg_auth_members"))
        return { rows: state.memberships };
      return { rows: [] };
    },
  };
};

test("ResetBaseline rejects every identity and isolation drift before DROP SCHEMA", async () => {
  const cases = [
    ["database", (state) => (state.identity.database = "cosmic_beauty")],
    ["host", (state) => (state.identity.address = "127.0.0.2")],
    ["port", (state) => (state.identity.port = 5432)],
    ["identity", (state) => (state.identity.current_user = APP_ROLE)],
    ["session identity", (state) => (state.identity.session_user = APP_ROLE)],
    [
      "read-only connection",
      (state) => (state.identity.transaction_read_only = "on"),
    ],
    ["DEV database", (state) => (state.safety.dev_present = true)],
    ["production database", (state) => (state.safety.prod_present = true)],
    ["database owner", (state) => (state.safety.database_owner = "postgres")],
    ["concurrent connection", (state) => (state.safety.client_connections = 2)],
    [
      "unexpected schema",
      (state) => state.schemas.push({ name: "other", owner: MIGRATOR_ROLE }),
    ],
    ["schema owner", (state) => (state.schemas[0].owner = APP_ROLE)],
    ["unexpected role", (state) => state.roles.push(role("unexpected"))],
    [
      "missing bootstrap role",
      (state) =>
        (state.roles = state.roles.filter(({ rolsuper }) => !rolsuper)),
    ],
    [
      "ambiguous bootstrap role",
      (state) =>
        state.roles.push(
          role("second_bootstrap", {
            rolsuper: true,
            rolcreatedb: true,
            rolcreaterole: true,
            rolcanlogin: true,
            rolreplication: true,
            rolbypassrls: true,
          })
        ),
    ],
    [
      "elevated application role",
      (state) =>
        (state.roles.find(({ rolname }) => rolname === APP_ROLE).rolsuper =
          true),
    ],
    [
      "unexpected membership",
      (state) =>
        state.memberships.push({
          granted_role: "pg_monitor",
          member_role: APP_ROLE,
        }),
    ],
    ["database ACL", (state) => (state.acl.unexpected_database_grants = 1)],
    ["PUBLIC database ACL", (state) => (state.acl.public_database_grants = 1)],
    ["application database ACL", (state) => (state.acl.app_db_create = true)],
    ["PUBLIC schema ACL", (state) => (state.acl.public_schema_grants = 1)],
    ["schema ACL", (state) => (state.acl.unexpected_schema_grants = 1)],
    ["default ACL", (state) => (state.acl.default_acl_entries = 1)],
  ];

  for (const [description, mutate] of cases) {
    const state = resetGateState();
    mutate(state);
    const client = resetGateClient(state);
    await assert.rejects(
      executeResetTransaction(client, async () => {}, {
        assertEmpty: async () => {},
        verifyCanonical: async () => {},
        verifySchema: async () => {},
      }),
      undefined,
      description
    );
    assert.equal(
      client.queries.some((query) => /DROP\s+SCHEMA/iu.test(query)),
      false,
      description
    );
  }
});

const categoryRows = (offset = 0) =>
  CANONICAL_CATEGORIES.map((category, index) => ({
    id: `00000000-0000-4000-8000-${String(offset + index + 1).padStart(12, "0")}`,
    ...category,
    parent_id: null,
    is_active: true,
    archived_at: null,
    archived_by_user_id: null,
    version: 1,
    created_at: new Date("2026-09-17T00:00:00.000Z"),
    updated_at: new Date("2026-09-17T00:00:00.000Z"),
    created_by_user_id: null,
    updated_by_user_id: null,
    image_id: null,
  }));

const canonicalClient = ({
  categories = categoryRows(),
  migrations = EXPECTED_MIGRATIONS,
  nonzeroRelation,
  sequence = { last_value: "1", is_called: false },
} = {}) => ({
  async query(query) {
    const text = typeof query === "string" ? query : query.text;
    if (text.includes(`FROM public.${"pgmigrations"}`))
      return {
        rows: migrations.map((name) => ({
          name: name.replace(/\.js$/u, ""),
        })),
      };
    if (text.includes("FROM public.catalog_categories"))
      return { rows: categories };
    if (text.includes("UNION ALL"))
      return {
        rows: ZERO_ROW_RELATIONS.map((relation) => ({
          relation,
          count: relation === nonzeroRelation ? 1 : 0,
        })),
      };
    if (text.includes("orders_order_number_seq")) return { rows: [sequence] };
    throw new Error(`unexpected canonical query: ${text}`);
  },
});

test("canonical manifest fixes five generated categories and every zero-row relation", async () => {
  assert.deepEqual(ZERO_ROW_RELATIONS, [
    ...Object.keys(TABLE_GRANTS).filter(
      (relation) => relation !== "catalog_categories"
    ),
    ...INTERNAL_RELATIONS.filter((relation) => relation !== "pgmigrations"),
  ]);
  assert.ok(ZERO_ROW_RELATIONS.includes("product_set_components"));
  await verifyCanonicalBaseline(canonicalClient());
  await verifyCanonicalBaseline(
    canonicalClient({ categories: categoryRows(100) })
  );
});

test("canonical manifest rejects category, zero-row and sequence drift", async () => {
  const sixth = categoryRows();
  sixth.push({ ...sixth[0], id: "00000000-0000-4000-8000-000000000099" });
  const duplicate = categoryRows();
  duplicate[4] = { ...duplicate[0], id: duplicate[4].id };
  const wrongMetadata = categoryRows();
  wrongMetadata[0] = { ...wrongMetadata[0], image_id: wrongMetadata[1].id };
  const invalidUuid = categoryRows();
  invalidUuid[0] = { ...invalidUuid[0], id: "generated-but-not-a-uuid" };

  for (const client of [
    canonicalClient({ migrations: EXPECTED_MIGRATIONS.slice(0, -1) }),
    canonicalClient({ categories: sixth }),
    canonicalClient({ categories: duplicate }),
    canonicalClient({ categories: wrongMetadata }),
    canonicalClient({ categories: invalidUuid }),
    canonicalClient({ nonzeroRelation: "product_set_components" }),
    canonicalClient({ sequence: { last_value: "2", is_called: true } }),
  ]) {
    await assert.rejects(verifyCanonicalBaseline(client));
  }
});

const transactionClient = () => {
  const queries = [];
  return {
    queries,
    async query(query) {
      queries.push(typeof query === "string" ? query : query.text);
      return { rows: [] };
    },
  };
};

test("ResetBaseline transaction confines destruction and verifies before commit", async () => {
  const client = transactionClient();
  const events = [];
  const projection = assertResetRoleModel(expectedRoles(), []);
  let safetyChecks = 0;
  await executeResetTransaction(client, async () => events.push("migrations"), {
    assertSafety: async (_client, options) => {
      events.push(`safety-${++safetyChecks}`);
      if (safetyChecks === 2) {
        assert.deepEqual(options.expectedRoleProjection, projection);
        assert.deepEqual(options.allowedPublicOwners, [MIGRATOR_ROLE]);
      }
      return projection;
    },
    assertEmpty: async () => events.push("empty"),
    verifyCanonical: async () => events.push("canonical"),
    verifySchema: async () => events.push("bootstrap"),
    beforeCommit: async () => events.push("before-commit"),
  });

  const begin = client.queries.indexOf("BEGIN");
  const drop = client.queries.indexOf("DROP SCHEMA public CASCADE");
  const create = client.queries.indexOf(
    `CREATE SCHEMA public AUTHORIZATION ${MIGRATOR_ROLE}`
  );
  const commit = client.queries.indexOf("COMMIT");
  assert.ok(begin >= 0 && begin < drop && drop < create && create < commit);
  assert.deepEqual(events, [
    "safety-1",
    "empty",
    "migrations",
    "canonical",
    "bootstrap",
    "safety-2",
    "before-commit",
  ]);
  const sql = client.queries.join(";\n");
  assert.equal((sql.match(/DROP\s+SCHEMA/giu) ?? []).length, 1);
  assert.doesNotMatch(sql, /DROP\s+DATABASE|\bTRUNCATE\b|\bDELETE\s+FROM\b/iu);
  assert.doesNotMatch(sql, /fixture|provider_message_id|event_id/iu);
});

test("every pre-commit ResetBaseline failure rolls back", async () => {
  const failures = [
    {
      stage: "migration",
      runner: async () => Promise.reject(new Error("migration")),
    },
    {
      stage: "grant",
      afterGrant: async () => Promise.reject(new Error("grant")),
    },
    {
      stage: "category",
      verifyCanonical: async () => Promise.reject(new Error("category")),
    },
    {
      stage: "zero-row",
      verifyCanonical: async () => Promise.reject(new Error("zero-row")),
    },
    {
      stage: "sequence",
      verifyCanonical: async () => Promise.reject(new Error("sequence")),
    },
    {
      stage: "verifyBootstrap",
      verifySchema: async () => Promise.reject(new Error("verifyBootstrap")),
    },
  ];
  const projection = assertResetRoleModel(expectedRoles(), []);

  for (const failure of failures) {
    const client = transactionClient();
    await assert.rejects(
      executeResetTransaction(client, failure.runner ?? (async () => {}), {
        assertSafety: async () => projection,
        assertEmpty: async () => {},
        verifyCanonical: failure.verifyCanonical ?? (async () => {}),
        verifySchema: failure.verifySchema ?? (async () => {}),
        afterGrant: failure.afterGrant,
      }),
      undefined,
      failure.stage
    );
    assert.equal(client.queries.at(-1), "ROLLBACK", failure.stage);
    assert.equal(client.queries.includes("COMMIT"), false, failure.stage);
  }
});

const resetConfig = [
  "SECURITY_TEST_MARKER=cosmic_beauty_sec1",
  "SECURITY_TEST_DB_HOST=127.0.0.1",
  "SECURITY_TEST_DB_PORT=55432",
  "SECURITY_TEST_DB_NAME=cosmic_beauty_test",
  "SECURITY_TEST_DB_USER=cosmic_beauty_test_app",
  "SECURITY_TEST_DB_PASSWORD=synthetic-application-password",
  "SECURITY_TEST_CLUSTER_DATA_DIR=C:\\Dev\\cosmic-beauty-security-postgres\\data",
  "SECURITY_TEST_ROOT=C:\\Dev\\cosmic-beauty\\.security-test",
  "EMAIL_PROVIDER=disabled",
  "ALLOW_EXTERNAL_NETWORK=false",
].join("\n");

test("committed ResetBaseline repeats verification on one fresh connection", async () => {
  const clients = [transactionClient(), transactionClient()];
  let connections = 0;
  let safetyChecks = 0;
  let canonicalChecks = 0;
  let bootstrapChecks = 0;
  const projection = assertResetRoleModel(expectedRoles(), []);
  for (const client of clients) client.end = async () => {};

  const result = await resetBaseline(
    {
      configText: resetConfig,
      migratorPassword: "synthetic-migrator-password",
    },
    {
      environment: {},
      connect: async () => clients[connections++],
      runner: async () => {},
      assertSafety: async (_client, options) => {
        safetyChecks++;
        if (safetyChecks > 1)
          assert.deepEqual(options.expectedRoleProjection, projection);
        return projection;
      },
      assertEmpty: async () => {},
      verifyCanonical: async () => canonicalChecks++,
      verifySchema: async () => bootstrapChecks++,
    }
  );
  assert.deepEqual(result, { migrations: 26, verified: true });
  assert.equal(connections, 2);
  assert.equal(safetyChecks, 3);
  assert.equal(canonicalChecks, 2);
  assert.equal(bootstrapChecks, 2);
  assert.ok(clients[0].queries.includes("COMMIT"));
});

test("fresh ResetBaseline failure does not retry or repair the committed reset", async () => {
  const clients = [transactionClient(), transactionClient()];
  let connections = 0;
  let canonicalChecks = 0;
  const projection = assertResetRoleModel(expectedRoles(), []);
  for (const client of clients) client.end = async () => {};

  await assert.rejects(
    resetBaseline(
      {
        configText: resetConfig,
        migratorPassword: "synthetic-migrator-password",
      },
      {
        environment: {},
        connect: async () => clients[connections++],
        runner: async () => {},
        assertSafety: async () => projection,
        assertEmpty: async () => {},
        verifyCanonical: async () => {
          canonicalChecks++;
          if (canonicalChecks === 2) throw new Error("fresh verification");
        },
        verifySchema: async () => {},
      }
    ),
    /failed closed/u
  );
  assert.equal(connections, 2);
  assert.ok(clients[0].queries.includes("COMMIT"));
  assert.equal(clients[1].queries.includes("BEGIN"), false);
});
