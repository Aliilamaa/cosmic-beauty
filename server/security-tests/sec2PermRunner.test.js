import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  createApplicationConfig,
  createConnectionConfig,
  createInMemoryImageStorage,
  createRecordingRealtimePublisher,
  createSanitizedAbortResult,
  LIFECYCLE_PHASES,
  runSec2PermLive,
  runSec2PermOffline,
} from "./sec2PermRunner.js";
import { APP_ROLE, MIGRATOR_ROLE } from "./schemaBootstrap.js";
import { EXPECTED } from "./testEnvironment.js";
import { createOrderFixture, PERM_STORE_DETAILS } from "./sec2PermFixtures.js";
import { validateStoreDetails } from "../utils/validation.js";

const source = await readFile(
  new URL("./sec2PermRunner.js", import.meta.url),
  "utf8"
);

const appPassword = "synthetic-app-password";
const dedicated = Object.freeze({
  ...EXPECTED,
  SECURITY_TEST_DB_PASSWORD: appPassword,
});
const configText = `${Object.entries(dedicated)
  .map(([key, value]) => `${key}=${value}`)
  .join("\n")}\n`;

test("checkout creates valid Store Details through the counted Admin setup path", () => {
  assert.deepEqual(
    validateStoreDetails(PERM_STORE_DETAILS),
    PERM_STORE_DETAILS
  );
  assert.match(
    source,
    /const checkoutStore = await setupRequest\(\{\s*method: "PUT",\s*path: "\/api\/admin\/store-details",\s*jar: adminJar,\s*headers: \{\s*origin: context.clientUrl,\s*"x-csrf-token": context.sessions.admin.csrfToken,\s*\},\s*body: PERM_STORE_DETAILS,/u
  );
  assert.ok(
    source.indexOf("const checkoutStore =") < source.indexOf("const orderA =")
  );
  assert.match(source, /assert.equal\(\s*checkoutStore.status,\s*200/u);
});

test("checkout fixtures resolve private id and version without changing public checkout", async () => {
  const publicOrder = {
    trackingId: "CB-00000000000000000001",
    status: "placed",
  };
  const internal = { id: "c1c8ee69-d241-4275-8a0f-b60622616120", version: 1 };
  let requests = 0;
  let queries = 0;
  const transport = {
    async request(request) {
      requests += 1;
      assert.equal(request.method, "POST");
      assert.equal(request.path, "/api/storefront/orders");
      assert.equal(request.body.items[0].slug, "fixture-product");
      return { status: 201, body: JSON.stringify({ order: publicOrder }) };
    },
  };
  const sql = {
    async query(statement, values) {
      queries += 1;
      assert.equal(
        statement,
        "SELECT id,version FROM orders WHERE tracking_id=$1"
      );
      assert.deepEqual(values, [publicOrder.trackingId]);
      return { rowCount: 1, rows: [internal] };
    },
  };
  assert.deepEqual(
    await createOrderFixture(transport, {
      productSlug: "fixture-product",
      sql,
    }),
    { ...publicOrder, ...internal }
  );
  assert.deepEqual([requests, queries], [1, 1]);
  await assert.rejects(
    createOrderFixture(transport, {
      productSlug: "fixture-product",
      sql: { query: async () => ({ rowCount: 0, rows: [] }) },
    }),
    /checkout fixture Order must exist/u
  );
});

test("app and migrator connection identities keep separate credentials", () => {
  const migratorPassword = "synthetic-migrator-password";
  const app = createConnectionConfig(dedicated, APP_ROLE, appPassword);
  const migrator = createConnectionConfig(
    dedicated,
    MIGRATOR_ROLE,
    migratorPassword
  );

  assert.deepEqual(
    {
      host: app.host,
      port: app.port,
      database: app.database,
      user: app.user,
    },
    {
      host: "127.0.0.1",
      port: 55432,
      database: "cosmic_beauty_test",
      user: APP_ROLE,
    }
  );
  assert.equal(app.password, appPassword);
  assert.equal(migrator.password, migratorPassword);
  assert.notEqual(app.password, migrator.password);
  assert.equal(app.ssl, false);
  for (const key of ["connectionString", "options"])
    assert.equal(Object.hasOwn(app, key), false);
});

test("in-memory application configuration satisfies local storage validation", () => {
  const config = createApplicationConfig(dedicated);
  assert.equal(config.database.user, APP_ROLE);
  assert.equal(config.database.password, appPassword);
  assert.equal(config.catalog.imageStorageDirectory, "SEC2-PERM-IN-MEMORY");
  assert.equal(config.content.imageStorageDirectory, "SEC2-PERM-IN-MEMORY");
});

test("missing migrator credential fails before guards or database startup", async () => {
  let touched = false;
  const result = await runSec2PermLive(
    {
      authorization: "SEC2-PERM-AUTHORIZED",
      environment: { SEC2_PERM_LIVE_AUTHORIZED: "1", NODE_ENV: "test" },
      configText,
      deadlineEpochMilliseconds: Date.now() + 60_000,
    },
    {
      installGuards: () => {
        touched = true;
        return () => {};
      },
      importPg: async () => {
        touched = true;
        return {};
      },
    }
  );
  assert.equal(result.outcome, "ABORT");
  assert.equal(result.errors.primary.code, "CONFIGURATION_REJECTED");
  assert.equal(touched, false);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(appPassword, "u"));
});

test("realtime recorder and image storage expose checkpoint deltas", async () => {
  const realtime = createRecordingRealtimePublisher();
  const realtimeCheckpoint = realtime.checkpoint();
  realtime.publishAdmin("inventory.updated", { id: "one" });
  realtime.publishPublic("catalog.updated", { id: "two" });
  assert.deepEqual(
    realtime.since(realtimeCheckpoint).map(({ channel }) => channel),
    ["admin", "public"]
  );

  const storage = createInMemoryImageStorage();
  const storageCheckpoint = storage.checkpoint();
  await storage.put("one", Buffer.from("image"));
  assert.equal((await storage.read("one")).toString(), "image");
  await storage.delete("one");
  assert.deepEqual(
    storage.since(storageCheckpoint).map(({ operation }) => operation),
    ["put", "delete"]
  );
});

test("offline verification installs and restores its guard", async () => {
  let installed = 0;
  let restored = 0;
  const result = await runSec2PermOffline({
    installGuards: () => {
      installed += 1;
      return () => {
        restored += 1;
      };
    },
  });
  assert.equal(result.outcome, "PASS");
  assert.deepEqual([installed, restored], [1, 1]);
});

test("authorization and production rejection happen before DB or guard startup", async () => {
  let touched = false;
  const dependencies = {
    importPg: async () => {
      touched = true;
    },
    installGuards: () => {
      touched = true;
      return () => {};
    },
  };
  const unauthorized = await runSec2PermLive(
    { authorization: "wrong", environment: {} },
    dependencies
  );
  assert.equal(unauthorized.outcome, "ABORT");
  const production = await runSec2PermLive(
    {
      authorization: "SEC2-PERM-AUTHORIZED",
      environment: { SEC2_PERM_LIVE_AUTHORIZED: "1", NODE_ENV: "production" },
    },
    dependencies
  );
  assert.equal(production.outcome, "ABORT");
  assert.equal(touched, false);
});

test("runner contains all supervised stages and strict final invariants", () => {
  for (const stage of [
    "NODE_INITIALIZATION",
    "APP_CONNECTION",
    "APP_IDENTITY",
    "MIGRATOR_CONNECTION",
    "MIGRATOR_BOOTSTRAP",
    "BASELINE_CONNECTION",
    "BASELINE_CAPTURE",
    "FIXTURE_CONNECTION",
    "FIXTURE_CREATION",
    "APPLICATION_POOL_START",
    "SESSION_ESTABLISHMENT",
    "SCENARIO_EXECUTION",
    "POOL_DRAIN",
    "CLEANUP",
    "FRESH_VERIFICATION",
  ])
    assert.ok(Object.hasOwn(LIFECYCLE_PHASES, stage), stage);
  assert.match(source, /await emitStage\(nextStage\)/u);
  assert.match(source, /await settleClient\(client, phase\)/u);
  assert.match(source, /assert\.deepEqual\(freshBaseline, baseline\)/u);
  assert.match(source, /restoreGuards\?\.\(\)/u);
  assert.match(source, /result\.deadline\.expired = deadline\?\.expired\(\)/u);
  assert.match(source, /cleanup\.baselineRestored === true/u);
  assert.match(source, /result\.outcome = "FINDING"/u);
});

test("sanitized results contain no supplied secret", () => {
  const result = createSanitizedAbortResult();
  assert.equal(result.outcome, "ABORT");
  assert.doesNotMatch(JSON.stringify(result), /password|secret-value/iu);
});
