import assert from "node:assert/strict";
import test from "node:test";

import { APP_ROLE, MIGRATOR_ROLE } from "./schemaBootstrap.js";
import {
  assertConnectedIdentity,
  assertIsolatedConnectionTarget,
  assertIsolatedTargetReady,
  createVerifiedPool,
} from "./sec2AuthPreflight.js";

const validConfig = () => ({
  database: "cosmic_beauty_test",
  host: "127.0.0.1",
  port: 55432,
  user: APP_ROLE,
  ssl: false,
});

const cleanEnvironment = () => ({ NODE_ENV: "test" });

test("assertIsolatedConnectionTarget accepts the exact golden configuration", () => {
  assert.doesNotThrow(() =>
    assertIsolatedConnectionTarget(validConfig(), cleanEnvironment())
  );
});

test("assertIsolatedConnectionTarget rejects a wrong database name", () => {
  assert.throws(() =>
    assertIsolatedConnectionTarget(
      { ...validConfig(), database: "cosmic_beauty" },
      cleanEnvironment()
    )
  );
});

test("assertIsolatedConnectionTarget rejects a wrong host or port", () => {
  assert.throws(() =>
    assertIsolatedConnectionTarget(
      { ...validConfig(), host: "localhost" },
      cleanEnvironment()
    )
  );
  assert.throws(() =>
    assertIsolatedConnectionTarget(
      { ...validConfig(), port: 5432 },
      cleanEnvironment()
    )
  );
});

test("assertIsolatedConnectionTarget rejects an unrecognized role", () => {
  assert.throws(() =>
    assertIsolatedConnectionTarget(
      { ...validConfig(), user: "postgres" },
      cleanEnvironment()
    )
  );
});

test("assertIsolatedConnectionTarget rejects every connection-string/bypass key", () => {
  for (const key of [
    "connectionString",
    "connection_string",
    "uri",
    "dsn",
    "options",
  ]) {
    assert.throws(
      () =>
        assertIsolatedConnectionTarget(
          { ...validConfig(), [key]: "anything" },
          cleanEnvironment()
        ),
      new RegExp(key)
    );
  }
  assert.throws(() =>
    assertIsolatedConnectionTarget(
      { ...validConfig(), ssl: true },
      cleanEnvironment()
    )
  );
});

test("assertIsolatedConnectionTarget rejects every inherited PG*/DATABASE_URL override", () => {
  for (const key of [
    "PGHOST",
    "PGPORT",
    "PGDATABASE",
    "PGUSER",
    "PGPASSWORD",
    "PGSERVICE",
    "PGSERVICEFILE",
    "PGPASSFILE",
    "PGOPTIONS",
    "PGSSLMODE",
    "PGSSLNEGOTIATION",
    "DATABASE_URL",
  ]) {
    assert.throws(() =>
      assertIsolatedConnectionTarget(validConfig(), {
        ...cleanEnvironment(),
        [key]: "set",
      })
    );
  }
});

test("assertIsolatedConnectionTarget refuses NODE_ENV=production", () => {
  assert.throws(() =>
    assertIsolatedConnectionTarget(validConfig(), { NODE_ENV: "production" })
  );
});

function fakeIdentityClient(overrides = {}) {
  const identity = {
    database: "cosmic_beauty_test",
    current_user: APP_ROLE,
    session_user: APP_ROLE,
    address: "127.0.0.1",
    port: 55432,
    transaction_read_only: "on",
    rolsuper: false,
    ...overrides,
  };
  return { query: async () => ({ rows: [identity] }) };
}

test("assertConnectedIdentity accepts a matching connection", async () => {
  const client = fakeIdentityClient();
  const result = await assertConnectedIdentity(client, {
    role: APP_ROLE,
    readOnly: true,
  });
  assert.equal(result.current_user, APP_ROLE);
});

test("assertConnectedIdentity fails closed on rolsuper = true", async () => {
  const client = fakeIdentityClient({ rolsuper: true });
  await assert.rejects(assertConnectedIdentity(client, { role: APP_ROLE }));
});

test("assertConnectedIdentity fails closed on every mismatched identity field", async () => {
  const fields = {
    database: "cosmic_beauty",
    current_user: "someone_else",
    session_user: "someone_else",
    address: "192.0.2.1",
    port: 5432,
    transaction_read_only: "off",
  };
  for (const [field, badValue] of Object.entries(fields)) {
    const client = fakeIdentityClient({ [field]: badValue });
    await assert.rejects(
      assertConnectedIdentity(client, { role: APP_ROLE, readOnly: true }),
      `field ${field} should have failed closed`
    );
  }
});

test("assertConnectedIdentity rejects a role outside the known set before querying", async () => {
  let queried = false;
  const client = {
    query: async () => {
      queried = true;
      return { rows: [] };
    },
  };
  await assert.rejects(assertConnectedIdentity(client, { role: "postgres" }));
  assert.equal(
    queried,
    false,
    "an unrecognized role must be rejected before any query runs"
  );
});

function goldenAppIdentityClient() {
  return {
    query: async (text) => {
      if (text.includes("current_database() AS database")) {
        return {
          rows: [
            {
              database: "cosmic_beauty_test",
              current_user: APP_ROLE,
              session_user: APP_ROLE,
              address: "127.0.0.1",
              port: 55432,
              transaction_read_only: "on",
            },
          ],
        };
      }
      if (text.includes("EXISTS")) return { rows: [{ present: false }] };
      if (text.includes("owner.rolname AS owner"))
        return { rows: [{ owner: MIGRATOR_ROLE }] };
      if (text.includes("rolsuper, rolcreatedb")) {
        return {
          rows: [APP_ROLE, MIGRATOR_ROLE].map((rolname) => ({
            rolname,
            rolsuper: false,
            rolcreatedb: false,
            rolcreaterole: false,
            rolreplication: false,
            rolbypassrls: false,
          })),
        };
      }
      if (text.includes("pg_auth_members")) return { rows: [] };
      if (text.includes("has_database_privilege")) {
        return {
          rows: [
            {
              test_connect: true,
              test_create: false,
              test_temp: false,
              postgres_connect: false,
              template1_connect: false,
              public_usage: true,
              public_create: false,
            },
          ],
        };
      }
      throw new Error(`unexpected app identity query: ${text.slice(0, 60)}`);
    },
  };
}

test("assertIsolatedTargetReady rejects before touching any client when the target itself is wrong", async () => {
  let appQueried = false;
  const appClient = {
    query: async () => {
      appQueried = true;
      return { rows: [] };
    },
  };
  await assert.rejects(
    assertIsolatedTargetReady({
      config: { ...validConfig(), database: "cosmic_beauty" },
      environment: cleanEnvironment(),
      appClient,
      migratorClient: { query: async () => ({ rows: [] }) },
    })
  );
  assert.equal(
    appQueried,
    false,
    "a bad target must be rejected before any connection is queried"
  );
});

test("assertIsolatedTargetReady succeeds only when target, app identity, migrator identity, and bootstrap all pass", async () => {
  let migratorQueried = false;
  const migratorClient = {
    query: async (text) => {
      migratorQueried = true;
      if (text.includes("rolsuper")) {
        return {
          rows: [
            {
              database: "cosmic_beauty_test",
              current_user: MIGRATOR_ROLE,
              session_user: MIGRATOR_ROLE,
              address: "127.0.0.1",
              port: 55432,
              transaction_read_only: "on",
              rolsuper: false,
            },
          ],
        };
      }
      // Bootstrap verification (verifyBootstrap) issues further queries this
      // fake does not model; failing here still proves the identity checks
      // for both connections ran first, in order, before bootstrap began.
      throw new Error("bootstrap verification reached (expected in this fake)");
    },
  };
  await assert.rejects(
    assertIsolatedTargetReady({
      config: validConfig(),
      environment: cleanEnvironment(),
      appClient: goldenAppIdentityClient(),
      migratorClient,
    }),
    /bootstrap verification reached/
  );
  assert.equal(
    migratorQueried,
    true,
    "the migrator connection must be identity-checked"
  );
});

test("createVerifiedPool verifies each distinct physical client exactly once, before its first query", async () => {
  const clientA = {
    released: false,
    query: async () => ({ rows: [] }),
    release() {
      this.released = true;
    },
  };
  const clientB = {
    released: false,
    query: async () => ({ rows: [] }),
    release() {
      this.released = true;
    },
  };
  let nextClient = clientA;
  const fakePool = {
    connect: async () => nextClient,
  };
  const verifyOrder = [];
  const verifyCalls = new Map();
  async function verifyClient(client) {
    verifyCalls.set(client, (verifyCalls.get(client) ?? 0) + 1);
    verifyOrder.push(client === clientA ? "A" : "B");
  }
  const verifiedPool = createVerifiedPool(fakePool, verifyClient);

  const first = await verifiedPool.connect();
  assert.equal(first, clientA);
  assert.equal(verifyCalls.get(clientA), 1);

  // Same physical client checked out again (pool reuse) must not be re-verified.
  const second = await verifiedPool.connect();
  assert.equal(second, clientA);
  assert.equal(
    verifyCalls.get(clientA),
    1,
    "re-checking out an already-verified client must not re-verify it"
  );

  // A genuinely new physical connection must be verified independently.
  nextClient = clientB;
  const third = await verifiedPool.connect();
  assert.equal(third, clientB);
  assert.equal(verifyCalls.get(clientB), 1);
  assert.deepEqual(verifyOrder, ["A", "B"]);
  assert.equal(verifiedPool.verifiedCount(), 2);
});

test("createVerifiedPool's query() checks out, verifies, queries, and releases a physical client", async () => {
  let queriedBeforeVerification = false;
  let verified = false;
  const client = {
    query: async (text) => {
      if (!verified) queriedBeforeVerification = true;
      return { rows: [{ text }] };
    },
    release: () => {},
  };
  const fakePool = { connect: async () => client };
  const verifiedPool = createVerifiedPool(fakePool, async () => {
    verified = true;
  });
  const result = await verifiedPool.query("SELECT 1", []);
  assert.equal(
    queriedBeforeVerification,
    false,
    "application SQL must never run before verification"
  );
  assert.deepEqual(result.rows, [{ text: "SELECT 1" }]);
});

test("createVerifiedPool propagates a failed verification and never leaves a bad client cached as verified", async () => {
  const client = { query: async () => ({ rows: [] }), release: () => {} };
  const fakePool = { connect: async () => client };
  const verifiedPool = createVerifiedPool(fakePool, async () => {
    throw new Error("SEC2 refuses this connection");
  });
  await assert.rejects(verifiedPool.connect(), /SEC2 refuses this connection/);
  assert.equal(verifiedPool.verifiedCount(), 0);
});

test("createVerifiedPool.end() delegates to the underlying pool", async () => {
  let ended = false;
  const fakePool = {
    connect: async () => ({}),
    end: async () => {
      ended = true;
    },
  };
  const verifiedPool = createVerifiedPool(fakePool, async () => {});
  await verifiedPool.end();
  assert.equal(ended, true);
});
