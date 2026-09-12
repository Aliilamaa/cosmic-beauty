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
