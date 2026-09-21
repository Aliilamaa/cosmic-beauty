import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  APP_ROLE,
  CANONICAL_CATEGORIES,
  EXECUTE_GRANTS,
  EXPECTED_MIGRATIONS,
  INTERNAL_RELATIONS,
  MIGRATOR_ROLE,
  RESET_LOCK_TIMEOUT_MS,
  RESET_STATEMENT_TIMEOUT_MS,
  ROUTINES,
  SEQUENCES,
  SETTLEMENT_BUDGET_MS,
  SETTLEMENT_POLL_INTERVAL_MS,
  TABLE_GRANTS,
  TRIGGERS,
  TRIGGER_INVENTORY_SQL,
  ZERO_ROW_RELATIONS,
  assertFreshAuthorization,
  assertNoInheritedDatabaseEnvironment,
  assertResetPreconditions,
  assertResetRoleModel,
  assertTriggerInventory,
  awaitConnectionSettlement,
  buildPrivilegeStatements,
  createRunnerTransactionClient,
  executeResetTransaction,
  migrationRunnerOptions,
  resetBaseline,
  runSchemaOffline,
  validateMigrationEntries,
  verifyBootstrap,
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
    migrations: 27,
    applicationRelations: Object.keys(TABLE_GRANTS).length,
    retainedRelations: 3,
  });
});

test("migration validation accepts only 001-027 in exact order", () => {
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
  assert.equal(options.count, 27);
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
    event_triggers: 0,
    extensions: ["plpgsql"],
    role_settings: 0,
    large_objects: 0,
    publications: 0,
    subscriptions: 0,
    foreign_data_wrappers: 0,
    foreign_servers: 0,
    user_mappings: 0,
    replication_slots: 0,
    prepared_transactions: 0,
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
    ["event trigger", (state) => (state.safety.event_triggers = 1)],
    [
      "unexpected extension",
      (state) => state.safety.extensions.push("postgres_fdw"),
    ],
    ["role setting", (state) => (state.safety.role_settings = 1)],
    ["large object", (state) => (state.safety.large_objects = 1)],
    ["publication", (state) => (state.safety.publications = 1)],
    ["subscription", (state) => (state.safety.subscriptions = 1)],
    [
      "foreign data wrapper",
      (state) => (state.safety.foreign_data_wrappers = 1),
    ],
    ["foreign server", (state) => (state.safety.foreign_servers = 1)],
    ["user mapping", (state) => (state.safety.user_mappings = 1)],
    ["replication slot", (state) => (state.safety.replication_slots = 1)],
    [
      "prepared transaction",
      (state) => (state.safety.prepared_transactions = 1),
    ],
  ];

  /* Positive control. Without it, deleting any field from an EXPECTED object in
     schemaBootstrap.js makes the UNMUTATED baseline reject too, every case below
     then passes for one spurious shared reason, and this suite stays green. */
  await assert.doesNotReject(
    assertResetPreconditions(resetGateClient(resetGateState()))
  );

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

/* resetBaseline settles the fresh connection through the real
   awaitConnectionSettlement unless a `settle` dependency is injected, so this
   fake has to answer the client-backend count query honestly; returning no rows
   would make the implementation read rows[0] of an empty array.

   Note the branch keys on "backend_type='client backend'", a substring the
   assertResetPreconditions safety query also contains. That is harmless only
   because every use below injects assertSafety, so the safety query never
   reaches this fake. Stop injecting it and the two queries collide here. */
const transactionClient = () => {
  const queries = [];
  return {
    queries,
    async query(query) {
      const text = typeof query === "string" ? query : query.text;
      queries.push(text);
      if (text.includes("backend_type='client backend'"))
        return { rows: [{ count: 1 }] };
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
  assert.doesNotMatch(
    sql,
    /DROP\s+DATABASE|CREATE\s+DATABASE|pg_terminate_backend|\bTRUNCATE\b|\bDELETE\s+FROM\b/iu
  );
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
  assert.deepEqual(result, { migrations: 27, verified: true });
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

test("Fresh authorization rejects every gate short of token plus environment", () => {
  const cases = [
    ["missing token", undefined, { SEC2_FRESH_AUTHORIZED: "1" }],
    ["empty token", "", { SEC2_FRESH_AUTHORIZED: "1" }],
    [
      "wrong-case token",
      "sec2-fresh-authorized",
      { SEC2_FRESH_AUTHORIZED: "1" },
    ],
    ["C2B token", "SEC2-C2B-AUTHORIZED", { SEC2_FRESH_AUTHORIZED: "1" }],
    ["environment unset", "SEC2-FRESH-AUTHORIZED", {}],
    [
      "environment empty",
      "SEC2-FRESH-AUTHORIZED",
      { SEC2_FRESH_AUTHORIZED: "" },
    ],
    [
      "environment zero",
      "SEC2-FRESH-AUTHORIZED",
      { SEC2_FRESH_AUTHORIZED: "0" },
    ],
    [
      "environment true",
      "SEC2-FRESH-AUTHORIZED",
      { SEC2_FRESH_AUTHORIZED: "true" },
    ],
  ];
  for (const [description, token, environment] of cases)
    assert.throws(
      () => assertFreshAuthorization(token, environment),
      /Authorization rejected/u,
      description
    );
  assert.doesNotThrow(() =>
    assertFreshAuthorization("SEC2-FRESH-AUTHORIZED", {
      SEC2_FRESH_AUTHORIZED: "1",
    })
  );
});

const settlementClient = (counts) => {
  const queries = [];
  const remaining = [...counts];
  return {
    queries,
    async query(query) {
      queries.push(typeof query === "string" ? query : query.text);
      const count = remaining.length > 1 ? remaining.shift() : remaining[0];
      return { rows: [{ count }] };
    },
  };
};

test("connection settlement returns immediately when the fresh backend is alone", async () => {
  assert.equal(SETTLEMENT_BUDGET_MS, 2_000);
  assert.equal(SETTLEMENT_POLL_INTERVAL_MS, 100);
  /* A poll interval at or above the budget degenerates the loop to a single
     probe plus one sleep past the deadline. */
  assert.ok(SETTLEMENT_POLL_INTERVAL_MS < SETTLEMENT_BUDGET_MS);
  const client = settlementClient([1]);
  let waits = 0;
  await awaitConnectionSettlement(client, {
    now: () => 0,
    wait: async () => waits++,
  });
  assert.equal(waits, 0);
  assert.equal(client.queries.length, 1);
});

test("connection settlement polls once while a departing backend lingers", async () => {
  const client = settlementClient([2, 1]);
  let waits = 0;
  let clock = 0;
  await awaitConnectionSettlement(client, {
    now: () => (clock += 10),
    wait: async () => waits++,
  });
  assert.equal(waits, 1);
  assert.equal(client.queries.length, 2);
});

test("connection settlement fails closed after a bounded number of polls", async () => {
  const client = settlementClient([2]);
  let waits = 0;
  let clock = 0;
  await assert.rejects(
    awaitConnectionSettlement(client, {
      budgetMs: 200,
      now: () => (clock += 50),
      wait: async () => waits++,
    }),
    /settlement timed out/u
  );
  assert.ok(client.queries.length > 0);
  assert.ok(client.queries.length <= 10);
  assert.equal(waits, client.queries.length - 1);
});

test("settlement failure fails closed without repairing the committed reset", async () => {
  const clients = [transactionClient(), transactionClient()];
  let connections = 0;
  let freshSafetyChecks = 0;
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
        assertSafety: async (client) => {
          if (client === clients[1]) freshSafetyChecks++;
          return projection;
        },
        assertEmpty: async () => {},
        verifyCanonical: async () => {},
        verifySchema: async () => {},
        settle: async () => {
          throw new Error("SEC1 ResetBaseline settlement timed out.");
        },
      }
    ),
    /failed closed/u
  );
  assert.equal(connections, 2);
  assert.ok(clients[0].queries.includes("COMMIT"));
  assert.equal(freshSafetyChecks, 0);
  assert.equal(clients[1].queries.includes("BEGIN"), false);
});

test("ResetBaseline bounds statements and locks on every connection it opens", async () => {
  assert.equal(RESET_STATEMENT_TIMEOUT_MS, 120_000);
  assert.equal(RESET_LOCK_TIMEOUT_MS, 10_000);
  /* `connect` is deliberately NOT injected here: injecting it would skip the
     production connect builder, which is the thing under test. Injecting `pg`
     instead exercises that builder and captures the options it hands to pg. */
  const configs = [];
  class CapturingClient {
    constructor(config) {
      configs.push(config);
      Object.assign(this, transactionClient());
    }
    async connect() {}
    async end() {}
  }
  const projection = assertResetRoleModel(expectedRoles(), []);

  const result = await resetBaseline(
    {
      configText: resetConfig,
      migratorPassword: "synthetic-migrator-password",
    },
    {
      environment: {},
      pg: { Client: CapturingClient },
      runner: async () => {},
      assertSafety: async () => projection,
      assertEmpty: async () => {},
      verifyCanonical: async () => {},
      verifySchema: async () => {},
    }
  );
  assert.deepEqual(result, { migrations: 27, verified: true });
  assert.equal(configs.length, 2);
  for (const config of configs) {
    assert.ok(Object.hasOwn(config, "statement_timeout"));
    assert.ok(Object.hasOwn(config, "lock_timeout"));
    assert.equal(config.statement_timeout, RESET_STATEMENT_TIMEOUT_MS);
    assert.equal(config.lock_timeout, RESET_LOCK_TIMEOUT_MS);
  }
});

/* Each drift case below is a one-field mutation of the real 53-entry inventory
   driven through the shipped assertTriggerInventory, so the production
   comparison -- not node:assert -- is what has to reject it. */
const inventoryRows = () => TRIGGERS.map((entry) => ({ ...entry }));
const triggerIndex = (name) => {
  const index = TRIGGERS.findIndex((entry) => entry.name === name);
  assert.ok(index >= 0, name);
  return index;
};
const PLAIN_TRIGGER = triggerIndex("admin_users_retention_trigger");
const GUARDED_TRIGGER = triggerIndex(
  "catalog_brand_product_dependency_trigger"
);
const DEFERRED_TRIGGER = triggerIndex("catalog_products_activation_integrity");

const triggerClient = (rows) => ({
  async query(query) {
    const text = typeof query === "string" ? query : query.text;
    if (text.includes("FROM pg_trigger")) return { rows };
    throw new Error(`unexpected trigger query: ${text}`);
  },
});

test("trigger certification accepts an exactly matching projection", async () => {
  await assert.doesNotReject(
    assertTriggerInventory(triggerClient(inventoryRows()))
  );
});

test("trigger certification rejects every semantic drift class", async () => {
  const cases = [
    ["missing trigger", (rows) => rows.splice(1, 1)],
    ["extra trigger", (rows) => rows.push({ ...rows[0], name: "extra" })],
    [
      "wrong relation",
      (rows) => (rows[PLAIN_TRIGGER].relation = "public.orders"),
    ],
    [
      "wrong function",
      (rows) =>
        (rows[PLAIN_TRIGGER].function = "prevent_order_record_changes()"),
    ],
    ["disabled trigger", (rows) => (rows[PLAIN_TRIGGER].enabled = "D")],
    ["statement level", (rows) => (rows[PLAIN_TRIGGER].level = "STATEMENT")],
    ["wrong timing", (rows) => (rows[PLAIN_TRIGGER].timing = "AFTER")],
    ["changed event set", (rows) => (rows[PLAIN_TRIGGER].events = ["DELETE"])],
    [
      "reordered update columns",
      (rows) => (rows[PLAIN_TRIGGER].update_of_columns = ["is_active", "role"]),
    ],
    [
      "removed update column",
      (rows) => (rows[PLAIN_TRIGGER].update_of_columns = ["role"]),
    ],
    ["removed guard", (rows) => (rows[GUARDED_TRIGGER].when_condition = null)],
    [
      "altered guard",
      (rows) =>
        (rows[GUARDED_TRIGGER].when_condition =
          "(old.is_active OR (NOT new.is_active))"),
    ],
    [
      "deferrable flipped",
      (rows) => (rows[DEFERRED_TRIGGER].deferrable = false),
    ],
    [
      "initially deferred flipped",
      (rows) => (rows[DEFERRED_TRIGGER].initially_deferred = false),
    ],
  ];

  for (const [description, mutate] of cases) {
    const rows = inventoryRows();
    mutate(rows);
    await assert.rejects(
      assertTriggerInventory(triggerClient(rows)),
      assert.AssertionError,
      description
    );
  }
});

/* verifyBootstrap exposes no injectable seam, so this fixture answers its whole
   projection. Its point is the trigger branch: with
   `await assertTriggerInventory(client)` deleted from verifyBootstrap the
   drifted cases below resolve, and only a client that satisfies every other
   assertion can show that. */
const bootstrapClient = (triggers = inventoryRows()) => ({
  async query(query) {
    const text = typeof query === "string" ? query : query.text;
    if (text.includes("FROM public.pgmigrations"))
      return {
        rows: EXPECTED_MIGRATIONS.map((name) => ({
          name: name.replace(/\.js$/u, ""),
        })),
      };
    if (text.includes("relation.relkind IN ('r','p','v')"))
      return {
        rows: [
          ...Object.keys(TABLE_GRANTS).map((name) => ({
            name,
            kind: name === "product_set_components" ? "v" : "r",
            owner: MIGRATOR_ROLE,
          })),
          ...INTERNAL_RELATIONS.map((name) => ({
            name,
            kind: "r",
            owner: MIGRATOR_ROLE,
          })),
        ].sort((left, right) => left.name.localeCompare(right.name)),
      };
    if (text.includes("relation.relkind='S'"))
      return {
        rows: SEQUENCES.map((name) => ({ name, owner: MIGRATOR_ROLE })).sort(
          (left, right) => left.name.localeCompare(right.name)
        ),
      };
    if (text.includes("has_function_privilege"))
      return {
        rows: [...EXECUTE_GRANTS].sort().map((signature) => ({ signature })),
      };
    if (text.includes("FROM pg_proc routine"))
      return {
        rows: ROUTINES.map((signature) => ({
          signature,
          owner: MIGRATOR_ROLE,
        })),
      };
    if (text.includes("FROM pg_trigger")) return { rows: triggers };
    if (text.includes("information_schema.role_table_grants"))
      return {
        rows: Object.entries(TABLE_GRANTS).flatMap(([table_name, privileges]) =>
          privileges.map((privilege_type) => ({ table_name, privilege_type }))
        ),
      };
    if (text.includes("has_database_privilege"))
      return {
        rows: [
          {
            db_connect: true,
            db_create: false,
            db_temp: false,
            postgres_connect: false,
            template_connect: false,
            schema_usage: true,
            schema_create: false,
            order_sequence: true,
            ledger_sequence: false,
            public_table_grants: 0,
            public_routine_grants: 0,
            public_sequence_grants: 0,
            public_database_grants: 0,
            public_schema_grants: 0,
            app_default_grants: 0,
          },
        ],
      };
    throw new Error(`unexpected bootstrap query: ${text}`);
  },
});

test("verifyBootstrap certifies triggers, not only relations, routines and grants", async () => {
  await assert.doesNotReject(verifyBootstrap(bootstrapClient()));
  const altered = inventoryRows();
  altered[GUARDED_TRIGGER] = {
    ...altered[GUARDED_TRIGGER],
    when_condition: null,
  };
  await assert.rejects(
    verifyBootstrap(bootstrapClient(altered)),
    assert.AssertionError
  );
  const missing = inventoryRows();
  missing.splice(PLAIN_TRIGGER, 1);
  await assert.rejects(
    verifyBootstrap(bootstrapClient(missing)),
    assert.AssertionError
  );
});

/* Plan risk K-2: the WHEN guards are the one hand-transcribed field in the
   frozen inventory, and a flipped AND/OR silently widens or narrows a real
   control. They are restated here as literals -- not derived from TRIGGERS --
   so changing the constant and changing this test are two deliberate acts. */
test("the frozen trigger inventory pins every WHEN guard literally", () => {
  const guarded = TRIGGERS.filter(
    ({ when_condition }) => when_condition !== null
  );
  assert.equal(guarded.length, 6);
  assert.deepEqual(
    guarded.map(({ name, when_condition }) => [name, when_condition]),
    [
      [
        "catalog_brand_product_dependency_trigger",
        "(old.is_active AND (NOT new.is_active))",
      ],
      [
        "catalog_category_product_dependency_trigger",
        "(old.is_active AND (NOT new.is_active))",
      ],
      [
        "product_option_types_owner_trigger",
        "(old.product_id IS DISTINCT FROM new.product_id)",
      ],
      [
        "product_option_values_owner_trigger",
        "(old.option_type_id IS DISTINCT FROM new.option_type_id)",
      ],
      [
        "product_variants_owner_trigger",
        "(old.product_id IS DISTINCT FROM new.product_id)",
      ],
      [
        "variant_option_values_owner_trigger",
        "((old.variant_id IS DISTINCT FROM new.variant_id) OR (old.option_type_id IS DISTINCT FROM new.option_type_id))",
      ],
    ]
  );
});

test("the frozen trigger inventory is internally consistent and byte-ordered", () => {
  const EVENT_ORDER = ["INSERT", "DELETE", "UPDATE", "TRUNCATE"];
  assert.equal(TRIGGERS.length, 53);
  assert.equal(
    new Set(TRIGGERS.map(({ relation, name }) => `${relation} ${name}`)).size,
    TRIGGERS.length
  );
  for (const entry of TRIGGERS) {
    const where = `${entry.relation} ${entry.name}`;
    assert.equal(entry.enabled, "O", where);
    assert.ok(ROUTINES.includes(entry.function), where);
    assert.ok(["ROW", "STATEMENT"].includes(entry.level), where);
    assert.ok(["BEFORE", "AFTER", "INSTEAD OF"].includes(entry.timing), where);
    assert.ok(entry.events.length > 0, where);
    assert.deepEqual(
      [...entry.events],
      EVENT_ORDER.filter((event) => entry.events.includes(event)),
      where
    );
    if (entry.update_of_columns.length > 0)
      assert.ok(entry.events.includes("UPDATE"), where);
    if (entry.initially_deferred) assert.ok(entry.deferrable, where);
  }
  const byteOrder = (left, right) =>
    left.relation < right.relation
      ? -1
      : left.relation > right.relation
        ? 1
        : left.name < right.name
          ? -1
          : left.name > right.name
            ? 1
            : 0;
  assert.deepEqual(
    TRIGGERS.map(({ relation, name }) => `${relation} ${name}`),
    [...TRIGGERS]
      .sort(byteOrder)
      .map(({ relation, name }) => `${relation} ${name}`)
  );
});

/* Every fake client above matches on "FROM pg_trigger" and hands back canned
   rows, so the frozen TRIGGERS constant is proven but the query that produces
   the rows is not. These pin the load-bearing fragments of the projection
   itself. Whitespace is normalized; the SQL tokens are not. */
const normalizedTriggerSql = TRIGGER_INVENTORY_SQL.replaceAll(/\s+/gu, " ");

test("the trigger projection SQL keeps its filter, extraction and byte ordering", () => {
  /* System-generated foreign-key enforcement triggers are not application
     controls; without this the projection silently gains dozens of rows. */
  assert.ok(
    normalizedTriggerSql.includes(
      "WHERE n.nspname='public' AND NOT t.tgisinternal"
    )
  );
  /* One contiguous block, not three substrings: dropping either COLLATE "C"
     makes the comparison locale-dependent and dropping the whole clause makes
     row order nondeterministic, yet each leaves the others satisfied. */
  assert.ok(
    normalizedTriggerSql.includes(
      'ORDER BY (n.nspname||\'.\'||c.relname) COLLATE "C", t.tgname::text COLLATE "C"'
    )
  );
  /* K-2: the WHEN guards are the whole reason the risk note exists. Replacing
     this extraction with NULL::text reports every guard as absent, and the
     frozen inventory would then have to be wrong to notice. */
  assert.ok(
    normalizedTriggerSql.includes(
      "(regexp_match(pg_get_triggerdef(t.oid), " +
        "'.{35,} WHEN \\((.+)\\) EXECUTE FUNCTION'))[1] AS when_condition"
    )
  );
  /* UPDATE OF column lists are a real narrowing of a control; a constant empty
     array would report every trigger as unrestricted. */
  assert.ok(
    normalizedTriggerSql.includes(
      "COALESCE((SELECT array_agg(a.attname ORDER BY cols.ord) " +
        "FROM unnest(t.tgattr) WITH ORDINALITY AS cols(attnum,ord) " +
        "JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=cols.attnum), " +
        "ARRAY[]::name[])::text[] AS update_of_columns"
    )
  );
});

/* main() is not exported, so the CLI gate has no behavioural seam. Whitespace is
   normalized; the tokens are not. */
const bootstrapSource = readFileSync(
  new URL("./schemaBootstrap.js", import.meta.url),
  "utf8"
).replaceAll(/\s+/gu, " ");

test("the reset CLI demands a token argument and authorizes before any work", () => {
  assert.ok(
    bootstrapSource.includes(
      'process.argv.length !== (mode === "reset" ? 4 : 3)'
    )
  );
  assert.ok(
    bootstrapSource.includes(
      'if (mode === "reset") assertFreshAuthorization(process.argv[3]);'
    )
  );
  /* schemaBootstrap.js claims in a comment that the gate runs before standard
     input is read. Presence alone does not prove that: moved below the
     JSON.parse(await readStandardInput()) line, an unauthorized invocation is
     handed the migrator password on stdin before being rejected. Same idiom as
     run.ps1's gate-before-password-read check. */
  const mainSource = bootstrapSource.slice(
    bootstrapSource.indexOf("const main = async () => {")
  );
  const gateIndex = mainSource.indexOf("assertFreshAuthorization(");
  const inputIndex = mainSource.indexOf("readStandardInput(");
  assert.ok(gateIndex > 0);
  assert.ok(inputIndex > gateIndex);
});

/* Database-scope residue survives DROP SCHEMA public CASCADE, so each sub-select
   is a distinct precondition. The fake reset client answers the whole safety
   query from one canned object, so nothing else proves any of these are read.
   S1: pg_user_mappings is the PLURAL view -- the singular pg_user_mapping
   catalog denies the non-superuser migrator and Fresh can never pass at all. */
test("the reset safety query reads every database-scope residue catalog", () => {
  const residueSql = bootstrapSource.slice(
    bootstrapSource.indexOf("prod_present,"),
    bootstrapSource.indexOf(") prepared_transactions")
  );
  for (const catalog of [
    "pg_event_trigger",
    "pg_extension",
    "pg_db_role_setting",
    "pg_largeobject_metadata",
    "pg_publication",
    "pg_subscription",
    "pg_foreign_data_wrapper",
    "pg_foreign_server",
    "pg_user_mappings)",
    "pg_replication_slots",
    "pg_prepared_xacts",
  ])
    assert.ok(residueSql.includes(`FROM ${catalog}`), catalog);
});

const runScript = readFileSync(new URL("./run.ps1", import.meta.url), "utf8");
const invokeNodeProcess = runScript.slice(
  runScript.indexOf("function Invoke-NodeProcess"),
  runScript.indexOf("function Invoke-PowerShellOfflineCheck")
);

/* The launcher is PowerShell, so there is no importable seam: these are source
   assertions by necessity. Whitespace is normalized so reformatting cannot fail
   them, but operators are not, because the operators ARE the control. */
const normalizedRunScript = runScript.replaceAll(/\s+/gu, " ");
const invokeNodeProcessCode = invokeNodeProcess
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .join("\n");

test("run.ps1 exposes Fresh as the only gated destructive mode", () => {
  assert.match(runScript, /\[ValidateSet\([^)]*'Fresh'[^)]*\)\]/u);
  assert.doesNotMatch(runScript, /ResetBaseline/u);
  assert.ok(runScript.includes("[string]$Authorization = ''"));
  assert.doesNotMatch(runScript, /SEC2-C2B-AUTHORIZED/u);
  /* One contiguous block, not three independent substrings: separately, each of
     `-or`->`-and`, `if ($Mode -eq 'Fresh')`->`if ($false)`, `-cne`->`-ne` and
     `throw`->`Write-Warning` leaves the other checks satisfied. */
  assert.ok(
    normalizedRunScript.includes(
      "if ($Mode -eq 'Fresh') { " +
        "if ($Authorization -cne 'SEC2-FRESH-AUTHORIZED' -or " +
        "[Environment]::GetEnvironmentVariable('SEC2_FRESH_AUTHORIZED', 'Process') -cne '1') { " +
        "throw 'Authorization rejected.' } }"
    )
  );
  /* Fresh must stay mapped to the destructive node mode; 'bootstrap' here would
     make Fresh silently non-destructive while every other check still passes. */
  assert.ok(
    normalizedRunScript.includes(
      "$SchemaMode = if ($Mode -eq 'CertifyAtomicity') { 'certify' } " +
        "elseif ($Mode -eq 'Fresh') { 'reset' } else { 'bootstrap' }"
    )
  );
  /* The gate must precede the password prompt: moved after it, an unauthorized
     caller is handed the migrator password prompt before being rejected. */
  const gateIndex = runScript.indexOf(
    "$Authorization -cne 'SEC2-FRESH-AUTHORIZED'"
  );
  const passwordIndex = runScript.indexOf(
    "$MigratorPassword = Read-PrivateMigratorPassword"
  );
  assert.ok(gateIndex > 0);
  assert.ok(passwordIndex > gateIndex);
});

test("run.ps1 bounds only the Fresh child and drains both pipes concurrently", () => {
  /* Slice sanity: a renamed function marker would make indexOf return -1 and
     silently turn this slice into most of the file, passing every check below. */
  assert.ok(invokeNodeProcess.length > 0);
  /* The slice is ~2858 bytes; a renamed end marker runs it to EOF at 10895.
     Detection is identical anywhere from ~3000 to ~10800, so 8000 keeps the
     same detection with half the spurious-failure risk. */
  assert.ok(invokeNodeProcess.length < 8000);
  /* Measured on the comment-stripped body: a comment naming these symbols would
     otherwise satisfy every check below. */
  assert.ok(invokeNodeProcessCode.includes("[int]$TimeoutMilliseconds = 0"));
  assert.ok(
    invokeNodeProcessCode.includes("$Process.WaitForExit($TimeoutMilliseconds)")
  );
  assert.ok(
    invokeNodeProcessCode.includes("$Process.StandardOutput.ReadToEndAsync()")
  );
  assert.ok(
    invokeNodeProcessCode.includes("$Process.StandardError.ReadToEndAsync()")
  );
  assert.ok(invokeNodeProcessCode.includes("$Process.Kill("));
  /* Both reads must be started BEFORE WaitForExit or the child deadlocks filling
     one pipe buffer. Measured on the comment-stripped body: the warning comment
     above the code names both symbols in this order and would satisfy it. */
  const readIndex = invokeNodeProcessCode.indexOf("ReadToEndAsync");
  const waitIndex = invokeNodeProcessCode.indexOf("WaitForExit");
  assert.ok(readIndex > 0);
  assert.ok(waitIndex > 0);
  assert.ok(readIndex < waitIndex);
  /* Word-anchored: the bare substring also matches "1800000", so widening the
     bound from 3 to 30 minutes would otherwise pass. */
  assert.equal(
    (runScript.match(/-TimeoutMilliseconds 180000\b/gu) ?? []).length,
    1
  );
  assert.ok(
    runScript.includes(
      '$SchemaMode $Authorization" $BootstrapInput -TimeoutMilliseconds 180000'
    )
  );
});

test("run.ps1 forwards child stderr unconditionally, never behind a mode check", () => {
  assert.ok(
    invokeNodeProcess.includes(
      "if ($ErrorOutput) { [Console]::Error.Write($ErrorOutput) }"
    )
  );
  assert.doesNotMatch(invokeNodeProcess, /\$Mode/u);
});

test("run.ps1 forwards whatever the timed-out child wrote, under a bounded wait", () => {
  const timeoutBranch = invokeNodeProcess.slice(
    invokeNodeProcess.indexOf("if (-not $Exited) {")
  );
  assert.ok(timeoutBranch.includes("$OutTask.Wait(2000)"));
  assert.ok(timeoutBranch.includes("$ErrTask.Wait(2000)"));
  assert.ok(timeoutBranch.includes("[Console]::Out.Write($OutTask.Result)"));
  assert.ok(timeoutBranch.includes("[Console]::Error.Write($ErrTask.Result)"));
  /* No unbounded wait on the timeout path -- that is the hang being escaped. */
  assert.doesNotMatch(timeoutBranch, /\.Wait\(\)|\.WaitAll\(|Task\]::WaitAll/u);
  assert.ok(
    timeoutBranch.indexOf("$ErrTask.Wait(2000)") <
      timeoutBranch.indexOf("throw 'The Fresh rebuild process")
  );
});

/* A bare /reset/iu over this file passes only by coincidence: it is unanchored
   and case-insensitive, so .Reset(), Reset-Variable, "preset" or the words
   "password reset" in any comment would fire it -- and sec2AuthRun.ps1 is under
   active R10 work with a Recovery mode and a password path. Assert the specific
   destructive tokens instead. */
test("sec2AuthRun.ps1 carries no Fresh or destructive schema path", () => {
  const authScript = readFileSync(
    new URL("./sec2AuthRun.ps1", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(authScript, /'Fresh'/u);
  assert.doesNotMatch(
    authScript,
    /SEC2-FRESH-AUTHORIZED|DROP\s+SCHEMA|schemaBootstrap\.js["'\s]+reset/u
  );
});
