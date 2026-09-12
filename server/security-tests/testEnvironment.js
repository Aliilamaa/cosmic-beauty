import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import tls from "node:tls";
import workerThreads from "node:worker_threads";

export const EXPECTED = Object.freeze({
  SECURITY_TEST_MARKER: "cosmic_beauty_sec1",
  SECURITY_TEST_DB_HOST: "127.0.0.1",
  SECURITY_TEST_DB_PORT: "55432",
  SECURITY_TEST_DB_NAME: "cosmic_beauty_test",
  SECURITY_TEST_DB_USER: "cosmic_beauty_test_app",
  SECURITY_TEST_CLUSTER_DATA_DIR:
    "C:\\Dev\\cosmic-beauty-security-postgres\\data",
  SECURITY_TEST_ROOT: "C:\\Dev\\cosmic-beauty\\.security-test",
  EMAIL_PROVIDER: "disabled",
  ALLOW_EXTERNAL_NETWORK: "false",
});

const REQUIRED_KEYS = new Set([
  ...Object.keys(EXPECTED),
  "SECURITY_TEST_DB_PASSWORD",
]);

const fail = (message) => {
  throw new Error(`SEC1-E2 preflight rejected: ${message}`);
};

export const parseDedicatedConfig = (text) => {
  const config = Object.create(null);

  for (const [index, sourceLine] of text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/u)
    .entries()) {
    const line = sourceLine.trim();
    if (!line || line.startsWith("#")) continue;

    const separator = line.indexOf("=");
    if (separator < 1) fail(`malformed line ${index + 1}`);

    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!/^[A-Z][A-Z0-9_]*$/u.test(key))
      fail(`invalid key on line ${index + 1}`);
    if (!REQUIRED_KEYS.has(key)) fail(`unknown key ${key}`);
    if (Object.hasOwn(config, key)) fail(`duplicate key ${key}`);
    if (!value) fail(`empty value for ${key}`);
    config[key] = value;
  }

  for (const key of REQUIRED_KEYS) {
    if (!Object.hasOwn(config, key)) fail(`missing ${key}`);
  }

  return config;
};

const canonicalWindowsPath = (value) => path.win32.resolve(value).toLowerCase();

export const assertExpectedConfig = (config) => {
  for (const [key, expected] of Object.entries(EXPECTED)) {
    const actual =
      key.endsWith("_DIR") || key.endsWith("_ROOT")
        ? canonicalWindowsPath(config[key])
        : config[key];
    const normalizedExpected =
      key.endsWith("_DIR") || key.endsWith("_ROOT")
        ? canonicalWindowsPath(expected)
        : expected;
    if (actual !== normalizedExpected)
      fail(`${key} does not match the approved target`);
  }

  if (config.SECURITY_TEST_DB_PASSWORD.startsWith("replace_with_")) {
    fail("the application password is still a placeholder");
  }

  const storageRoot = canonicalWindowsPath(config.SECURITY_TEST_ROOT);
  const clusterRoot = canonicalWindowsPath(
    config.SECURITY_TEST_CLUSTER_DATA_DIR
  );
  if (
    storageRoot === clusterRoot ||
    storageRoot.startsWith(`${clusterRoot}\\`) ||
    clusterRoot.startsWith(`${storageRoot}\\`)
  ) {
    fail("storage and PostgreSQL paths overlap");
  }

  return Object.freeze({ ...config });
};

const pathSegments = (target) => {
  const resolved = path.win32.resolve(target);
  const root = path.win32.parse(resolved).root;
  const relativeSegments = resolved
    .slice(root.length)
    .split("\\")
    .filter(Boolean);
  const segments = [root];
  for (const segment of relativeSegments) {
    segments.push(path.win32.join(segments.at(-1), segment));
  }
  return segments;
};

export const assertSafeAncestors = (target, filesystem = fs) => {
  for (const candidate of pathSegments(target)) {
    if (!filesystem.existsSync(candidate)) continue;
    const stat = filesystem.lstatSync(candidate);
    if (stat.isSymbolicLink())
      fail(`reparse-point ancestor detected at ${candidate}`);
  }
};

export const assertContainedPath = (candidate, approvedRoot) => {
  const resolvedCandidate = canonicalWindowsPath(candidate);
  const resolvedRoot = canonicalWindowsPath(approvedRoot);
  if (
    resolvedCandidate !== resolvedRoot &&
    !resolvedCandidate.startsWith(`${resolvedRoot}\\`)
  ) {
    fail("runtime path escapes the approved storage root");
  }
};

export const offlinePreflight = (text, { filesystem = fs } = {}) => {
  const config = assertExpectedConfig(parseDedicatedConfig(text));
  assertSafeAncestors(config.SECURITY_TEST_CLUSTER_DATA_DIR, filesystem);
  assertSafeAncestors(config.SECURITY_TEST_ROOT, filesystem);
  return config;
};

const extractDestination = (args) => {
  if (typeof args[0] === "object" && args[0] !== null) {
    return {
      host: args[0].host ?? args[0].hostname,
      port: Number(args[0].port),
    };
  }
  return { port: Number(args[0]), host: args[1] };
};

export const assertAllowedDatabaseDestination = (host, port) => {
  if (
    host !== EXPECTED.SECURITY_TEST_DB_HOST ||
    Number(port) !== Number(EXPECTED.SECURITY_TEST_DB_PORT)
  ) {
    throw new Error(
      "SEC1-E2 outbound guard blocked a non-isolated destination"
    );
  }
};

export const installOutboundGuards = ({
  globalObject = globalThis,
  httpModule = http,
  httpsModule = https,
  netModule = net,
  tlsModule = tls,
  dnsModule = dns,
  http2Module = http2,
  dgramModule = dgram,
  childProcessModule = childProcess,
  workerThreadsModule = workerThreads,
  allowDatabaseConnections = true,
} = {}) => {
  const restorers = [];
  const replace = (owner, key, replacement) => {
    const original = owner[key];
    owner[key] = replacement(original);
    restorers.push(() => {
      owner[key] = original;
    });
  };
  const block = () =>
    function blockedOutboundRequest() {
      throw new Error("SEC1-E2 outbound guard blocked an external request");
    };
  const allowDatabase = (original) =>
    function guardedDatabaseConnection(...args) {
      const { host, port } = extractDestination(args);
      assertAllowedDatabaseDestination(host, port);
      return Reflect.apply(original, this, args);
    };
  const allowLoopbackLookup = (original) =>
    function guardedLookup(hostname, ...args) {
      if (hostname !== EXPECTED.SECURITY_TEST_DB_HOST) {
        throw new Error("SEC1-E2 outbound guard blocked DNS resolution");
      }
      return Reflect.apply(original, this, [hostname, ...args]);
    };

  if (typeof globalObject.fetch === "function")
    replace(globalObject, "fetch", block);
  replace(httpModule, "request", block);
  replace(httpModule, "get", block);
  replace(httpsModule, "request", block);
  replace(httpsModule, "get", block);
  const guardConnection = allowDatabaseConnections ? allowDatabase : block;
  const guardLookup = allowDatabaseConnections ? allowLoopbackLookup : block;
  replace(netModule, "connect", guardConnection);
  replace(netModule, "createConnection", guardConnection);
  if (netModule.Socket?.prototype?.connect) {
    replace(netModule.Socket.prototype, "connect", guardConnection);
  }
  replace(tlsModule, "connect", guardConnection);
  replace(dnsModule, "lookup", guardLookup);
  if (dnsModule.promises?.lookup)
    replace(dnsModule.promises, "lookup", guardLookup);

  /* HTTP/2, datagrams, subprocesses and worker threads are never legitimate for
   * either mode, so they fail closed before a session, socket, process or
   * thread can be created -- in the database-allowed variant too. */
  replace(http2Module, "connect", block);
  replace(dgramModule, "createSocket", block);
  for (const method of [
    "exec",
    "execFile",
    "execFileSync",
    "execSync",
    "fork",
    "spawn",
    "spawnSync",
  ]) {
    replace(childProcessModule, method, block);
  }
  replace(workerThreadsModule, "Worker", block);

  return () => {
    for (const restore of restorers.reverse()) restore();
  };
};

export const installNoOutboundGuards = (options = {}) =>
  installOutboundGuards({ ...options, allowDatabaseConnections: false });

const expectOne = (rows, description) => {
  assert.equal(rows.length, 1, description);
  return rows[0];
};

export const verifyDatabaseIdentity = async (client) => {
  const identity = expectOne(
    (
      await client.query(`
        SELECT current_database() AS database,
               current_user AS current_user,
               session_user AS session_user,
               host(inet_server_addr()) AS address,
               inet_server_port() AS port,
               current_setting('transaction_read_only') AS transaction_read_only
      `)
    ).rows,
    "one identity row is required"
  );
  assert.deepEqual(identity, {
    database: EXPECTED.SECURITY_TEST_DB_NAME,
    current_user: EXPECTED.SECURITY_TEST_DB_USER,
    session_user: EXPECTED.SECURITY_TEST_DB_USER,
    address: EXPECTED.SECURITY_TEST_DB_HOST,
    port: Number(EXPECTED.SECURITY_TEST_DB_PORT),
    transaction_read_only: "on",
  });

  const absence = expectOne(
    (
      await client.query(
        "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'cosmic_beauty') AS present"
      )
    ).rows,
    "one database-presence row is required"
  );
  assert.equal(absence.present, false, "cosmic_beauty must be absent");

  const ownership = expectOne(
    (
      await client.query(`
        SELECT owner.rolname AS owner
        FROM pg_database database
        JOIN pg_roles owner ON owner.oid = database.datdba
        WHERE database.datname = current_database()
      `)
    ).rows,
    "the test database must have one owner"
  );
  assert.equal(ownership.owner, "cosmic_beauty_test_migrator");

  const roles = (
    await client.query(`
      SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
      FROM pg_roles
      WHERE rolname IN ('cosmic_beauty_test_app', 'cosmic_beauty_test_migrator')
      ORDER BY rolname
    `)
  ).rows;
  assert.equal(roles.length, 2, "both restricted roles must exist");
  for (const role of roles) {
    assert.equal(role.rolsuper, false);
    assert.equal(role.rolcreatedb, false);
    assert.equal(role.rolcreaterole, false);
    assert.equal(role.rolreplication, false);
    assert.equal(role.rolbypassrls, false);
  }

  const memberships = (
    await client.query(`
      SELECT member.rolname
      FROM pg_auth_members membership
      JOIN pg_roles member ON member.oid = membership.member
      WHERE member.rolname IN ('cosmic_beauty_test_app', 'cosmic_beauty_test_migrator')
    `)
  ).rows;
  assert.equal(
    memberships.length,
    0,
    "restricted roles must have no memberships"
  );

  const privileges = expectOne(
    (
      await client.query(`
        SELECT has_database_privilege(current_user, current_database(), 'CONNECT') AS test_connect,
               has_database_privilege(current_user, current_database(), 'CREATE') AS test_create,
               has_database_privilege(current_user, current_database(), 'TEMPORARY') AS test_temp,
               has_database_privilege(current_user, 'postgres', 'CONNECT') AS postgres_connect,
               has_database_privilege(current_user, 'template1', 'CONNECT') AS template1_connect,
               has_schema_privilege(current_user, 'public', 'USAGE') AS public_usage,
               has_schema_privilege(current_user, 'public', 'CREATE') AS public_create
      `)
    ).rows,
    "one privilege row is required"
  );
  assert.deepEqual(privileges, {
    test_connect: true,
    test_create: false,
    test_temp: false,
    postgres_connect: false,
    template1_connect: false,
    public_usage: false,
    public_create: false,
  });
};

export const createAndCleanStorage = (
  config,
  { filesystem = fs, environment = process.env, makeRunId = randomUUID } = {}
) => {
  const root = config.SECURITY_TEST_ROOT;
  const runsRoot = path.win32.join(root, "runs");
  const runId = makeRunId();
  const runRoot = path.win32.join(runsRoot, runId);
  const mappings = {
    product: path.win32.join(runRoot, "catalog-images"),
    content: path.win32.join(runRoot, "content-images"),
    category: path.win32.join(runRoot, "content-images"),
    brand: path.win32.join(runRoot, "content-images"),
    temporary: path.win32.join(runRoot, "tmp"),
  };

  for (const target of [
    root,
    runsRoot,
    runRoot,
    ...new Set(Object.values(mappings)),
  ]) {
    assertContainedPath(target, root);
    assertSafeAncestors(target, filesystem);
    filesystem.mkdirSync(target, { recursive: true });
    assertSafeAncestors(target, filesystem);
  }

  environment.TEMP = mappings.temporary;
  environment.TMP = mappings.temporary;
  environment.TMPDIR = mappings.temporary;

  assert.equal(
    path.win32.dirname(runRoot).toLowerCase(),
    runsRoot.toLowerCase()
  );
  assert.match(
    runId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
  );
  assertContainedPath(runRoot, root);
  for (const target of [runRoot, ...new Set(Object.values(mappings))]) {
    assertSafeAncestors(target, filesystem);
  }
  filesystem.rmSync(runRoot, { recursive: true, force: false });
  return mappings;
};

export const runLiveVerification = async (text) => {
  const config = offlinePreflight(text);
  const restoreNetwork = installOutboundGuards();
  let pool;
  let client;

  try {
    const { Pool } = await import("pg");
    pool = new Pool({
      host: config.SECURITY_TEST_DB_HOST,
      port: Number(config.SECURITY_TEST_DB_PORT),
      database: config.SECURITY_TEST_DB_NAME,
      user: config.SECURITY_TEST_DB_USER,
      password: config.SECURITY_TEST_DB_PASSWORD,
      ssl: false,
      max: 1,
      connectionTimeoutMillis: 3000,
    });
    client = await pool.connect();
    await client.query("BEGIN READ ONLY");
    await verifyDatabaseIdentity(client);
    await client.query("ROLLBACK");
    client.release();
    client = undefined;
    await pool.end();
    pool = undefined;

    const storageMappings = createAndCleanStorage(config);
    return {
      databaseVerified: true,
      rolledBack: true,
      poolClosed: true,
      storageMappings,
    };
  } finally {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
    if (pool) await pool.end();
    restoreNetwork();
  }
};

const readStandardInput = async () => {
  let content = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) content += chunk;
  return content;
};

const main = async () => {
  const mode = process.argv[2];
  if (
    !new Set(["preflight", "verify"]).has(mode) ||
    process.argv.length !== 3
  ) {
    throw new Error("Use only the SEC1-E2 PowerShell launcher");
  }
  const input = await readStandardInput();
  if (mode === "preflight") {
    offlinePreflight(input);
    console.log("SEC1-E2 Node preflight passed.");
    return;
  }
  const result = await runLiveVerification(input);
  console.log(JSON.stringify(result));
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
