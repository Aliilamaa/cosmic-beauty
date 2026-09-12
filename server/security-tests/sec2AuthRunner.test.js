import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { PassThrough } from "node:stream";
import test from "node:test";

import { loadConfig } from "../config/env.js";
import { AUTH_SCENARIOS, PLAN_TOTALS } from "./sec2AuthPlan.js";
import {
  assertConnectedIdentity,
  createVerifiedPool,
} from "./sec2AuthPreflight.js";
import { SEC2_LIMITS } from "./sec2Manifest.js";
import { APP_ROLE, MIGRATOR_ROLE } from "./schemaBootstrap.js";
import { launchSec2Auth, readStandardInput } from "./sec2AuthLauncher.js";
import {
  buildExecutionSchedule,
  createPhaseDeadline,
  createFixtureHashOwner,
  createInFlightTracker,
  createParentDeadline,
  createSyntheticEnvironment,
  LIFECYCLE_PHASES,
  OPERATIONAL_BUDGET,
  runScenarioSchedule,
  runSec2AuthLive,
  runSec2AuthOffline,
  SEC2_AUTHORIZATION,
  withTimeout,
} from "./sec2AuthRunner.js";

function dedicatedConfigText(overrides = {}) {
  const values = {
    SECURITY_TEST_MARKER: "cosmic_beauty_sec1",
    SECURITY_TEST_DB_HOST: "127.0.0.1",
    SECURITY_TEST_DB_PORT: "55432",
    SECURITY_TEST_DB_NAME: "cosmic_beauty_test",
    SECURITY_TEST_DB_USER: "cosmic_beauty_test_app",
    SECURITY_TEST_DB_PASSWORD: "offline-application-password",
    SECURITY_TEST_CLUSTER_DATA_DIR:
      "C:\\Dev\\cosmic-beauty-security-postgres\\data",
    SECURITY_TEST_ROOT: "C:\\Dev\\cosmic-beauty\\.security-test",
    EMAIL_PROVIDER: "disabled",
    ALLOW_EXTERNAL_NETWORK: "false",
    ...overrides,
  };
  return `${Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n")}\n`;
}

const liveEnvironment = Object.freeze({
  SEC2_LIVE_AUTHORIZED: "1",
  NODE_ENV: "test",
});
const liveInput = (
  deadlineEpochMilliseconds = Date.now() + SEC2_LIMITS.sec2TotalDurationMs
) => ({
  authorization: SEC2_AUTHORIZATION,
  configText: dedicatedConfigText(),
  migratorPassword: "offline-migrator-password",
  environment: liveEnvironment,
  deadlineEpochMilliseconds,
  clock: () => new Date(),
});

function passingScenarios() {
  return AUTH_SCENARIOS.filter(
    (row) => row.classification === "executable"
  ).map((row) => ({
    id: row.id,
    classification: row.classification,
    outcome: "PASS",
    counts: {
      httpRequests: row.httpRequests,
      authAttempts: row.authAttempts,
      serviceOperations: row.serviceOperations,
    },
    durationMs: 1,
    evidence: {},
  }));
}

test("scheduler is deterministic, comparison follows both cohorts, and audit is last", () => {
  const ids = buildExecutionSchedule().map(({ id }) => id);
  assert.ok(
    ids.indexOf("timing-cohort-comparison") >
      ids.indexOf("timing-cohort-unknown-username")
  );
  assert.ok(
    ids.indexOf("timing-cohort-comparison") >
      ids.indexOf("timing-cohort-known-username-bad-password")
  );
  assert.equal(ids.at(-1), "auth-persistence-secret-audit");
  assert.deepEqual(
    ids,
    buildExecutionSchedule().map(({ id }) => id)
  );
  assert.throws(
    () =>
      buildExecutionSchedule([
        { id: "a", dependsOn: ["b"] },
        { id: "b", dependsOn: ["a"] },
      ]),
    /cycle/
  );
});

test("offline mode installs and restores its no-outbound guard", async () => {
  const events = [];
  assert.equal(
    await runSec2AuthOffline({
      installGuards: () => {
        events.push("install");
        return () => events.push("restore");
      },
      operation: async () => "offline",
    }),
    "offline"
  );
  assert.deepEqual(events, ["install", "restore"]);
});

test("authorization/config gates and malformed launcher input fail before pg or private stdin", async () => {
  const cases = [
    { ...liveInput(), authorization: "wrong" },
    { ...liveInput(), environment: { NODE_ENV: "test" } },
    {
      ...liveInput(),
      environment: { SEC2_LIVE_AUTHORIZED: "1", NODE_ENV: "production" },
    },
    {
      ...liveInput(),
      configText: dedicatedConfigText({ SECURITY_TEST_DB_PORT: "5432" }),
    },
  ];
  for (const input of cases) {
    let imports = 0;
    const result = await runSec2AuthLive(input, {
      importPg: async () => {
        imports += 1;
        throw new Error("secret import detail");
      },
    });
    assert.equal(result.outcome, "ABORT");
    assert.equal(imports, 0);
  }
  let reads = 0;
  const rejected = await launchSec2Auth({
    mode: "live",
    authorization: "wrong",
    environment: liveEnvironment,
    readInput: async () => {
      reads += 1;
      return "{}";
    },
  });
  assert.equal(rejected.errors.primary.code, "AUTHORIZATION_REJECTED");
  assert.equal(reads, 0);
  const malformed = await launchSec2Auth({
    mode: "live",
    authorization: SEC2_AUTHORIZATION,
    environment: liveEnvironment,
    readInput: async () => "not-json-secret",
  });
  assert.equal(malformed.errors.primary.code, "LAUNCHER_INPUT_INVALID");
  assert.doesNotMatch(JSON.stringify(malformed), /not-json-secret|Unexpected/u);
});

test("launcher byte-frames one LF-delimited record and cleans up without waiting for EOF", async () => {
  const listenerCounts = (input) =>
    ["data", "end", "error"].map((event) => input.listenerCount(event));
  const readOpenStream = async (writes, expected) => {
    const input = new PassThrough();
    const initialListeners = listenerCounts(input);
    const reading = readStandardInput(input);
    for (const write of writes) input.write(write);
    assert.equal(await reading, expected);
    assert.equal(input.readableEnded, false);
    assert.equal(input.isPaused(), true);
    assert.deepEqual(listenerCounts(input), initialListeners);
    input.destroy();
  };

  await readOpenStream(['{"rec', 'ord":true}', "\n"], '{"record":true}');
  await readOpenStream(['{"record":true}\r\n'], '{"record":true}');
  await readOpenStream(['{"record":true}\r', "\n"], '{"record":true}');

  const launchRejected = async (writeInput) => {
    const input = new PassThrough();
    const initialListeners = listenerCounts(input);
    let liveCalls = 0;
    const resultPromise = launchSec2Auth({
      mode: "live",
      authorization: SEC2_AUTHORIZATION,
      environment: liveEnvironment,
      readInput: () => readStandardInput(input),
      runLive: async () => {
        liveCalls += 1;
      },
    });
    writeInput(input);
    const result = await resultPromise;
    assert.equal(result.errors.primary.code, "LAUNCHER_INPUT_INVALID");
    assert.equal(
      result.errors.primary.message,
      "Live launcher input was rejected"
    );
    assert.equal(liveCalls, 0);
    assert.equal(input.isPaused(), true);
    assert.deepEqual(listenerCounts(input), initialListeners);
    return result;
  };

  await launchRejected((input) => input.end('{"record":true}'));
  await launchRejected((input) => input.end('{"record":true}\r'));
  await launchRejected((input) => input.end());
  await launchRejected((input) => input.end("\n"));
  const bareCarriageReturn = await launchRejected((input) =>
    input.end('{"record":true}\rignored\n')
  );
  assert.doesNotMatch(JSON.stringify(bareCarriageReturn), /record|ignored/u);
  const malformed = await launchRejected((input) =>
    input.end("malformed-secret-json\n")
  );
  assert.doesNotMatch(
    JSON.stringify(malformed),
    /malformed-secret-json|Unexpected/u
  );
  const streamFailure = await launchRejected((input) =>
    input.destroy(new Error("raw-stream-secret"))
  );
  assert.doesNotMatch(JSON.stringify(streamFailure), /raw-stream-secret/u);

  const launchFirstRecord = async (writeInput) => {
    const input = new PassThrough();
    let liveCalls = 0;
    const resultPromise = launchSec2Auth({
      mode: "live",
      authorization: SEC2_AUTHORIZATION,
      environment: liveEnvironment,
      readInput: () => readStandardInput(input),
      runLive: async (launcherInput) => {
        liveCalls += 1;
        return launcherInput.record;
      },
    });
    writeInput(input);
    assert.equal(await resultPromise, "first");
    assert.equal(liveCalls, 1);
    input.destroy();
  };

  await launchFirstRecord((input) => {
    input.write('{"record":"first"}\n');
    input.write('{"record":"second"}\n');
  });
  await launchFirstRecord((input) =>
    input.end('{"record":"first"}\n{"record":"second"}\n')
  );

  const source = await readFile(
    new URL("./sec2AuthLauncher.js", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(source, /node:readline|createInterface/u);
  assert.match(source, /bytes\.indexOf\(0x0a\)/u);
  assert.match(source, /bytes\.subarray\(0, lineFeedIndex\)/u);
  assert.match(source, /if \(record\.at\(-1\) === 0x0d\)/u);
  assert.ok(
    source.indexOf('input.once("error", rejectInvalid)') <
      source.indexOf('input.on("data", onData)')
  );
  assert.match(source, /if \(isMain\)/u);
});

test("parent deadline is active, absolute, and rejects expired or overlong values", () => {
  let now = 1_000;
  let callback;
  const deadline = createParentDeadline(2_000, {
    now: () => now,
    setTimer: (fn, delay) => {
      callback = fn;
      assert.equal(delay, 1_000);
      return 1;
    },
    clearTimer: () => {},
  });
  deadline.assertCanStart();
  callback();
  assert.throws(() => deadline.assertCanStart(), {
    code: "PARENT_DEADLINE_EXPIRED",
  });
  now = 3_000;
  assert.equal(deadline.expired(), true);
  assert.throws(() => createParentDeadline(now, { now: () => now }), {
    code: "DEADLINE_INVALID",
  });
  assert.throws(
    () =>
      createParentDeadline(now + SEC2_LIMITS.sec2TotalDurationMs + 1, {
        now: () => now,
      }),
    { code: "DEADLINE_INVALID" }
  );
});

test("synthetic configuration uses real loadConfig with fresh in-memory keys", () => {
  let byte = 0;
  const dedicated = Object.fromEntries(
    dedicatedConfigText()
      .trim()
      .split("\n")
      .map((line) => line.split(/=(.*)/su).slice(0, 2))
  );
  const config = loadConfig(
    createSyntheticEnvironment(dedicated, {
      makeBytes: (length) => Buffer.alloc(length, (byte += 1)),
    })
  );
  assert.equal(config.database.user, APP_ROLE);
  assert.equal(config.email.provider, "console");
  assert.equal(
    config.auth.rateLimitHmacKey,
    Buffer.alloc(32, 1).toString("hex")
  );
});

test("rolsuper=true fails closed and every distinct physical pool client is checked first", async () => {
  await assert.rejects(
    assertConnectedIdentity(
      {
        query: async () => ({
          rows: [
            {
              database: "cosmic_beauty_test",
              current_user: APP_ROLE,
              session_user: APP_ROLE,
              address: "127.0.0.1",
              port: 55432,
              transaction_read_only: "off",
              rolsuper: true,
            },
          ],
        }),
      },
      { role: APP_ROLE, readOnly: false }
    ),
    /rolsuper/
  );
  const events = [];
  const clients = ["a", "b"].map((name) => ({
    name,
    query: async () => events.push(`query:${name}`),
    release: () => events.push(`release:${name}`),
  }));
  let index = 0;
  const pool = createVerifiedPool(
    { connect: async () => clients[index++] },
    async (client) => events.push(`identity:${client.name}`)
  );
  await pool.query("SELECT 1");
  await pool.query("SELECT 1");
  assert.deepEqual(events, [
    "identity:a",
    "query:a",
    "release:a",
    "identity:b",
    "query:b",
    "release:b",
  ]);
});

function liveFakes({
  scenarioFailure,
  cleanupFailure,
  outstanding,
  nowRef,
  hooks = {},
} = {}) {
  const events = [];
  const connections = [];
  let bootstrapCount = 0;
  let baselineCount = 0;
  class Client {
    constructor(options) {
      this.options = options;
      connections.push(options);
    }
    async connect() {
      events.push(`connect:${this.options.user}`);
    }
    async query(query) {
      const text = typeof query === "string" ? query : query.text;
      events.push(`sql:${this.options.user}:${text}`);
      if (hooks.clientQuery) return hooks.clientQuery(text);
      return { rows: [] };
    }
    async end() {
      events.push(`end:${this.options.user}`);
      await hooks.clientEnd?.(this);
    }
  }
  class Pool {
    constructor(options) {
      this.options = options;
      connections.push(options);
      events.push("5:pool");
    }
    async connect() {
      const raw = {
        options: this.options,
        query: async (query) => {
          const text = typeof query === "string" ? query : query.text;
          events.push(`sql:${this.options.user}:${text}`);
          return { rows: [] };
        },
        release: () => {},
      };
      return hooks.poolConnect ? hooks.poolConnect(raw) : raw;
    }
    async end() {
      events.push("6:drain");
      await hooks.poolEnd?.();
    }
  }
  const baseline = { certified: true };
  const tracker = createInFlightTracker();
  return {
    connections,
    events,
    tracker,
    dependencies: {
      now: nowRef ? () => nowRef.value : Date.now,
      importPg: async () => ({ Client, Pool }),
      installGuards: () => () => events.push("guards:restore"),
      makeBytes: (length) => Buffer.alloc(length, 7),
      createHashOwner: () => ({
        hash: async () => "$2b$12$offlinefixturehash",
        terminate: async () => {},
      }),
      assertConnectedIdentity: async (client, expected) => {
        events.push(`identity:${expected.role}:${expected.readOnly}`);
        assert.equal(client.options.user, expected.role);
        if (expected.role === APP_ROLE && expected.readOnly)
          events.push("1:app-probe");
        await hooks.identity?.(expected);
      },
      verifyDatabaseIdentity: async () => hooks.appProbe?.(),
      verifyBootstrap: async () => {
        bootstrapCount += 1;
        events.push(bootstrapCount === 1 ? "2:bootstrap" : "8:fresh");
        await hooks.bootstrap?.(bootstrapCount);
      },
      captureBaseline: async () => {
        baselineCount += 1;
        events.push(baselineCount === 1 ? "3:baseline" : "fresh:baseline");
        await hooks.baseline?.(baselineCount);
        return baseline;
      },
      createAllFixtures: async () => {
        events.push("4:fixtures");
        await hooks.fixtures?.();
        return { get: () => ({}) };
      },
      createApp: () => () => {},
      tracker,
      runScenarioSchedule: async ({ context }) => {
        events.push("scenarios");
        await hooks.scenarios?.(context);
        if (outstanding) {
          tracker.track(
            new Promise((resolve) =>
              setImmediate(() => {
                events.push("tracked:settled");
                resolve();
              })
            )
          );
        }
        if (scenarioFailure) throw scenarioFailure;
        return {
          scenarios: passingScenarios(),
          timing: {
            classification: "MANUAL_REVIEW_REQUIRED",
            sampleCountA: 10,
            sampleCountB: 10,
          },
          totals: PLAN_TOTALS,
        };
      },
      runCleanup: async ({ migratorClient }) => {
        events.push("7:cleanup");
        await hooks.cleanup?.(migratorClient);
        if (cleanupFailure) throw cleanupFailure;
      },
    },
  };
}

test("live topology uses eight ordered stages, distinct bootstrap/baseline clients, and DB-specific bounds", async () => {
  const fake = liveFakes();
  const result = await runSec2AuthLive(liveInput(), fake.dependencies);
  assert.deepEqual(
    fake.connections.map(({ user }) => user),
    [
      APP_ROLE,
      MIGRATOR_ROLE,
      MIGRATOR_ROLE,
      APP_ROLE,
      APP_ROLE,
      MIGRATOR_ROLE,
      MIGRATOR_ROLE,
    ]
  );
  assert.deepEqual(
    fake.events.filter((event) => /^\d:/u.test(event)),
    [
      "1:app-probe",
      "2:bootstrap",
      "3:baseline",
      "4:fixtures",
      "5:pool",
      "6:drain",
      "7:cleanup",
      "8:fresh",
    ]
  );
  for (const options of fake.connections) {
    assert.equal(options.connectionTimeoutMillis, 10_000);
    assert.equal(options.statement_timeout, 30_000);
  }
  assert.notEqual(
    SEC2_LIMITS.databaseConnectTimeoutMs,
    SEC2_LIMITS.requestTimeoutMs
  );
  assert.notEqual(
    SEC2_LIMITS.databaseStatementTimeoutMs,
    SEC2_LIMITS.requestTimeoutMs
  );
  assert.equal(result.lifecycle.poolDrained, true);
  assert.equal(result.lifecycle.cleanup.state, "COMMITTED");
  assert.equal(result.lifecycle.freshVerification, "PASS");
  assert.equal(result.timing.classification, "MANUAL_REVIEW_REQUIRED");
  assert.equal(result.outcome, "INCONCLUSIVE");
});

test("scenario failure settles tracked work, drains, cleans, and preserves sanitized primary/cleanup failures", async () => {
  const fake = liveFakes({
    scenarioFailure: Object.assign(
      new Error("token=https://secret.invalid/#raw"),
      { rawToken: "raw-secret" }
    ),
    cleanupFailure: new Error("ciphertext secret cleanup detail"),
    outstanding: true,
  });
  const result = await runSec2AuthLive(liveInput(), fake.dependencies);
  assert.ok(
    fake.events.indexOf("tracked:settled") < fake.events.indexOf("7:cleanup")
  );
  assert.ok(fake.events.indexOf("6:drain") < fake.events.indexOf("7:cleanup"));
  assert.equal(fake.tracker.count(), 0);
  assert.equal(result.errors.primary.code, "SCENARIO_FINDING");
  assert.equal(result.errors.cleanup.code, "CLEANUP_FAILED");
  assert.equal(result.lifecycle.cleanup.state, "ROLLED_BACK");
  assert.doesNotMatch(
    JSON.stringify(result),
    /secret\.invalid|raw-secret|ciphertext secret/u
  );
});

test("cleanup phase expiry permits one rollback, blocks later mutation, and cannot claim restoration", async () => {
  const nowRef = { value: 1_000 };
  const fake = liveFakes({
    nowRef,
    hooks: {
      cleanup: async (client) => {
        await client.query("BEGIN");
        nowRef.value += 105_001;
        try {
          await client.query("DELETE FROM ordinary_work");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
      },
    },
  });
  const result = await runSec2AuthLive(
    liveInput(1_000 + SEC2_LIMITS.sec2TotalDurationMs),
    fake.dependencies
  );
  assert.equal(result.deadline.expired, false);
  assert.equal(result.lifecycle.cleanup.state, "ROLLED_BACK");
  assert.equal(result.lifecycle.cleanup.baselineRestored, false);
  assert.equal(result.lifecycle.freshVerification, "PASS");
  assert.equal(result.errors.cleanup.code, "CLEANUP_DEADLINE_EXPIRED");
  assert.equal(result.outcome, "INCONCLUSIVE");
  const cleanupEvents = fake.events.slice(
    fake.events.indexOf("7:cleanup"),
    fake.events.indexOf("8:fresh")
  );
  assert.equal(
    cleanupEvents.filter((event) => event.endsWith(":ROLLBACK")).length,
    1
  );
});

test("unproven fixture connection settlement blocks cleanup and fresh database work", async () => {
  const nowRef = { value: 1_000 };
  const fake = liveFakes({
    nowRef,
    hooks: {
      fixtures: async () => {
        nowRef.value += LIFECYCLE_PHASES.FIXTURE_CREATION.budgetMs + 1;
      },
    },
  });
  const result = await runSec2AuthLive(
    liveInput(1_000 + SEC2_LIMITS.sec2TotalDurationMs),
    fake.dependencies
  );
  assert.equal(result.lifecycle.cleanup.attempted, true);
  assert.equal(result.lifecycle.cleanup.state, "FAILED");
  assert.equal(result.lifecycle.cleanup.baselineRestored, false);
  assert.equal(result.lifecycle.freshVerification, "FAIL");
  assert.equal(fake.events.includes("7:cleanup"), false);
  assert.equal(fake.events.includes("8:fresh"), false);
});

test("phase admission and complete lifecycle arithmetic reserve the parent ceiling", () => {
  assert.equal(
    Object.values(OPERATIONAL_BUDGET)
      .filter((value, index) => index < 10)
      .reduce((sum, value) => sum + value, 0),
    OPERATIONAL_BUDGET.totalMs
  );
  assert.deepEqual(
    Object.fromEntries(
      [
        "FIXTURE_CONNECTION",
        "FIXTURE_CREATION",
        "APPLICATION_POOL_START",
        "SCENARIO_EXECUTION",
        "POOL_DRAIN",
        "CLEANUP",
        "FRESH_VERIFICATION",
      ].map((stage) => [
        stage,
        LIFECYCLE_PHASES[stage].budgetMs + LIFECYCLE_PHASES[stage].reserveMs,
      ])
    ),
    {
      FIXTURE_CONNECTION: 1_020_000,
      FIXTURE_CREATION: 1_005_000,
      APPLICATION_POOL_START: 885_000,
      SCENARIO_EXECUTION: 840_000,
      POOL_DRAIN: 360_000,
      CLEANUP: 325_000,
      FRESH_VERIFICATION: 205_000,
    }
  );
  const now = 421_000;
  const parent = createParentDeadline(1_440_000, {
    now: () => now,
    setTimer: () => 1,
    clearTimer: () => {},
  });
  assert.throws(
    () =>
      createPhaseDeadline(parent, "FIXTURE_CONNECTION", {
        now: () => now,
        setTimer: () => 1,
        clearTimer: () => {},
      }),
    { code: "FIXTURE_CONNECTION_DEADLINE_EXPIRED" }
  );
  parent.close();
});

test("fixture hash worker has an empty environment and ignores late results after timeout", async () => {
  let options;
  let instance;
  class FakeWorker extends EventEmitter {
    constructor(_url, workerOptions) {
      super();
      options = workerOptions;
      instance = this;
      this.stdout = { resume: () => {} };
      this.stderr = { resume: () => {} };
    }
    postMessage() {}
    terminate() {
      return new Promise(() => {});
    }
    unref() {
      this.unrefed = true;
    }
  }
  const owner = createFixtureHashOwner({ WorkerClass: FakeWorker });
  assert.deepEqual(options, {
    env: {},
    argv: [],
    execArgv: [],
    stdout: true,
    stderr: true,
  });
  assert.equal(Object.hasOwn(options, "workerData"), false);
  const phase = {
    assertCanStart: () => {},
    remainingMs: () => 0,
    wait: async () => {
      throw Object.assign(new Error(), { code: "FIXTURE_CREATION_TIMEOUT" });
    },
  };
  await assert.rejects(owner.hash("synthetic-password", 12, phase), {
    code: "FIXTURE_CREATION_TIMEOUT",
  });
  instance.emit("message", { type: "HASH_RESULT", hash: "late-hash" });
  assert.equal(instance.unrefed, true);

  const source = await readFile(
    new URL("./sec2AuthFixtureHashWorker.js", import.meta.url),
    "utf8"
  );
  assert.match(source, /from "node:worker_threads"/u);
  assert.match(source, /from "bcryptjs"/u);
  assert.doesNotMatch(
    source,
    /(?:config|database|application|transport|provider|recovery)/iu
  );
  assert.doesNotMatch(source, /console\.|stdout|stderr|process\.env/u);
});

function memoryShared() {
  const values = new Map();
  return {
    set: (key, value) => values.set(key, value),
    get: (key) => values.get(key),
  };
}

function countExecutors(overrides = {}) {
  return Object.fromEntries(
    AUTH_SCENARIOS.filter((row) => row.classification === "executable").map(
      (row) => [
        row.id,
        async (context) => {
          if (row.timingCohort)
            context.shared.set(row.id, { samples: Array(10).fill(1) });
          return {
            httpRequests: row.httpRequests,
            authAttempts: row.authAttempts,
            serviceOperations: row.serviceOperations,
            peakConcurrency: row.peakConcurrency,
            evidence: {
              sampleCount: 10,
              noSecretAtRest: true,
              secretUrl: "https://secret.invalid/#token",
              nested: { token: "secret" },
              infinity: Number.POSITIVE_INFINITY,
            },
            rawToken: "executor-secret",
            ...overrides[row.id],
          };
        },
      ]
    )
  );
}

test("29 scenarios JSON-round-trip in contract order with only allowlisted evidence", async () => {
  let tick = 0;
  const execution = await runScenarioSchedule({
    context: { shared: memoryShared() },
    executors: countExecutors(),
    now: () => ++tick,
  });
  const roundTrip = JSON.parse(JSON.stringify(execution));
  assert.equal(roundTrip.scenarios.length, 29);
  assert.deepEqual(
    roundTrip.scenarios.map(({ id }) => id),
    AUTH_SCENARIOS.filter((row) => row.classification === "executable").map(
      ({ id }) => id
    )
  );
  assert.deepEqual(roundTrip.scenarios[0].evidence, {
    sampleCount: 10,
    noSecretAtRest: true,
  });
  assert.ok(
    roundTrip.scenarios.every(({ durationMs }) => Number.isFinite(durationMs))
  );
  assert.equal(roundTrip.timing.classification, "MANUAL_REVIEW_REQUIRED");
  assert.doesNotMatch(
    JSON.stringify(roundTrip),
    /secret\.invalid|executor-secret/u
  );
});

test("scenario timeout settles tracked work and prevents the next scenario", async () => {
  const rows = AUTH_SCENARIOS.filter(
    (row) => row.classification === "executable"
  )
    .slice(0, 2)
    .map((row) => ({ ...row, dependsOn: [] }));
  const events = [];
  const executors = Object.fromEntries(
    rows.map((row, index) => [
      row.id,
      async () => {
        events.push(`start:${index}`);
        if (index === 0)
          await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          httpRequests: row.httpRequests,
          authAttempts: row.authAttempts,
          serviceOperations: row.serviceOperations,
          peakConcurrency: row.peakConcurrency,
        };
      },
    ])
  );
  await assert.rejects(
    runScenarioSchedule({
      context: { shared: memoryShared() },
      rows,
      executors,
      timeout: (promise, _milliseconds, label) =>
        withTimeout(promise, 1, label),
    }),
    { code: "SCENARIO_FINDING" }
  );
  assert.deepEqual(events, ["start:0"]);
});

test("contract count errors and timeouts expose only fixed failures", async () => {
  await assert.rejects(
    runScenarioSchedule({
      context: { shared: memoryShared() },
      executors: countExecutors({
        "login-response-uniformity": { httpRequests: 4 },
      }),
    }),
    {
      code: "SCENARIO_FINDING",
      message: "An authentication scenario produced a finding",
    }
  );
  await assert.rejects(withTimeout(new Promise(() => {}), 1, "boundary"), {
    code: "SCENARIO_FINDING",
  });
});

test("successful cleanup closes retained clients and captured queries before client settlement", async () => {
  let retained;
  let captured;
  let checked = false;
  const fake = liveFakes({
    hooks: {
      cleanup: async (client) => {
        retained = client;
        captured = client.query;
      },
      clientEnd: async () => {
        if (!retained || checked) return;
        checked = true;
        const count = fake.events.filter((event) =>
          event.startsWith("sql:")
        ).length;
        await assert.rejects(retained.query("DELETE FROM late_work"), {
          code: "TRACKED_WORK_FAILED",
        });
        await assert.rejects(captured("DELETE FROM captured_late_work"), {
          code: "TRACKED_WORK_FAILED",
        });
        assert.equal(
          fake.events.filter((event) => event.startsWith("sql:")).length,
          count
        );
      },
    },
  });
  const result = await runSec2AuthLive(liveInput(), fake.dependencies);
  assert.equal(checked, true);
  assert.equal(result.lifecycle.cleanup.baselineRestored, true);
  await assert.rejects(captured("DELETE FROM permanently_late_work"), {
    code: "TRACKED_WORK_FAILED",
  });
});

test("cleanup owner closure aborts pending guarded waits without another deadline", async () => {
  let pending;
  const fake = liveFakes({
    hooks: {
      clientQuery: async (text) =>
        text === "SELECT pending_work" ? new Promise(() => {}) : { rows: [] },
      cleanup: async (client) => {
        pending = assert.rejects(client.query("SELECT pending_work"), {
          code: "TRACKED_WORK_FAILED",
        });
        await Promise.resolve();
      },
      clientEnd: async () => {
        if (pending) await pending;
      },
    },
  });
  const result = await runSec2AuthLive(liveInput(), fake.dependencies);
  await pending;
  assert.equal(result.lifecycle.freshVerification, "PASS");
});

for (const expires of [false, true]) {
  test(`cleanup ${expires ? "timeout" : "failure"} permanently closes retained SQL and permits only one settlement rollback`, async () => {
    const nowRef = { value: 1_000 };
    let retained;
    const fake = liveFakes({
      nowRef,
      hooks: {
        cleanup: async (client) => {
          retained = client;
          await client.query("BEGIN");
          if (expires) nowRef.value += 105_001;
          throw new Error("synthetic-failure");
        },
      },
    });
    const result = await runSec2AuthLive(
      liveInput(1_441_000),
      fake.dependencies
    );
    const count = fake.events.length;
    await assert.rejects(retained.query("DELETE FROM late_work"), {
      code: "TRACKED_WORK_FAILED",
    });
    assert.equal(fake.events.length, count);
    assert.equal(
      fake.events.filter((event) => event.endsWith(":ROLLBACK")).length,
      5
    ); // four read-only probes plus one cleanup rollback
    assert.equal(result.lifecycle.cleanup.baselineRestored, false);
  });
}

test("stalled cleanup settlement is bounded and cannot claim baseline restoration", async () => {
  let cleanupReturned = false;
  const fake = liveFakes({
    hooks: {
      cleanup: async () => {
        cleanupReturned = true;
      },
      clientEnd: async () => {
        if (cleanupReturned) await new Promise(() => {});
      },
    },
  });
  fake.dependencies.setTimer = (callback, ms) =>
    setTimeout(callback, ms === 120_000 ? 5 : ms);
  const result = await runSec2AuthLive(liveInput(), fake.dependencies);
  assert.equal(result.errors.cleanup.code, "CLEANUP_DEADLINE_EXPIRED");
  assert.equal(result.lifecycle.cleanup.baselineRestored, false);
  assert.equal(result.lifecycle.freshVerification, "FAIL");
  assert.equal(fake.events.includes("8:fresh"), false);
});

test("pool closure rejects new, queued, and retained checkout SQL before drain completion", async () => {
  let context;
  let retained;
  let resolveQueued;
  let queued;
  let checkouts = 0;
  let lateReleased = false;
  let rawQueries = 0;
  const fake = liveFakes({
    hooks: {
      poolConnect: async (raw) => {
        checkouts += 1;
        raw.query = async () => {
          rawQueries += 1;
          return { rows: [] };
        };
        if (checkouts < 3) return raw;
        raw.release = (destroy) => {
          assert.equal(destroy, true);
          lateReleased = true;
        };
        return new Promise((resolve) => {
          resolveQueued = () => resolve(raw);
        });
      },
      scenarios: async (value) => {
        context = value;
        retained = await context.sql.connect();
        queued = assert.rejects(context.sql.connect(), {
          code: "POOL_DRAIN_FAILED",
        });
      },
      poolEnd: async () => {
        const count = rawQueries;
        await assert.rejects(context.sql.connect(), {
          code: "POOL_DRAIN_FAILED",
        });
        assert.throws(() => retained.query("DELETE FROM closed_pool"), {
          code: "POOL_DRAIN_FAILED",
        });
        resolveQueued();
        await queued;
        assert.equal(lateReleased, true);
        assert.equal(rawQueries, count);
        retained.release();
      },
    },
  });
  const result = await runSec2AuthLive(liveInput(), fake.dependencies);
  assert.equal(checkouts, 3);
  assert.equal(result.lifecycle.poolDrained, true);
  assert.equal(result.lifecycle.cleanup.baselineRestored, true);
});

test("unproven stalled pool drain prevents cleanup SQL", async () => {
  const fake = liveFakes({
    hooks: { poolEnd: async () => new Promise(() => {}) },
  });
  fake.dependencies.setTimer = (callback, ms) =>
    setTimeout(callback, ms === 35_000 ? 5 : ms);
  const result = await runSec2AuthLive(liveInput(), fake.dependencies);
  assert.equal(result.errors.poolDrain.code, "POOL_DRAIN_DEADLINE_EXPIRED");
  assert.equal(fake.events.includes("7:cleanup"), false);
  assert.equal(fake.events.includes("8:fresh"), false);
  assert.equal(result.lifecycle.cleanup.baselineRestored, false);
});

test("PowerShell source implements phase supervision, discard drains, telemetry, and owned stdin", async () => {
  const source = await readFile(
    new URL("./sec2AuthRun.ps1", import.meta.url),
    "utf8"
  );
  const credential = source.indexOf(
    "$MigratorPassword = Read-PrivateMigratorPassword"
  );
  const operationalDeadline = source.indexOf(
    "$OperationalDeadline = [DateTimeOffset]::UtcNow.AddMilliseconds($OverallLimitMilliseconds)"
  );
  const containmentDeadline = source.indexOf(
    "$ContainmentDeadline = $OperationalDeadline.AddMilliseconds($ContainmentGraceMilliseconds)"
  );
  const livePreflight = source.indexOf("Assert-SupportedLaunch", credential);
  assert.ok(
    credential < operationalDeadline &&
      operationalDeadline < containmentDeadline &&
      containmentDeadline < livePreflight
  );
  assert.equal(
    (
      source.match(
        /\$ContainmentDeadline = \$OperationalDeadline\.AddMilliseconds\(\$ContainmentGraceMilliseconds\)/gmu
      ) ?? []
    ).length,
    1
  );

  assert.doesNotMatch(source, /& \$PgCtlPath\s+(?:start|stop)/u);
  assert.match(source, /\$LivePreflightMilliseconds = 30000/u);
  assert.match(source, /\$PostgresStartMilliseconds = 60000/u);
  assert.match(source, /\$PostgresVerificationMilliseconds = 20000/u);
  assert.match(source, /\$LauncherStdinMilliseconds = 10000/u);
  assert.match(source, /\$PostgresShutdownMilliseconds = 40000/u);
  assert.match(source, /\$FinalHandoffReserveMilliseconds = 45000/u);
  assert.match(source, /Start-OperationalPhase 'LIVE_PREFLIGHT'/u);
  assert.match(source, /Start-OperationalPhase 'POSTGRES_START'/u);
  assert.match(source, /Start-OperationalPhase 'POSTGRES_VERIFY'/u);
  assert.match(source, /Start-OperationalPhase 'LAUNCHER_STDIN'/u);
  assert.match(source, /Start-OperationalPhase 'POSTGRES_SHUTDOWN'/u);
  assert.match(
    source,
    /\$StartTimeoutSeconds = Get-PgCtlTimeoutSeconds \$StartDeadline/u
  );
  assert.match(
    source,
    /Complete-SupervisedProcess \$StartChild \$StartDeadline \$StartDeadline \$false/u
  );
  assert.doesNotMatch(source, /function Stop-SupervisedProcess/u);
  assert.doesNotMatch(source, /\.WaitForExit\(\s*\)/u);
  assert.match(source, /\.WaitForExit\(\$Remaining\)/u);
  assert.match(source, /\$Task\.Wait\(\$Remaining\)/u);
  assert.doesNotMatch(source, /Start-Sleep|Wait-Process|\.Wait\(\s*\)/u);
  assert.match(source, /CopyToAsync\(\[IO\.Stream\]::Null\)/u);
  assert.match(source, /ReadToEndAsync\(\)/u);
  assert.match(source, /\$StreamsDrained = \$Child\.outputMode -eq 'Discard'/u);
  assert.match(source, /outputHandlingSafe = \$true/u);
  assert.match(source, /\$StartInfo\.RedirectStandardInput = \$RedirectInput/u);
  assert.match(source, /\$TerminationReserveMilliseconds = 1000/u);
  assert.match(
    source,
    /\$TerminationDeadline = \$FinalDeadline\.AddMilliseconds\(-\$TerminationReserveMilliseconds\)/u
  );
  const supervisor = source.slice(
    source.indexOf("function Complete-SupervisedProcess"),
    source.indexOf("function Get-PgCtlTimeoutSeconds")
  );
  assert.match(supervisor, /\$Child\.process\.Kill\(\)/u);
  assert.match(supervisor, /Get-RemainingMilliseconds \$FinalDeadline/u);
  assert.match(source, /public sealed class Sec2StageSink : Stream/u);
  assert.match(source, /line\.Length >= 64/u);
  assert.match(source, /if \(index <= lastIndex\) return;/u);
  assert.match(source, /DateTime\.UtcNow\.Ticks/u);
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
    "SCENARIO_EXECUTION",
    "POOL_DRAIN",
    "CLEANUP",
    "FRESH_VERIFICATION",
  ]) {
    assert.match(source, new RegExp(`SEC2_STAGE:|${stage}`, "u"));
  }

  assert.doesNotMatch(
    source,
    /\.StandardInput\.(?:Write|WriteLine|Flush|Close|Dispose)\s*\(/u
  );
  assert.match(
    source,
    /\.StandardInput\.BaseStream\.WriteAsync\([\s\S]+\$CancellationSource\.Token/u
  );
  assert.match(source, /\$CancellationSource\.CancelAfter\(\$Remaining\)/u);
  assert.match(
    source,
    /writeTask = \$WriteTask[\s\S]+cancellationSource = \$CancellationSource[\s\S]+buffer = \$Buffer/u
  );
  assert.doesNotMatch(
    source,
    /ContinueWith|Register-ObjectEvent|TaskFactory|add_OutputDataReceived|add_ErrorDataReceived/u
  );
  const terminalProof = source.indexOf(
    "if ($null -eq $State -or -not $State.writeTask.IsCompleted)"
  );
  const bufferClear = source.indexOf(
    "[Array]::Clear($State.buffer, 0, $State.buffer.Length)"
  );
  assert.ok(terminalProof !== -1 && terminalProof < bufferClear);
  assert.match(
    source,
    /else \{\s*\$ContainmentUnproven = \$true\s*\}\s*\$StdinState = \$null/u
  );
  assert.match(
    source,
    /\$InputBytes = \$null\s*\$StandardInputReference\.Value = \$null/u
  );
  assert.match(
    source,
    /\$ConfigText = \$null\s*\$Config = \$null\s*\$MigratorPassword = \$null[\s\S]+\$Child = Invoke-NodeChild/u
  );

  assert.match(source, /-w -t \$StartTimeoutSeconds/u);
  assert.match(
    source,
    /\$StopTimeoutSeconds = Get-PgCtlTimeoutSeconds \$StopActionDeadline/u
  );
  assert.match(source, /-w -t \$StopTimeoutSeconds/u);
  assert.match(source, /if \(\$Usable -lt 1000\) \{ return 0 \}/u);

  assert.equal((source.match(/Get-NetTCPConnection/gmu) ?? []).length, 1);
  assert.match(source, /\$Probe = "`\$listeners = @\(Get-NetTCPConnection/u);
  assert.match(source, /-EncodedCommand \$EncodedProbe/u);
  assert.match(source, /Invoke-LivePreflight \$PreflightDeadline/u);
  assert.match(
    source,
    /function Read-BoundedPrivateConfig[\s\S]+Start-SupervisedProcess[\s\S]+Complete-SupervisedProcess \$Child \$PhaseDeadline \$PhaseDeadline/u
  );
  assert.match(
    source,
    /\$PreflightDeadline = Start-OperationalPhase[\s\S]+Add-Type -TypeDefinition \$StageSinkTypeDefinition/u
  );
  assert.match(source, /\$MaximumConfigBytes = 65536/u);
  assert.match(
    source,
    /function Test-PortAvailable[\s\S]+Assert-BeforeDeadline \$Deadline[\s\S]+GetActiveTcpListeners\(\)[\s\S]+Assert-BeforeDeadline \$Deadline/u
  );
  assert.match(
    source,
    /function Get-IsolatedCandidatePid[\s\S]+Test-Path[^\r\n]+[\s\S]+Assert-BeforeDeadline \$Deadline[\s\S]+Get-Content[^\r\n]+[\s\S]+Assert-BeforeDeadline \$Deadline[\s\S]+Get-Process[^\r\n]+[\s\S]+Assert-BeforeDeadline \$Deadline/u
  );
  assert.match(
    source,
    /'START_REQUESTED', 'CANDIDATE_IDENTIFIED', 'VERIFIED'/u
  );
  assert.match(source, /\$ContainmentGraceMilliseconds = 35000/u);
  assert.match(
    source,
    /deadlineEpochMilliseconds = \$OperationalDeadline\.ToUnixTimeMilliseconds\(\)/u
  );
  assert.match(
    source,
    /\$null -eq \$CandidatePid -or \$CurrentPid -eq \$CandidatePid/u
  );
  assert.match(
    source,
    /\$Stopped = \$StopStatus\.exited -and -not \$StopStatus\.timedOut -and[\s\S]+\$StopStatus\.outputHandlingSafe -and \$StopStatus\.exitCode -eq 0 -and[\s\S]+\$null -eq \$CandidateProcess -and -not \$PidFilePresent -and \$PortAvailable/u
  );
  assert.doesNotMatch(
    source,
    /(?:StandardError|errorTask|StartArguments|StopArguments).*\$Report/u
  );
  assert.doesNotMatch(source, /\$Report\.outcome\s*=\s*'PASS'/u);
  assert.match(
    source,
    /\$Report\.outcome = if \(\$Report\.outcome -eq 'ABORT'\) \{ 'ABORT' \} else \{ 'INCONCLUSIVE' \}/u
  );
  assert.match(
    source,
    /if \(\$ForceContainmentUnproven\) \{ \$StartupState = 'CONTAINMENT_UNPROVEN' \}/u
  );
  assert.equal((source.match(/\$Report \| ConvertTo-Json/gmu) ?? []).length, 1);
});
