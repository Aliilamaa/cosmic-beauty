import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  buildRecoveryBaseline,
  certifyRecoveryResidue,
  classifyRecoverySequences,
  RECOVERY_SEQUENCE_BASELINE,
  runSec2BaselineRecovery,
  SEC2_RECOVERY_AUTHORIZATION,
} from "./sec2AuthBaselineRecovery.js";
import {
  APPLICATION_TABLES,
  BASELINE_CATEGORY_COLUMNS,
  FOREIGN_KEY_INVENTORY_SQL,
  OWNED_SEQUENCE_INVENTORY_SQL,
} from "./sec2Harness.js";
import { deriveFixtureUsername } from "./sec2AuthFixtures.js";
import {
  TRUNCATE_COMPANION_RELATIONS,
  TRUNCATE_RELATIONS,
} from "./sec2Harness.js";
import { FIXTURE_OPERATIONS } from "./sec2AuthPlan.js";
import {
  APP_ROLE,
  MIGRATOR_ROLE,
  EXPECTED_MIGRATIONS,
  INTERNAL_RELATIONS,
  TABLE_GRANTS,
  ROUTINES,
  SEQUENCES,
  TRIGGERS,
  EXECUTE_GRANTS,
  VIEW_RELATIONS,
} from "./schemaBootstrap.js";
import { EXPECTED } from "./testEnvironment.js";

/* The real catalog: pgmigrations.id is SERIAL, so the unfiltered owned-sequence
   inventory always reports pgmigrations_id_seq alongside the orders sequence.
   certifyOwnedSequenceInventory excludes it by owner -- pgmigrations is never
   truncated -- rather than by pretending the catalog omits it. */
const inventory = [
  {
    sequence_name: "orders_order_number_seq",
    owner_table: "orders",
    owner_column: "order_number",
  },
  {
    sequence_name: "pgmigrations_id_seq",
    owner_table: "pgmigrations",
    owner_column: "id",
  },
];

const category = (name, index) => ({
  id: `1111111${index}-1111-4111-8111-111111111111`,
  name,
  normalized_name: name.toLowerCase(),
  parent_id: null,
  display_order: index,
  is_active: true,
  archived_at: null,
  archived_by_user_id: null,
  version: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  created_by_user_id: null,
  updated_by_user_id: null,
  image_id: null,
});

assert.deepEqual(
  Object.keys(category("Makeup", 0)).sort(),
  [...BASELINE_CATEGORY_COLUMNS].sort()
);

const residueTables = [
  "admin_notifications",
  "admin_password_tokens",
  "admin_session_csrf_tokens",
  "admin_sessions",
  "admin_users",
  "audit_events",
  "auth_rate_limits",
  "email_deliveries",
  "email_delivery_attempts",
];

const inspectionsFor = (current, overrides = {}) =>
  residueTables.map((table_name) => ({
    table_name,
    total: current.rowCounts[table_name],
    attributable: current.rowCounts[table_name],
    ...overrides[table_name],
  }));

const currentBaseline = () => ({
  categories: [
    "Makeup",
    "Skincare",
    "Haircare",
    "Supplements",
    "Body Care",
  ].map(category),
  rowCounts: Object.fromEntries(
    APPLICATION_TABLES.map((table) => [
      table,
      table === "catalog_categories" ? 5 : 0,
    ])
  ),
  ledger: {},
  ownership: {},
  acls: {},
  sequences: {
    orders_order_number_seq: { last_value: "1", is_called: false },
  },
});

test("recovery certifies the complete owned-sequence inventory and treats order advancement as unexplained", () => {
  assert.deepEqual(
    classifyRecoverySequences({
      inventory,
      states: {
        orders_order_number_seq: { last_value: "1", is_called: false },
      },
    }),
    { orders_order_number_seq: "EXACT_CANONICAL" }
  );
  assert.deepEqual(
    classifyRecoverySequences({
      inventory,
      states: {
        orders_order_number_seq: { last_value: "2", is_called: true },
      },
    }),
    { orders_order_number_seq: "UNEXPLAINED" }
  );
  assert.equal(
    RECOVERY_SEQUENCE_BASELINE.orders_order_number_seq.mayAdvanceDuringC2B,
    false
  );
});

test("recovery baseline accepts bounded auth residue and rejects unrelated rows", () => {
  const current = currentBaseline();
  current.rowCounts.admin_users = 29;
  const baseline = buildRecoveryBaseline(current, inspectionsFor(current));
  assert.equal(baseline.rowCounts.admin_users, 0);
  assert.deepEqual(baseline.sequences.orders_order_number_seq, {
    last_value: "1",
    is_called: false,
  });

  const unexplained = currentBaseline();
  unexplained.rowCounts.orders = 1;
  assert.throws(
    () => buildRecoveryBaseline(unexplained, inspectionsFor(unexplained)),
    /unexplained residue/u
  );
});

test("recovery requires row attribution and rejects unprovable rate-limit residue", () => {
  const current = currentBaseline();
  current.rowCounts.admin_users = 2;
  assert.throws(
    () =>
      certifyRecoveryResidue({
        rowCounts: current.rowCounts,
        inspections: inspectionsFor(current, {
          admin_users: { total: 2, attributable: 1 },
        }),
      }),
    /unexplained rows/u
  );

  current.rowCounts.admin_users = 0;
  current.rowCounts.auth_rate_limits = 1;
  assert.throws(
    () => buildRecoveryBaseline(current, inspectionsFor(current)),
    /residue ceiling/u
  );
});

test("recovery rejects authorization before importing pg and imports no live execution modules", async () => {
  let imports = 0;
  const result = await runSec2BaselineRecovery(
    { authorization: "wrong" },
    { importPg: async () => (imports += 1) }
  );
  assert.equal(result.outcome, "ABORT");
  assert.equal(imports, 0);
  const source = await readFile(
    new URL("./sec2AuthBaselineRecovery.js", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(
    source,
    /sec2AuthScenarios|sec2AuthFixtureHashWorker|createApp|emailProvider/u
  );
  const launcherSource = await readFile(
    new URL("./sec2AuthLauncher.js", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(launcherSource, /from "\.\/sec2AuthRunner\.js"/u);
  assert.match(
    launcherSource,
    /const loadLiveRunner = \(\) => import\("\.\/sec2AuthRunner\.js"\)/u
  );
});

// A SQL-shaped in-memory adapter: production identity/bootstrap/capture/cleanup
// functions run unchanged. Unknown SQL fails instead of silently succeeding.
function recoveryDatabase({ residue = false, before, fresh, settlement } = {}) {
  const state = {
    tables: Object.fromEntries(
      [...APPLICATION_TABLES, ...TRUNCATE_COMPANION_RELATIONS].map((table) => [
        table,
        [],
      ])
    ),
    ledger: EXPECTED_MIGRATIONS.map((name, index) => ({
      id: index + 1,
      name: name.slice(0, -3),
      run_on: new Date("2026-01-01T00:00:00.000Z"),
    })),
    legacy: { custom_state: false, components: false },
    protectedSequence: { last_value: "26", is_called: true },
    sequences: {
      orders_order_number_seq: { last_value: "1", is_called: false },
    },
    inventory: structuredClone(inventory),
    relations: [...APPLICATION_TABLES, ...INTERNAL_RELATIONS]
      .map((name) => ({
        name,
        kind: VIEW_RELATIONS.includes(name) ? "v" : "r",
        owner: MIGRATOR_ROLE,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    privileges: Object.entries(TABLE_GRANTS).flatMap(
      ([table_name, privileges]) =>
        privileges.map((privilege_type) => ({ table_name, privilege_type }))
    ),
    superuser: false,
  };
  state.tables.catalog_categories = currentBaseline().categories;
  if (residue) {
    const { id } = FIXTURE_OPERATIONS[0];
    const username = deriveFixtureUsername(id);
    state.tables.admin_users.push({
      id: "11111111-1111-4111-8111-111111111111",
      username,
      name: `SEC2 Runner Fixture (${id})`,
      email: `${username}@sec2-runner.invalid`,
      role: "staff",
      is_active: true,
      created_by: null,
      deactivated_by: null,
      password_hash: "synthetic-hash",
      password_set_at: "synthetic-date",
    });
  }
  before?.(state);
  let phase;
  let drifted = false;
  const clients = [];
  const sql = [];
  const mutations = [];
  class Client {
    constructor(config) {
      this.config = config;
      this.phase = phase;
      this.readOnly = false;
      this.ended = false;
      clients.push(this);
    }
    async connect() {
      assert.equal(this.config.host, "127.0.0.1");
      assert.equal(this.config.port, 55432);
      assert.equal(this.config.database, "cosmic_beauty_test");
      if (this.phase === "FRESH_VERIFICATION" && !drifted) {
        drifted = true;
        fresh?.(state);
      }
    }
    async end() {
      if (this.phase === "FRESH_VERIFICATION" && settlement === "end")
        throw new Error("synthetic-secret-end");
      this.ended = true;
    }
    async query(query, values) {
      assert.equal(this.ended, false);
      const text = typeof query === "string" ? query : query.text;
      const params = values ?? query.values;
      const normalized = text.replaceAll(/\s+/gu, " ").trim();
      sql.push({ client: this, text: normalized, params });
      const rows = (value) => ({ rows: structuredClone(value) });
      if (normalized === "BEGIN READ ONLY" || normalized === "BEGIN") {
        this.readOnly = normalized.endsWith("READ ONLY");
        this.transaction = structuredClone(state);
        return rows([]);
      }
      if (normalized === "ROLLBACK") {
        if (this.phase === "FRESH_VERIFICATION" && settlement === "rollback")
          throw new Error("synthetic-secret-rollback");
        if (this.transaction && !this.readOnly)
          Object.assign(state, this.transaction);
        this.transaction = undefined;
        return rows([]);
      }
      if (normalized === "COMMIT") {
        assert.equal(this.readOnly, false);
        this.transaction = undefined;
        return rows([]);
      }
      if (normalized.startsWith("TRUNCATE TABLE")) {
        assert.equal(this.readOnly, false);
        mutations.push(normalized);
        for (const table of TRUNCATE_RELATIONS) state.tables[table] = [];
        state.sequences.orders_order_number_seq = {
          last_value: "1",
          is_called: false,
        };
        return rows([]);
      }
      if (normalized.startsWith('INSERT INTO public."catalog_categories"')) {
        assert.equal(this.readOnly, false);
        mutations.push(normalized);
        const columns = BASELINE_CATEGORY_COLUMNS.filter(
          (column) => column !== "normalized_name"
        );
        const record = Object.fromEntries(
          columns.map((column, index) => [column, params[index]])
        );
        record.normalized_name = record.name.toLowerCase();
        state.tables.catalog_categories.push(record);
        return rows([]);
      }
      if (normalized.startsWith("SELECT pg_catalog.setval")) {
        assert.equal(this.readOnly, false);
        assert.equal(params[0], 'public."orders_order_number_seq"');
        mutations.push(normalized);
        state.sequences.orders_order_number_seq = {
          last_value: params[1],
          is_called: params[2],
        };
        return rows([]);
      }
      if (text === OWNED_SEQUENCE_INVENTORY_SQL) return rows(state.inventory);
      if (text === FOREIGN_KEY_INVENTORY_SQL)
        return rows([
          {
            constraint_name: "synthetic_fk",
            referencing_table: "admin_sessions",
            referenced_table: "admin_users",
          },
        ]);
      if (normalized.startsWith("SELECT current_database()")) {
        const identity = {
          database: "cosmic_beauty_test",
          current_user: this.config.user,
          session_user: this.config.user,
          address: "127.0.0.1",
          port: 55432,
          transaction_read_only: this.readOnly ? "on" : "off",
        };
        if (normalized.includes("AS rolsuper"))
          identity.rolsuper = state.superuser;
        return rows([identity]);
      }
      if (normalized.includes("AS present")) return rows([{ present: false }]);
      if (normalized.startsWith("SELECT owner.rolname AS owner"))
        return rows([{ owner: MIGRATOR_ROLE }]);
      if (normalized.includes("FROM pg_roles"))
        return rows(
          [APP_ROLE, MIGRATOR_ROLE].map((rolname) => ({
            rolname,
            rolsuper: state.superuser,
            rolcreatedb: false,
            rolcreaterole: false,
            rolreplication: false,
            rolbypassrls: false,
          }))
        );
      if (normalized.includes("FROM pg_auth_members")) return rows([]);
      if (normalized.startsWith("SELECT name FROM public.pgmigrations"))
        return rows(state.ledger.map(({ name }) => ({ name })));
      if (normalized.startsWith("SELECT id, name, run_on")) {
        assert.equal(params[0], EXPECTED_MIGRATIONS.length + 1);
        return rows(state.ledger.slice(0, params[0]));
      }
      if (normalized.includes("AS custom_state")) return rows([state.legacy]);
      if (normalized.endsWith("FROM public.pgmigrations_id_seq"))
        return rows([state.protectedSequence]);
      if (normalized.includes("AS last_value"))
        return rows([state.sequences.orders_order_number_seq]);
      if (normalized.includes("AS test_connect"))
        return rows([
          {
            test_connect: true,
            test_create: false,
            test_temp: false,
            postgres_connect: false,
            template1_connect: false,
            public_usage: true,
            public_create: false,
          },
        ]);
      if (normalized.includes("has_database_privilege"))
        return rows([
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
        ]);
      if (normalized.includes("relation.relkind IN"))
        return rows(state.relations);
      if (normalized.includes("relation.relkind='S'"))
        return rows(SEQUENCES.map((name) => ({ name, owner: MIGRATOR_ROLE })));
      if (normalized.includes("AS table_name, owner.rolname"))
        return rows(
          state.relations
            .filter(({ name }) => APPLICATION_TABLES.includes(name))
            .map(({ name, owner }) => ({ table_name: name, owner }))
        );
      if (normalized.includes("FROM pg_proc"))
        return rows(
          normalized.includes("has_function_privilege")
            ? [...EXECUTE_GRANTS].sort().map((signature) => ({ signature }))
            : ROUTINES.map((signature) => ({ signature, owner: MIGRATOR_ROLE }))
        );
      if (normalized.includes("FROM pg_trigger")) return rows(TRIGGERS);
      if (normalized.includes("information_schema.role_table_grants"))
        return rows(state.privileges);
      if (normalized.startsWith("WITH expected_fixture")) {
        const users = state.tables.admin_users.filter((user) => {
          const index = params[0].indexOf(user.username);
          return (
            index >= 0 &&
            user.name === params[1][index] &&
            user.role === params[2][index] &&
            user.is_active === params[3][index] &&
            user.email === `${user.username}@sec2-runner.invalid` &&
            user.created_by === null &&
            user.deactivated_by === null &&
            (user.password_hash === null) === (user.password_set_at === null)
          );
        });
        return rows(
          residueTables.map((table_name) => ({
            table_name,
            total: state.tables[table_name].length,
            attributable: table_name === "admin_users" ? users.length : 0,
          }))
        );
      }
      const count = normalized.match(
        /^SELECT count\(\*\)::integer AS count FROM public\."?([a-z0-9_]+)"?$/u
      );
      if (count)
        return rows([
          {
            count:
              count[1] === "pgmigrations"
                ? state.ledger.length
                : state.tables[count[1]].length,
          },
        ]);
      if (
        normalized.includes(
          'FROM public."catalog_categories" ORDER BY display_order'
        )
      )
        return rows(
          [...state.tables.catalog_categories].sort(
            (a, b) => a.display_order - b.display_order
          )
        );
      throw new Error("Unknown fake SQL");
    }
  }
  return {
    state,
    clients,
    sql,
    mutations,
    async run(extra = {}) {
      return runSec2BaselineRecovery(
        {
          authorization: SEC2_RECOVERY_AUTHORIZATION,
          environment: { NODE_ENV: "test", SEC2_RECOVERY_AUTHORIZED: "1" },
          configText: Object.entries({
            ...EXPECTED,
            SECURITY_TEST_DB_PASSWORD: "offline-application-password",
          })
            .map(([key, value]) => `${key}=${value}`)
            .join("\n"),
          migratorPassword: "offline-migrator-password",
          deadlineEpochMilliseconds: Date.now() + 1_440_000,
        },
        {
          importPg: async () => ({ Client }),
          emitStage: async (stage) => {
            phase = stage;
          },
          ...extra,
        }
      );
    },
  };
}

function assertRecoveryAbort(result) {
  assert.equal(result.outcome, "ABORT");
  assert.equal(result.baseline, "UNPROVEN");
  assert.equal(result.errors.primary.code, "RECOVERY_UNPROVEN");
  assert.doesNotMatch(
    JSON.stringify(result),
    /synthetic-secret|password|hash|SELECT|stack|run_on/u
  );
  assert.equal(Object.hasOwn(result, "baselineRestored"), false);
}

test("real recovery composition verifies unchanged state on a fresh read-only client without mutation", async () => {
  const fake = recoveryDatabase();
  const result = await fake.run();
  assert.equal(result.outcome, "PASS");
  assert.equal(result.baseline, "CERTIFIED");
  assert.equal(result.recovery, "VERIFIED_UNCHANGED");
  assert.deepEqual(
    fake.clients.map(({ config }) => config.user),
    [APP_ROLE, MIGRATOR_ROLE, MIGRATOR_ROLE]
  );
  assert.ok(fake.clients.every(({ ended }) => ended));
  assert.equal(fake.mutations.length, 0);
  assert.equal(fake.sql.filter(({ text }) => text === "BEGIN").length, 0);
  const freshQueries = fake.sql.filter(
    ({ client }) => client.phase === "FRESH_VERIFICATION"
  );
  assert.equal(freshQueries[0].text, "BEGIN READ ONLY");
  assert.equal(freshQueries.at(-1).text, "ROLLBACK");
  assert.equal(
    freshQueries.filter(({ text }) => text.startsWith("WITH expected_fixture"))
      .length,
    0
  );
  assert.equal(
    freshQueries.filter(({ text }) =>
      text.startsWith("SELECT id, name, run_on")
    ).length,
    1
  );
});

test("real recovery cleanup plan removes mutable residue, commits, then captures actual fresh state", async () => {
  const fake = recoveryDatabase({ residue: true });
  const result = await fake.run();
  assert.equal(result.outcome, "PASS");
  assert.equal(result.recovery, "COMPLETE");
  assert.equal(fake.state.tables.admin_users.length, 0);
  assert.equal(fake.state.tables.catalog_categories.length, 5);
  assert.equal(fake.mutations.length, 7); // truncate + five categories + one owned sequence
  assert.equal(fake.sql.filter(({ text }) => text === "BEGIN").length, 1);
  assert.equal(fake.sql.filter(({ text }) => text === "COMMIT").length, 1);
  assert.deepEqual(
    fake.clients.map(({ config }) => config.user),
    [APP_ROLE, MIGRATOR_ROLE, MIGRATOR_ROLE, MIGRATOR_ROLE]
  );
  assert.ok(
    fake.sql.findIndex(({ text }) => text === "COMMIT") <
      fake.sql.findIndex(({ client }) => client.phase === "FRESH_VERIFICATION")
  );
});

test("cleanup claiming completion with attributable residue cannot certify the actual fresh state", async () => {
  const fake = recoveryDatabase({ residue: true });
  const result = await fake.run({
    runCleanup: async ({ migratorClient, baseline }) => {
      await migratorClient.query("BEGIN");
      baseline.rowCounts.admin_users = 1; // cannot change the private expectation
      await migratorClient.query("COMMIT");
    },
  });
  assertRecoveryAbort(result);
  assert.equal(fake.state.tables.admin_users.length, 1);
  assert.ok(
    fake.sql.some(
      ({ client, text }) =>
        client.phase === "FRESH_VERIFICATION" &&
        text.includes('count FROM public."admin_users"')
    )
  );
});

const eligibilityDifferences = {
  "unattributable HMAC residue": (state) =>
    state.tables.auth_rate_limits.push({}),
  "unexpected application rows": (state) => state.tables.orders.push({}),
  "category mismatch": (state) => {
    state.tables.catalog_categories[0].version = 2;
  },
  "schema inventory mismatch": (state) => state.relations.pop(),
  "migration ledger mismatch": (state) => {
    state.ledger[0].name = "unexpected";
  },
  "migration ledger overflow": (state) =>
    state.ledger.push(structuredClone(state.ledger[0])),
  "ownership mismatch": (state) => {
    state.relations[0].owner = APP_ROLE;
  },
  "ACL mismatch": (state) => state.privileges.pop(),
  "protected relation content": (state) => {
    state.legacy.custom_state = true;
  },
  "other protected relation content": (state) => {
    state.legacy.components = true;
  },
  "missing sequence": (state) => {
    state.inventory = [];
  },
  "extra sequence": (state) =>
    state.inventory.push({
      sequence_name: "unexpected_seq",
      owner_table: "orders",
      owner_column: "id",
    }),
  "misowned sequence": (state) => {
    state.inventory[0].owner_column = "id";
  },
  "changed sequence value": (state) => {
    state.sequences.orders_order_number_seq.last_value = "2";
  },
  "changed sequence called flag": (state) => {
    state.sequences.orders_order_number_seq.is_called = true;
  },
  "changed sequence value and flag": (state) => {
    state.sequences.orders_order_number_seq = {
      last_value: "2",
      is_called: true,
    };
  },
  "superuser identity": (state) => {
    state.superuser = true;
  },
};
for (const [name, before] of Object.entries(eligibilityDifferences)) {
  test(`recovery rejects ${name} before any writable connection or mutation`, async () => {
    const fake = recoveryDatabase({ residue: true, before });
    assertRecoveryAbort(await fake.run());
    assert.equal(
      fake.clients.some(({ phase }) => phase === "CLEANUP"),
      false
    );
    assert.equal(
      fake.sql.some(({ text }) => text === "BEGIN"),
      false
    );
    assert.equal(fake.mutations.length, 0);
  });
}

for (const [name, fresh] of Object.entries({
  ...eligibilityDifferences,
  "category identity drift": (state) => {
    state.tables.catalog_categories[0].id =
      "22222222-2222-4222-8222-222222222222";
  },
  "protected ledger entry drift": (state) => {
    state.ledger[0].id = 100;
  },
  "protected ledger timestamp drift": (state) => {
    state.ledger[0].run_on = new Date("2027-01-01");
  },
  "protected sequence value drift": (state) => {
    state.protectedSequence.last_value = "27";
  },
  "protected sequence called drift": (state) => {
    state.protectedSequence.is_called = false;
  },
})) {
  test(`fresh ${name} remains unproven despite successful eligibility and cleanup`, async () => {
    const fake = recoveryDatabase({ residue: true, fresh });
    assertRecoveryAbort(await fake.run());
    assert.equal(fake.sql.filter(({ text }) => text === "COMMIT").length, 1);
  });
}

for (const settlement of ["rollback", "end"]) {
  test(`exact fresh comparison cannot succeed after ${settlement} settlement failure`, async () => {
    const fake = recoveryDatabase({ settlement });
    assertRecoveryAbort(await fake.run());
    assert.equal(fake.mutations.length, 0);
  });
}

test("exact fresh comparison cannot certify an expired operational deadline", async () => {
  const fake = recoveryDatabase();
  const realNow = Date.now;
  try {
    let now = realNow();
    Date.now = () => now;
    assertRecoveryAbort(
      await fake.run({
        emitStage: async (stage) => {
          if (stage === "FRESH_VERIFICATION") now += 1_440_001;
        },
      })
    );
  } finally {
    Date.now = realNow;
  }
});
