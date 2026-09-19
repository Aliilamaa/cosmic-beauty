import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import {
  createStageEmitter,
  launchSec2Perm,
  readStandardInput,
} from "./sec2PermLauncher.js";

const environment = {
  SEC2_PERM_LIVE_AUTHORIZED: "1",
  SEC2_PERM_DEADLINE_EPOCH_MILLISECONDS: "2000000000000",
  NODE_ENV: "test",
};

const stream = (text) => Readable.from([Buffer.from(text)]);

test("stdin parser accepts LF/CRLF, ignores trailing bytes, and rejects EOF", async () => {
  assert.equal(
    await readStandardInput(stream('{"ok":1}\nignored')),
    '{"ok":1}'
  );
  assert.equal(await readStandardInput(stream('{"ok":1}\r\n')), '{"ok":1}');
  await assert.rejects(readStandardInput(stream('{"ok":1}')), /invalid/u);
  await assert.rejects(readStandardInput(stream("\r")), /invalid/u);
});

test("trusted launcher fields override malicious stdin fields", async () => {
  let received;
  const result = await launchSec2Perm({
    mode: "live",
    authorization: "SEC2-PERM-AUTHORIZED",
    environment,
    readInput: async () =>
      JSON.stringify({
        configText: "safe-config",
        migratorPassword: "safe-password",
        authorization: "attacker",
        environment: { NODE_ENV: "production" },
        mode: "attacker",
        deadlineEpochMilliseconds: 1,
        emitStage: "attacker",
      }),
    runLive: async (input) => {
      received = input;
      return { outcome: "PASS" };
    },
  });
  assert.equal(result.outcome, "PASS");
  assert.equal(received.authorization, "SEC2-PERM-AUTHORIZED");
  assert.equal(received.environment, environment);
  assert.equal(received.mode, "SEC2-PERM");
  assert.equal(received.deadlineEpochMilliseconds, 2_000_000_000_000);
  assert.equal(received.configText, "safe-config");
  assert.equal(received.migratorPassword, "safe-password");
  assert.equal(Object.hasOwn(received, "emitStage"), false);
});

test("malformed input and thrown secrets fail closed with sanitized output", async () => {
  const malformed = await launchSec2Perm({
    mode: "live",
    authorization: "SEC2-PERM-AUTHORIZED",
    environment,
    readInput: async () => "{",
  });
  assert.equal(malformed.outcome, "ABORT");

  const secret = "never-print-this-secret";
  const failed = await launchSec2Perm({
    mode: "live",
    authorization: "SEC2-PERM-AUTHORIZED",
    environment,
    readInput: async () =>
      JSON.stringify({ configText: "x", migratorPassword: secret }),
    runLive: async () => {
      throw new Error(secret);
    },
  });
  assert.doesNotMatch(JSON.stringify(failed), new RegExp(secret, "u"));
});

test("authorization and environment rejection do not read stdin", async () => {
  let reads = 0;
  const readInput = async () => {
    reads += 1;
    return "{}";
  };
  assert.equal(
    (
      await launchSec2Perm({
        mode: "live",
        authorization: "wrong",
        environment,
        readInput,
      })
    ).outcome,
    "ABORT"
  );
  assert.equal(
    (
      await launchSec2Perm({
        mode: "live",
        authorization: "SEC2-PERM-AUTHORIZED",
        environment: { ...environment, NODE_ENV: "production" },
        readInput,
      })
    ).outcome,
    "ABORT"
  );
  assert.equal(reads, 0);
});

test("stage emitter includes SESSION_ESTABLISHMENT and ignores unknown stages", async () => {
  let output = "";
  const emit = createStageEmitter((text, callback) => {
    output += text;
    callback();
  });
  await emit("SESSION_ESTABLISHMENT");
  await emit("RECOVERY");
  assert.equal(output, "SEC2_STAGE:SESSION_ESTABLISHMENT\n");
});

test("live launcher emits NODE_INITIALIZATION before reading stdin", async () => {
  const events = [];
  const result = await launchSec2Perm({
    mode: "live",
    authorization: "SEC2-PERM-AUTHORIZED",
    environment,
    emitStage: async (stage) => events.push(stage),
    readInput: async () => {
      events.push("stdin");
      return "{";
    },
  });
  assert.equal(result.outcome, "ABORT");
  assert.deepEqual(events, ["NODE_INITIALIZATION", "stdin"]);
});
