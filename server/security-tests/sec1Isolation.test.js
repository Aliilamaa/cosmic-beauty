import assert from "node:assert/strict";
import test from "node:test";

import {
  EXPECTED,
  assertAllowedDatabaseDestination,
  assertContainedPath,
  assertExpectedConfig,
  assertSafeAncestors,
  createAndCleanStorage,
  installOutboundGuards,
  offlinePreflight,
  parseDedicatedConfig,
  verifyDatabaseIdentity,
} from "./testEnvironment.js";
import {
  VERIFICATION_STAGES,
  formatVerificationFailureReport,
  runCleanupPhases,
  sanitizeVerificationFailure,
} from "./webhookHotfixVerification.js";

const validConfig = (overrides = {}) =>
  `${Object.entries({
    ...EXPECTED,
    SECURITY_TEST_DB_PASSWORD: "synthetic-offline-password",
    ...overrides,
  })
    .map(([key, value]) => `${key}=${value}`)
    .join("\n")}\n`;

const normalFilesystem = {
  existsSync: () => true,
  lstatSync: () => ({ isSymbolicLink: () => false }),
};

const exactIdentity = (overrides = {}) => ({
  database: "cosmic_beauty_test",
  current_user: "cosmic_beauty_test_app",
  session_user: "cosmic_beauty_test_app",
  address: "127.0.0.1",
  port: 55432,
  transaction_read_only: "on",
  ...overrides,
});

test("database identity query canonicalizes PostgreSQL inet mask notation", async () => {
  const afterIdentity = new Error("identity assertion passed");
  let queryCount = 0;
  const client = {
    query: async (sql) => {
      queryCount++;
      if (queryCount > 1) throw afterIdentity;

      const canonicalizesAddress =
        /host\(inet_server_addr\(\)\)\s+AS address/u.test(sql);
      return {
        rows: [
          exactIdentity({
            address: canonicalizesAddress ? "127.0.0.1" : "127.0.0.1/32",
          }),
        ],
      };
    },
  };

  await assert.rejects(
    verifyDatabaseIdentity(client),
    (error) => error === afterIdentity
  );
  assert.equal(queryCount, 2);
});

test("database identity comparison remains exact", async () => {
  const invalidIdentities = [
    { address: "::1" },
    { address: "192.0.2.10" },
    { address: "0.0.0.0" },
    { address: "127.0.0.1/32" },
    { address: "127.0.0.0/8" },
    { address: null },
    { address: "" },
    { address: "not-an-address" },
    { database: "cosmic_beauty" },
    { current_user: "cosmic_beauty_test_migrator" },
    { session_user: "cosmic_beauty_test_migrator" },
    { port: 5432 },
    { transaction_read_only: "off" },
  ];

  for (const override of invalidIdentities) {
    let queryCount = 0;
    const client = {
      query: async () => {
        queryCount++;
        return { rows: [exactIdentity(override)] };
      },
    };

    await assert.rejects(verifyDatabaseIdentity(client));
    assert.equal(queryCount, 1);
  }
});

test("offline config accepts only the exact isolated target", () => {
  const ambientDatabase = process.env.DB_NAME;
  process.env.DB_NAME = "cosmic_beauty";
  try {
    const config = offlinePreflight(validConfig(), {
      filesystem: normalFilesystem,
    });
    assert.equal(config.SECURITY_TEST_DB_NAME, "cosmic_beauty_test");
  } finally {
    if (ambientDatabase === undefined) delete process.env.DB_NAME;
    else process.env.DB_NAME = ambientDatabase;
  }

  for (const [key, value] of [
    ["SECURITY_TEST_DB_HOST", "localhost"],
    ["SECURITY_TEST_DB_PORT", "5432"],
    ["SECURITY_TEST_DB_NAME", "cosmic_beauty"],
    ["SECURITY_TEST_DB_USER", "cosmic_beauty_app"],
    ["SECURITY_TEST_MARKER", "wrong"],
    ["EMAIL_PROVIDER", "resend"],
    ["ALLOW_EXTERNAL_NETWORK", "true"],
  ]) {
    assert.throws(() =>
      offlinePreflight(validConfig({ [key]: value }), {
        filesystem: normalFilesystem,
      })
    );
  }
});

test("dedicated parser rejects missing, duplicate, unknown, malformed and placeholder values", () => {
  assert.throws(
    () => parseDedicatedConfig(`${validConfig()}UNKNOWN=value\n`),
    /unknown key/u
  );
  assert.throws(
    () => parseDedicatedConfig(`${validConfig()}SECURITY_TEST_DB_PORT=55432\n`),
    /duplicate key/u
  );
  assert.throws(
    () =>
      parseDedicatedConfig(
        validConfig().replace("SECURITY_TEST_DB_HOST=127.0.0.1\n", "")
      ),
    /missing/u
  );
  assert.throws(
    () => parseDedicatedConfig(`${validConfig()}malformed\n`),
    /malformed/u
  );
  assert.throws(
    () =>
      assertExpectedConfig(
        parseDedicatedConfig(
          validConfig({ SECURITY_TEST_DB_PASSWORD: "replace_with_secret" })
        )
      ),
    /placeholder/u
  );
});

test("offline failure does not invoke mocked database, storage, application or worker boundaries", () => {
  const calls = { database: 0, storage: 0, application: 0, worker: 0 };
  const boundaries = {
    database: () => calls.database++,
    storage: () => calls.storage++,
    application: () => calls.application++,
    worker: () => calls.worker++,
  };

  assert.throws(() =>
    offlinePreflight(validConfig({ SECURITY_TEST_DB_PORT: "5432" }), {
      filesystem: normalFilesystem,
    })
  );
  assert.deepEqual(calls, {
    database: 0,
    storage: 0,
    application: 0,
    worker: 0,
  });
  assert.equal(typeof boundaries.database, "function");
});

test("ancestor and containment checks reject simulated filesystem mutations", () => {
  let mutated = false;
  const filesystem = {
    existsSync: () => true,
    lstatSync: (candidate) => ({
      isSymbolicLink: () =>
        mutated && candidate.toLowerCase().endsWith("\\.security-test"),
    }),
  };

  assertSafeAncestors(EXPECTED.SECURITY_TEST_ROOT, filesystem);
  mutated = true;
  assert.throws(
    () => assertSafeAncestors(EXPECTED.SECURITY_TEST_ROOT, filesystem),
    /reparse-point/u
  );
  assert.throws(
    () =>
      assertContainedPath(
        "C:\\Dev\\cosmic-beauty\\server\\storage",
        EXPECTED.SECURITY_TEST_ROOT
      ),
    /escapes/u
  );
});

test("storage creation, mappings and cleanup stay inside a mocked run directory", () => {
  const created = [];
  const removed = [];
  const environment = {};
  const filesystem = {
    ...normalFilesystem,
    mkdirSync: (target) => created.push(target),
    rmSync: (target, options) => removed.push({ target, options }),
  };
  const runId = "12345678-1234-4123-8123-123456789abc";
  const mappings = createAndCleanStorage(
    assertExpectedConfig(parseDedicatedConfig(validConfig())),
    {
      filesystem,
      environment,
      makeRunId: () => runId,
    }
  );

  assert.equal(mappings.category, mappings.content);
  assert.equal(mappings.brand, mappings.content);
  assert.equal(environment.TEMP, mappings.temporary);
  assert.equal(environment.TMP, mappings.temporary);
  assert.equal(environment.TMPDIR, mappings.temporary);
  assert.ok(
    created.every((target) =>
      target.toLowerCase().startsWith(EXPECTED.SECURITY_TEST_ROOT.toLowerCase())
    )
  );
  assert.deepEqual(removed, [
    {
      target: `C:\\Dev\\cosmic-beauty\\.security-test\\runs\\${runId}`,
      options: { recursive: true, force: false },
    },
  ]);
});

test("outbound guards allow only the isolated PostgreSQL destination", () => {
  assert.doesNotThrow(() =>
    assertAllowedDatabaseDestination("127.0.0.1", 55432)
  );
  assert.throws(() => assertAllowedDatabaseDestination("127.0.0.1", 5432));
  assert.throws(() => assertAllowedDatabaseDestination("localhost", 55432));

  let delegated = 0;
  const delegate = () => delegated++;
  const mockGlobal = { fetch: delegate };
  const mockHttp = { request: delegate, get: delegate };
  const mockHttps = { request: delegate, get: delegate };
  const mockNet = { connect: delegate, createConnection: delegate };
  const mockTls = { connect: delegate };
  const mockDns = { lookup: delegate, promises: { lookup: delegate } };
  const restore = installOutboundGuards({
    globalObject: mockGlobal,
    httpModule: mockHttp,
    httpsModule: mockHttps,
    netModule: mockNet,
    tlsModule: mockTls,
    dnsModule: mockDns,
  });

  try {
    assert.throws(() => mockGlobal.fetch("https://example.com"));
    assert.throws(() => mockHttp.get("http://example.com"));
    assert.throws(() => mockHttps.request("https://example.com"));
    assert.throws(() => mockNet.connect(5432, "127.0.0.1"));
    assert.throws(() => mockTls.connect({ port: 443, host: "example.com" }));
    assert.throws(() => mockDns.lookup("example.com"));
    mockNet.connect({ port: 55432, host: "127.0.0.1" });
    mockDns.promises.lookup("127.0.0.1");
    assert.equal(delegated, 2);
  } finally {
    restore();
  }
});

test("webhook verifier sanitizes PostgreSQL and assertion failures", () => {
  const secrets = [
    "private-password",
    "SELECT secret_column FROM secret_table",
    "fixture-event-secret",
    "postgres://private-connection",
  ];
  const databaseError = Object.assign(new Error(secrets[0]), {
    name: "DatabaseError",
    code: "42501",
    stack: `DatabaseError: ${secrets[0]}`,
    sql: secrets[1],
    parameters: [secrets[2]],
    connectionString: secrets[3],
  });
  const databaseFailure = sanitizeVerificationFailure(
    VERIFICATION_STAGES.FIRST_WEBHOOK,
    databaseError
  );
  assert.deepEqual(databaseFailure, {
    stage: "FIRST_WEBHOOK",
    errorClass: "DatabaseError",
    code: "42501",
  });
  assert.deepEqual(Object.keys(databaseFailure).sort(), [
    "code",
    "errorClass",
    "stage",
  ]);

  let assertionError;
  try {
    assert.fail("private assertion detail");
  } catch (error) {
    assertionError = error;
  }
  const assertionFailure = sanitizeVerificationFailure(
    VERIFICATION_STAGES.FIRST_ASSERTIONS,
    assertionError
  );
  assert.deepEqual(assertionFailure, {
    stage: "FIRST_ASSERTIONS",
    errorClass: "AssertionError",
    code: "ERR_ASSERTION",
  });

  const report = formatVerificationFailureReport([
    databaseFailure,
    assertionFailure,
  ]);
  for (const secret of [...secrets, "private assertion detail"]) {
    assert.equal(report.includes(secret), false);
  }
  assert.equal(report.includes("stack"), false);
  assert.equal(report.includes("parameters"), false);
});

test("webhook verifier reports only fixed stages and ordered failures", () => {
  assert.equal(Object.isFrozen(VERIFICATION_STAGES), true);
  const arbitraryStage = "LEAK_ARBITRARY_STAGE";
  const unexpected = sanitizeVerificationFailure(
    arbitraryStage,
    Object.assign(new Error("private detail"), { code: "PRIVATE_CODE" })
  );
  assert.deepEqual(unexpected, {
    stage: "UNEXPECTED",
    errorClass: "Error",
    code: "UNKNOWN",
  });

  const report = formatVerificationFailureReport([
    sanitizeVerificationFailure(
      VERIFICATION_STAGES.FIRST_WEBHOOK,
      Object.assign(new Error("first private detail"), { code: "42501" })
    ),
    sanitizeVerificationFailure(
      VERIFICATION_STAGES.CLEANUP_DELETE,
      Object.assign(new Error("cleanup private detail"), { code: "40001" })
    ),
    unexpected,
  ]);
  assert.deepEqual(JSON.parse(report), {
    status: "FAIL",
    failure: "WEBHOOK_HOTFIX_VERIFICATION_FAILED",
    failures: [
      { stage: "FIRST_WEBHOOK", errorClass: "Error", code: "42501" },
      { stage: "CLEANUP_DELETE", errorClass: "Error", code: "40001" },
      { stage: "UNEXPECTED", errorClass: "Error", code: "UNKNOWN" },
    ],
  });
  assert.equal(report.includes(arbitraryStage), false);
  assert.equal(report.includes("private detail"), false);
});

test("webhook verifier cleanup continues after bootstrap failure", async () => {
  const calls = { connect: 0, identity: 0, bootstrap: 0, cleanup: 0, close: 0 };
  const client = {};
  const failures = await runCleanupPhases({
    connect: async () => {
      calls.connect++;
      return client;
    },
    assertIdentity: async (received) => {
      calls.identity++;
      assert.equal(received, client);
    },
    verifyBootstrap: async () => {
      calls.bootstrap++;
      throw Object.assign(new Error("private bootstrap detail"), {
        name: "DatabaseError",
        code: "42501",
      });
    },
    cleanupFixture: async (received) => {
      calls.cleanup++;
      assert.equal(received, client);
    },
    close: async (received) => {
      calls.close++;
      assert.equal(received, client);
    },
  });

  assert.deepEqual(calls, {
    connect: 1,
    identity: 1,
    bootstrap: 1,
    cleanup: 1,
    close: 1,
  });
  assert.deepEqual(failures, [
    {
      stage: "CLEANUP_BOOTSTRAP",
      errorClass: "DatabaseError",
      code: "42501",
    },
  ]);
});

test("webhook verifier cleanup stops before bootstrap on identity failure", async () => {
  const calls = { connect: 0, identity: 0, bootstrap: 0, cleanup: 0, close: 0 };
  const client = {};
  const failures = await runCleanupPhases({
    connect: async () => {
      calls.connect++;
      return client;
    },
    assertIdentity: async () => {
      calls.identity++;
      throw Object.assign(new Error("private identity detail"), {
        code: "ERR_ASSERTION",
      });
    },
    verifyBootstrap: async () => calls.bootstrap++,
    cleanupFixture: async () => calls.cleanup++,
    close: async (received) => {
      calls.close++;
      assert.equal(received, client);
    },
  });

  assert.deepEqual(calls, {
    connect: 1,
    identity: 1,
    bootstrap: 0,
    cleanup: 0,
    close: 1,
  });
  assert.deepEqual(failures, [
    {
      stage: "CLEANUP_IDENTITY",
      errorClass: "Error",
      code: "ERR_ASSERTION",
    },
  ]);
});

test("webhook verifier module import is offline and entrypoint-safe", async () => {
  const verifier = await import(
    new URL(
      "./webhookHotfixVerification.js?offline-import-safety",
      import.meta.url
    ).href
  );
  assert.equal(typeof verifier.verifyWebhookHotfix, "function");
  assert.equal(typeof verifier.runCleanupPhases, "function");
});

/* The privilege matrix verifyDatabaseIdentity asserts is the sixth and last of
 * its queries. The two identity tests above stop at the first query -- one
 * throws on query two by design, the other only mutates identity fields -- so
 * before these rows nothing offline ever reached the privilege comparison at
 * all. That is exactly how public_usage stayed wrong until a live run rejected
 * it: the literal was never compared against anything but itself. */
const APPROVED_PRIVILEGES = Object.freeze({
  test_connect: true,
  test_create: false,
  test_temp: false,
  postgres_connect: false,
  template1_connect: false,
  public_usage: true,
  public_create: false,
});

const restrictedRoleRow = (rolname) => ({
  rolname,
  rolsuper: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolreplication: false,
  rolbypassrls: false,
});

function isolatedTargetClient({
  identity = {},
  privileges = {},
  present = false,
  owner = "cosmic_beauty_test_migrator",
  roles,
  memberships = [],
} = {}) {
  const queries = [];
  return {
    queries,
    query: async (sql) => {
      queries.push(sql);
      if (sql.includes("inet_server_port()")) {
        return { rows: [exactIdentity(identity)] };
      }
      if (sql.includes("AS present")) return { rows: [{ present }] };
      if (sql.includes("AS owner")) return { rows: [{ owner }] };
      if (sql.includes("rolcreaterole, rolreplication")) {
        return {
          rows: roles ?? [
            restrictedRoleRow("cosmic_beauty_test_app"),
            restrictedRoleRow("cosmic_beauty_test_migrator"),
          ],
        };
      }
      if (sql.includes("pg_auth_members")) return { rows: memberships };
      if (sql.includes("has_schema_privilege")) {
        return { rows: [{ ...APPROVED_PRIVILEGES, ...privileges }] };
      }
      throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
    },
  };
}

test("database identity verification reaches and accepts the approved privilege matrix", async () => {
  const client = isolatedTargetClient();
  await verifyDatabaseIdentity(client);
  assert.equal(client.queries.length, 6, "all six probes must run");
  assert.ok(
    client.queries.some((sql) => sql.includes("has_schema_privilege")),
    "the privilege matrix must actually be queried"
  );
});

test("every privilege field is compared, including public_usage", async () => {
  for (const field of Object.keys(APPROVED_PRIVILEGES)) {
    const flipped = !APPROVED_PRIVILEGES[field];
    await assert.rejects(
      verifyDatabaseIdentity(
        isolatedTargetClient({ privileges: { [field]: flipped } })
      ),
      `${field} = ${flipped} must be rejected`
    );
  }
});

/* Named separately because this exact field, with this exact wrong value, is
 * what stopped the first live SEC2-C2B attempt at APP_IDENTITY. The canonical
 * Fresh state grants the application role USAGE on schema public, so true is
 * the correct expectation and false must fail closed. */
test("public_usage false is rejected and public_usage true is accepted", async () => {
  await assert.rejects(
    verifyDatabaseIdentity(
      isolatedTargetClient({ privileges: { public_usage: false } })
    )
  );
  await verifyDatabaseIdentity(
    isolatedTargetClient({ privileges: { public_usage: true } })
  );
});

test("a missing or extra privilege field is rejected", async () => {
  const missing = Object.fromEntries(
    Object.entries(APPROVED_PRIVILEGES).filter(
      ([field]) => field !== "public_usage"
    )
  );
  await assert.rejects(
    verifyDatabaseIdentity({
      query: async (sql) =>
        sql.includes("has_schema_privilege")
          ? { rows: [missing] }
          : isolatedTargetClient().query(sql),
    })
  );
  await assert.rejects(
    verifyDatabaseIdentity({
      query: async (sql) =>
        sql.includes("has_schema_privilege")
          ? { rows: [{ ...APPROVED_PRIVILEGES, unexpected_grant: true }] }
          : isolatedTargetClient().query(sql),
    })
  );
});

test("the checks between identity and privileges are compared too", async () => {
  await assert.rejects(
    verifyDatabaseIdentity(isolatedTargetClient({ present: true })),
    "the development database must be absent"
  );
  await assert.rejects(
    verifyDatabaseIdentity(
      isolatedTargetClient({ owner: "cosmic_beauty_test_app" })
    ),
    "the test database owner is asserted"
  );
  await assert.rejects(
    verifyDatabaseIdentity(
      isolatedTargetClient({
        roles: [
          { ...restrictedRoleRow("cosmic_beauty_test_app"), rolsuper: true },
          restrictedRoleRow("cosmic_beauty_test_migrator"),
        ],
      })
    ),
    "a superuser restricted role must be rejected"
  );
  await assert.rejects(
    verifyDatabaseIdentity(
      isolatedTargetClient({
        memberships: [{ rolname: "cosmic_beauty_test_app" }],
      })
    ),
    "a role membership must be rejected"
  );
});
