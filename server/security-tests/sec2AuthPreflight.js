/* SEC2-C2A fail-closed database preflight and connection-identity gating.
 *
 * Reuses SEC1/SEC2-B's own certified checks (assertAllowedDatabaseDestination,
 * verifyDatabaseIdentity, verifyBootstrap) rather than reimplementing identity
 * or grant verification. Adds only what those checks don't cover: rejecting
 * connection-string/environment bypass paths before pg is ever imported, and
 * verifying every individual physical connection's identity (not just one).
 */
import assert from "node:assert/strict";

import {
  APP_ROLE,
  DATABASE,
  MIGRATOR_ROLE,
  verifyBootstrap,
} from "./schemaBootstrap.js";
import {
  assertAllowedDatabaseDestination,
  verifyDatabaseIdentity,
} from "./testEnvironment.js";

const BLOCKED_ENVIRONMENT_KEYS = Object.freeze([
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
]);

const BLOCKED_CONFIG_KEYS = Object.freeze([
  "connectionString",
  "connection_string",
  "uri",
  "dsn",
  "options",
]);

export const KNOWN_ROLES = Object.freeze([APP_ROLE, MIGRATOR_ROLE]);

export function assertIsolatedConnectionTarget(
  config,
  environment = process.env
) {
  assert.ok(
    config && typeof config === "object",
    "a connection target config object is required"
  );
  for (const key of BLOCKED_CONFIG_KEYS) {
    assert.equal(
      Object.hasOwn(config, key),
      false,
      `SEC2 preflight rejects a "${key}" connection override`
    );
  }
  if (Object.hasOwn(config, "ssl")) {
    assert.equal(
      config.ssl,
      false,
      'SEC2 preflight only permits the explicit isolated-target setting "ssl: false"'
    );
  }
  assert.equal(
    config.database,
    DATABASE,
    "SEC2 preflight requires the exact isolated database name"
  );
  assertAllowedDatabaseDestination(config.host, config.port);
  assert.ok(
    KNOWN_ROLES.includes(config.user),
    "SEC2 preflight only recognizes the application or migrator role"
  );
  for (const key of BLOCKED_ENVIRONMENT_KEYS) {
    const value = environment[key];
    assert.ok(
      value === undefined || value === "",
      `SEC2 preflight rejects an inherited ${key} value`
    );
  }
  assert.notEqual(
    environment.NODE_ENV,
    "production",
    "SEC2 preflight refuses to proceed under NODE_ENV=production"
  );
}

async function fetchConnectionIdentity(client) {
  const result = await client.query(`
    SELECT current_database() AS database,
           current_user AS current_user,
           session_user AS session_user,
           host(inet_server_addr()) AS address,
           inet_server_port() AS port,
           current_setting('transaction_read_only') AS transaction_read_only,
           (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS rolsuper
  `);
  assert.equal(
    result.rows.length,
    1,
    "identity probe must return exactly one row"
  );
  return result.rows[0];
}

/*
 * verifyDatabaseIdentity is hard-coded to the app role in a read-only
 * transaction, so it can only certify connection #1 in the topology. Every
 * other connection (migrator probes, the fixture writer, every physical
 * connection inside the application pool, cleanup, and the post-cleanup
 * reverify) is certified here instead, against the role/state that connection
 * is expected to hold. A single verified connection never certifies another.
 */
export async function assertConnectedIdentity(client, expected) {
  const {
    role,
    database = DATABASE,
    host = "127.0.0.1",
    port = 55432,
    readOnly,
  } = expected;
  assert.ok(
    KNOWN_ROLES.includes(role),
    "SEC2 only ever expects the application or migrator role on a connection"
  );
  const identity = await fetchConnectionIdentity(client);
  assert.equal(
    identity.rolsuper,
    false,
    "SEC2 refuses any connection whose current_user reports rolsuper = true"
  );
  assert.equal(identity.database, database, "connection database mismatch");
  assert.equal(identity.current_user, role, "connection role mismatch");
  assert.equal(identity.session_user, role, "connection session_user mismatch");
  assert.equal(identity.address, host, "connection host mismatch");
  assert.equal(Number(identity.port), Number(port), "connection port mismatch");
  if (readOnly !== undefined) {
    assert.equal(
      identity.transaction_read_only,
      readOnly ? "on" : "off",
      "connection read-only/read-write state mismatch"
    );
  }
  return Object.freeze({ ...identity });
}

export async function assertIsolatedTargetReady({
  config,
  environment,
  appClient,
  migratorClient,
}) {
  assertIsolatedConnectionTarget(config, environment);
  await verifyDatabaseIdentity(appClient);
  await assertConnectedIdentity(migratorClient, {
    role: MIGRATOR_ROLE,
    readOnly: true,
  });
  await verifyBootstrap(migratorClient);
  return Object.freeze({ ready: true });
}

/*
 * Wraps a pool-shaped object ({ connect() }) so every DISTINCT physical
 * client is identity-verified exactly once, before it can run application
 * SQL -- never on the strength of a different connection, and never
 * re-verified on every checkout of an already-verified idle connection
 * (that would be redundant, not safer: it is still the same physical
 * connection). query() is implemented on top of the verified connect(), the
 * same checkout/release pattern pg.Pool.query() itself uses, so both call
 * shapes application services already use are covered.
 */
export function createVerifiedPool(pool, verifyClient) {
  const verified = new WeakMap();
  let verifiedCount = 0;

  function ensureVerified(client) {
    if (!verified.has(client)) {
      verifiedCount += 1;
      verified.set(
        client,
        Promise.resolve(verifyClient(client)).catch((error) => {
          verified.delete(client);
          verifiedCount -= 1;
          throw error;
        })
      );
    }
    return verified.get(client);
  }

  async function connect() {
    const client = await pool.connect();
    await ensureVerified(client);
    return client;
  }

  async function query(text, params) {
    const client = await connect();
    try {
      return await client.query(text, params);
    } finally {
      client.release();
    }
  }

  async function end() {
    if (typeof pool.end === "function") await pool.end();
  }

  return Object.freeze({
    connect,
    query,
    end,
    verifiedCount: () => verifiedCount,
  });
}
