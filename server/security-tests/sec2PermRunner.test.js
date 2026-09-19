import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  createInMemoryImageStorage,
  createRecordingRealtimePublisher,
  createSanitizedAbortResult,
  LIFECYCLE_PHASES,
  runSec2PermLive,
  runSec2PermOffline,
} from "./sec2PermRunner.js";

const source = await readFile(
  new URL("./sec2PermRunner.js", import.meta.url),
  "utf8"
);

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
