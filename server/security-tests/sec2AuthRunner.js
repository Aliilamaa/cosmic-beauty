import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { createApp } from "../app.js";
import { loadConfig } from "../config/env.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import {
  createLoginRateLimitService,
  createPasswordRecoveryRateLimitService,
} from "../services/loginRateLimitService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";
import {
  AUTH_SCENARIOS,
  EXECUTION_BUDGET,
  FIXTURE_OPERATIONS,
  PLAN_TOTALS,
} from "./sec2AuthPlan.js";
import {
  captureBaseline,
  createAllFixtures,
  runCleanup,
} from "./sec2AuthFixtures.js";
import {
  assertConnectedIdentity,
  assertIsolatedConnectionTarget,
  createVerifiedPool,
} from "./sec2AuthPreflight.js";
import { createInProcessTransport } from "./sec2AuthTransport.js";
import {
  createSharedState,
  postProcessComparison,
  SCENARIO_EXECUTORS,
} from "./sec2AuthScenarios.js";
import { SEC2_LIMITS } from "./sec2Manifest.js";
import {
  APP_ROLE,
  DATABASE,
  MIGRATOR_ROLE,
  verifyBootstrap,
} from "./schemaBootstrap.js";
import {
  assertExpectedConfig,
  installNoOutboundGuards,
  installOutboundGuards,
  parseDedicatedConfig,
  verifyDatabaseIdentity,
} from "./testEnvironment.js";

const LIVE_AUTHORIZATION = "SEC2-C2B-AUTHORIZED";
const RESULT_SCHEMA = "sec2-auth-result-v1";
const HASH_WORKER_URL = new URL(
  "./sec2AuthFixtureHashWorker.js",
  import.meta.url
);

export const LIFECYCLE_PHASES = Object.freeze({
  NODE_INITIALIZATION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  APP_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  APP_IDENTITY: Object.freeze({ budgetMs: 90_000, reserveMs: 0 }),
  MIGRATOR_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  MIGRATOR_BOOTSTRAP: Object.freeze({ budgetMs: 90_000, reserveMs: 0 }),
  BASELINE_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  BASELINE_CAPTURE: Object.freeze({ budgetMs: 120_000, reserveMs: 0 }),
  FIXTURE_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 1_005_000 }),
  FIXTURE_CREATION: Object.freeze({ budgetMs: 120_000, reserveMs: 885_000 }),
  APPLICATION_POOL_START: Object.freeze({
    budgetMs: 45_000,
    reserveMs: 840_000,
  }),
  SCENARIO_EXECUTION: Object.freeze({ budgetMs: 480_000, reserveMs: 360_000 }),
  POOL_DRAIN: Object.freeze({ budgetMs: 35_000, reserveMs: 325_000 }),
  CLEANUP: Object.freeze({ budgetMs: 120_000, reserveMs: 205_000 }),
  FRESH_VERIFICATION: Object.freeze({ budgetMs: 120_000, reserveMs: 85_000 }),
});

export const OPERATIONAL_BUDGET = Object.freeze({
  preMutationAdmissionMs: 420_000,
  fixtureConnectionMs: 15_000,
  fixtureCreationMs: 120_000,
  applicationPoolStartMs: 45_000,
  authenticationMs: 480_000,
  poolDrainMs: 35_000,
  cleanupMs: 120_000,
  freshVerificationMs: 120_000,
  postgresShutdownMs: 40_000,
  handoffReserveMs: 45_000,
  totalMs: 1_440_000,
});

export const NODE_STAGES = Object.freeze(Object.keys(LIFECYCLE_PHASES));
const STAGE_FAILURE_CODES = Object.freeze({
  NODE_INITIALIZATION: "CONFIGURATION_REJECTED",
  APP_CONNECTION: "DATABASE_CONNECTION_FAILED",
  APP_IDENTITY: "IDENTITY_REJECTED",
  MIGRATOR_CONNECTION: "DATABASE_CONNECTION_FAILED",
  MIGRATOR_BOOTSTRAP: "IDENTITY_REJECTED",
  BASELINE_CONNECTION: "DATABASE_CONNECTION_FAILED",
  BASELINE_CAPTURE: "BASELINE_CAPTURE_FAILED",
  FIXTURE_CONNECTION: "DATABASE_CONNECTION_FAILED",
  FIXTURE_CREATION: "FIXTURE_CREATION_FAILED",
  APPLICATION_POOL_START: "DATABASE_CONNECTION_FAILED",
  SCENARIO_EXECUTION: "SCENARIO_FINDING",
  POOL_DRAIN: "POOL_DRAIN_FAILED",
  CLEANUP: "CLEANUP_FAILED",
  FRESH_VERIFICATION: "FRESH_VERIFICATION_FAILED",
});
const EVIDENCE_KEYS = new Set([
  "uniformStatus",
  "sampleCount",
  "allBoundedRejections",
  "blockedDespiteCorrectPassword",
  "globalScopeBlocked",
  "pairCleared",
  "globalRetained",
  "enqueuedCount",
  "emailWideBlocked",
  "bothSessionsLive",
  "aRevoked",
  "bStillValid",
  "revoked",
  "liveValid",
  "ttlMs",
  "concurrentSucceeded",
  "recordFailureRan",
  "allSessionsRevoked",
  "newPasswordWorks",
  "tokenHashed",
  "ciphertextAtRest",
  "singleUseEnforced",
  "supersededRejected",
  "newestAccepted",
  "urlFromConfig",
  "setupConsumed",
  "bothRejected403",
  "lastSeenAdvanced",
  "rejectedBeforeCredentials",
  "noAcaoForUntrusted",
  "credentialsOnlyForTrusted",
  "httpOnly",
  "sameSiteLax",
  "secureDeploymentDependent",
  "allRejected",
  "allRejected401",
  "noStoreOnAllThree",
  "noSecretAtRest",
]);
const SAFE_ERRORS = Object.freeze({
  AUTHORIZATION_REJECTED: "Live authorization was rejected",
  ENVIRONMENT_REJECTED: "Live environment was rejected",
  CONFIGURATION_REJECTED: "Dedicated configuration was rejected",
  DEADLINE_INVALID: "The parent deadline is invalid",
  PARENT_DEADLINE_EXPIRED: "The parent deadline expired",
  AUTHENTICATION_DEADLINE_EXPIRED: "The authentication deadline expired",
  DATABASE_CONNECTION_FAILED: "A database connection failed",
  IDENTITY_REJECTED: "A database identity check failed",
  BASELINE_CAPTURE_FAILED: "Certified baseline capture failed",
  FIXTURE_CREATION_FAILED: "Fixture creation failed",
  SCENARIO_FINDING: "An authentication scenario produced a finding",
  RECOVERY_ACTION_URL_INVALID: "Recovery action URL validation failed",
  TRACKED_WORK_FAILED: "Tracked work did not settle cleanly",
  POOL_DRAIN_FAILED: "The application pool did not drain cleanly",
  POOL_DRAIN_DEADLINE_EXPIRED:
    "Application pool drain exceeded its operational phase budget",
  CLEANUP_FAILED: "Cleanup failed",
  CLEANUP_DEADLINE_EXPIRED: "Cleanup exceeded its operational phase budget",
  FRESH_VERIFICATION_FAILED: "Fresh post-cleanup verification failed",
  FRESH_VERIFICATION_DEADLINE_EXPIRED:
    "Fresh verification exceeded its operational phase budget",
  NODE_INITIALIZATION_DEADLINE_EXPIRED:
    "Node initialization exceeded its operational phase budget",
  APP_CONNECTION_DEADLINE_EXPIRED:
    "Application connection exceeded its operational phase budget",
  APP_IDENTITY_DEADLINE_EXPIRED:
    "Application identity verification exceeded its operational phase budget",
  MIGRATOR_CONNECTION_DEADLINE_EXPIRED:
    "Migrator connection exceeded its operational phase budget",
  MIGRATOR_BOOTSTRAP_DEADLINE_EXPIRED:
    "Migrator bootstrap exceeded its operational phase budget",
  BASELINE_CONNECTION_DEADLINE_EXPIRED:
    "Baseline connection exceeded its operational phase budget",
  BASELINE_CAPTURE_DEADLINE_EXPIRED:
    "Baseline capture exceeded its operational phase budget",
  FIXTURE_CONNECTION_DEADLINE_EXPIRED:
    "Fixture connection exceeded its operational phase budget",
  FIXTURE_CREATION_TIMEOUT:
    "Fixture creation exceeded its operational phase budget",
  APPLICATION_POOL_START_DEADLINE_EXPIRED:
    "Application pool startup exceeded its operational phase budget",
  SCENARIO_EXECUTION_DEADLINE_EXPIRED:
    "Authentication execution exceeded its operational phase budget",
  OUTBOUND_GUARD_FAILED: "Outbound guard restoration failed",
  LAUNCHER_INPUT_INVALID: "Live launcher input was rejected",
  NODE_CHILD_FAILED: "The authentication child process failed",
  NODE_CHILD_TERMINATED: "The authentication child exceeded containment grace",
  SHUTDOWN_FAILED: "Verified isolated-cluster shutdown failed",
  CONTAINMENT_UNPROVEN:
    "Exact isolated-process containment could not be proven",
});

const executableRows = (rows = AUTH_SCENARIOS) =>
  rows.filter((row) => row.classification === "executable");

function safeEvidence(result = {}) {
  return Object.fromEntries(
    Object.entries(result.evidence ?? {}).filter(
      ([key, value]) =>
        EVIDENCE_KEYS.has(key) &&
        (typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value)))
    )
  );
}

function scenarioReport(rows, completed = new Map(), failedId) {
  return executableRows(rows).map((row) => {
    const item = completed.get(row.id);
    return {
      id: row.id,
      classification: row.classification,
      outcome: item ? "PASS" : row.id === failedId ? "FINDING" : "NOT_RUN",
      counts: {
        httpRequests: row.httpRequests,
        authAttempts: row.authAttempts,
        serviceOperations: row.serviceOperations,
      },
      durationMs: item?.durationMs ?? 0,
      evidence: item?.evidence ?? {},
    };
  });
}

export function sanitizeFailure(error, fallbackCode) {
  const code = Object.hasOwn(SAFE_ERRORS, error?.code)
    ? error.code
    : fallbackCode;
  return Object.freeze({ code, message: SAFE_ERRORS[code] });
}

function codedError(code) {
  return Object.assign(new Error(SAFE_ERRORS[code]), { code });
}

export function createSanitizedAbortResult(code = "LAUNCHER_INPUT_INVALID") {
  return {
    schemaVersion: RESULT_SCHEMA,
    mode: "SEC2-C2B",
    outcome: "ABORT",
    target: {
      host: "127.0.0.1",
      port: 55432,
      database: "cosmic_beauty_test",
    },
    deadline: { expired: false, containmentGraceUsed: false },
    scenarios: scenarioReport(AUTH_SCENARIOS),
    timing: { classification: "MANUAL_REVIEW_REQUIRED" },
    lifecycle: {
      poolDrained: false,
      cleanup: {
        attempted: false,
        state: "NOT_STARTED",
        baselineRestored: null,
      },
      freshVerification: "NOT_RUN",
      shutdown: "PENDING",
      lastStage: "NODE_INITIALIZATION",
      stageResult: "FAILED",
      stageElapsedMs: 0,
    },
    errors: {
      primary: sanitizeFailure(null, code),
      poolDrain: null,
      cleanup: null,
      freshVerification: null,
      shutdown: null,
    },
  };
}

export function createParentDeadline(
  deadlineEpochMilliseconds,
  {
    now = Date.now,
    setTimer = globalThis.setTimeout,
    clearTimer = globalThis.clearTimeout,
  } = {}
) {
  if (
    !Number.isFinite(deadlineEpochMilliseconds) ||
    deadlineEpochMilliseconds <= now() ||
    deadlineEpochMilliseconds - now() > SEC2_LIMITS.sec2TotalDurationMs
  ) {
    throw codedError("DEADLINE_INVALID");
  }
  const controller = new AbortController();
  const timer = setTimer(
    () => controller.abort(codedError("PARENT_DEADLINE_EXPIRED")),
    Math.max(0, deadlineEpochMilliseconds - now())
  );
  return Object.freeze({
    signal: controller.signal,
    deadlineEpochMilliseconds,
    remainingMs: () => Math.max(0, deadlineEpochMilliseconds - now()),
    expired: () =>
      controller.signal.aborted || now() >= deadlineEpochMilliseconds,
    assertCanStart() {
      if (controller.signal.aborted || now() >= deadlineEpochMilliseconds) {
        controller.abort(codedError("PARENT_DEADLINE_EXPIRED"));
        throw codedError("PARENT_DEADLINE_EXPIRED");
      }
    },
    close: () => clearTimer(timer),
  });
}

const phaseTimeoutCode = (stage) =>
  stage === "FIXTURE_CREATION"
    ? "FIXTURE_CREATION_TIMEOUT"
    : `${stage}_DEADLINE_EXPIRED`;

export function createPhaseDeadline(
  parent,
  stage,
  {
    now = Date.now,
    setTimer = globalThis.setTimeout,
    clearTimer = globalThis.clearTimeout,
  } = {}
) {
  const definition = LIFECYCLE_PHASES[stage];
  assert.ok(definition, "A known lifecycle phase is required");
  const startedAt = now();
  const latestEnd = parent.deadlineEpochMilliseconds - definition.reserveMs;
  if (latestEnd - startedAt < definition.budgetMs) {
    const error = codedError(phaseTimeoutCode(stage));
    error.stageResult = "BUDGET_UNAVAILABLE";
    throw error;
  }
  const deadlineEpochMilliseconds = Math.min(
    startedAt + definition.budgetMs,
    latestEnd
  );
  const controller = new AbortController();
  const timeoutError = codedError(phaseTimeoutCode(stage));
  const timer = setTimer(
    () => controller.abort(timeoutError),
    Math.max(0, deadlineEpochMilliseconds - now())
  );
  const combinedSignal = AbortSignal.any([parent.signal, controller.signal]);
  const assertCanStart = () => {
    if (parent.expired()) throw codedError("PARENT_DEADLINE_EXPIRED");
    if (controller.signal.aborted || now() >= deadlineEpochMilliseconds) {
      controller.abort(timeoutError);
      throw timeoutError;
    }
  };
  const wait = (promise) => {
    assertCanStart();
    let listener;
    const aborted = new Promise((_, reject) => {
      listener = () => reject(combinedSignal.reason ?? timeoutError);
      combinedSignal.addEventListener("abort", listener, { once: true });
    });
    return Promise.race([Promise.resolve(promise), aborted]).finally(() => {
      combinedSignal.removeEventListener("abort", listener);
    });
  };
  return Object.freeze({
    stage,
    signal: combinedSignal,
    startedAt,
    deadlineEpochMilliseconds,
    budgetMs: definition.budgetMs,
    remainingMs: () => Math.max(0, deadlineEpochMilliseconds - now()),
    assertCanStart,
    wait,
    close: () => clearTimer(timer),
  });
}

export function createFixtureHashOwner({
  WorkerClass = Worker,
  workerUrl = HASH_WORKER_URL,
} = {}) {
  const worker = new WorkerClass(workerUrl, {
    env: {},
    argv: [],
    execArgv: [],
    stdout: true,
    stderr: true,
  });
  worker.stdout?.resume();
  worker.stderr?.resume();
  let pending;
  let aborted = false;

  const failPending = () => {
    const current = pending;
    pending = undefined;
    current?.reject(codedError("FIXTURE_CREATION_FAILED"));
  };
  worker.on("message", (message) => {
    if (!pending || aborted) return;
    const current = pending;
    pending = undefined;
    if (
      message?.type === "HASH_RESULT" &&
      typeof message.hash === "string" &&
      message.hash.length > 0
    ) {
      current.resolve(message.hash);
    } else {
      current.reject(codedError("FIXTURE_CREATION_FAILED"));
    }
  });
  worker.on("error", failPending);
  worker.on("exit", () => {
    if (!aborted) failPending();
  });

  const terminate = async (phase) => {
    if (aborted) return;
    aborted = true;
    const current = pending;
    pending = undefined;
    current?.reject(codedError("FIXTURE_CREATION_TIMEOUT"));
    let termination;
    try {
      termination = worker.terminate();
    } catch {
      termination = undefined;
    }
    if (termination && phase?.remainingMs() > 0) {
      await phase.wait(termination).catch(() => {});
    }
    worker.unref?.();
  };

  return Object.freeze({
    async hash(password, cost, phase) {
      phase.assertCanStart();
      if (aborted || pending) throw codedError("FIXTURE_CREATION_FAILED");
      const result = new Promise((resolve, reject) => {
        pending = { resolve, reject };
      });
      try {
        worker.postMessage({ type: "HASH", password, cost });
        const hash = await phase.wait(result);
        phase.assertCanStart();
        return hash;
      } catch (error) {
        aborted = true;
        pending = undefined;
        let termination;
        try {
          termination = worker.terminate();
        } catch {
          termination = undefined;
        }
        if (termination && phase.remainingMs() > 0) {
          await phase.wait(termination).catch(() => {});
        }
        worker.unref?.();
        throw error?.code ? error : codedError("FIXTURE_CREATION_FAILED");
      }
    },
    terminate,
  });
}

export function buildExecutionSchedule(rows = AUTH_SCENARIOS) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.size, rows.length, "SEC2 schedule requires unique row ids");
  for (const row of rows) {
    for (const dependency of row.dependsOn) {
      assert.ok(
        byId.has(dependency),
        `${row.id} has unknown dependency ${dependency}`
      );
    }
  }
  const pending = new Set(byId.keys());
  const ordered = [];
  while (pending.size) {
    const ready = rows.filter(
      (row) =>
        pending.has(row.id) && row.dependsOn.every((id) => !pending.has(id))
    );
    assert.ok(ready.length, "SEC2 schedule contains a dependency cycle");
    for (const row of ready) {
      pending.delete(row.id);
      ordered.push(row);
    }
  }
  const audit = ordered.find(
    (row) => row.id === "auth-persistence-secret-audit"
  );
  if (!audit) return Object.freeze(ordered);
  assert.ok(!ordered.some((row) => row.dependsOn.includes(audit.id)));
  return Object.freeze([...ordered.filter((row) => row !== audit), audit]);
}

export function withTimeout(promise, milliseconds, label, clock = globalThis) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = clock.setTimeout(
        () =>
          reject(
            codedError(
              label === "authentication mode"
                ? "AUTHENTICATION_DEADLINE_EXPIRED"
                : "SCENARIO_FINDING"
            )
          ),
        milliseconds
      );
    }),
  ]).finally(() => clock.clearTimeout(timer));
}

export function createInFlightTracker() {
  const pending = new Set();
  return Object.freeze({
    track(promise) {
      const tracked = Promise.resolve(promise).finally(() =>
        pending.delete(tracked)
      );
      pending.add(tracked);
      return tracked;
    },
    async settle() {
      await Promise.allSettled([...pending]);
    },
    count: () => pending.size,
  });
}

function assertContractResult(row, result) {
  assert.equal(result.httpRequests, row.httpRequests);
  assert.equal(result.authAttempts, row.authAttempts);
  assert.equal(result.serviceOperations, row.serviceOperations);
  assert.ok(
    result.authAttempts <= SEC2_LIMITS.maxAuthOrRecoveryAttemptsPerScenario
  );
  assert.ok(
    (result.peakConcurrency ?? 1) <= SEC2_LIMITS.maxConcurrentHttpRequests
  );
  assert.ok(row.timingWarmups <= SEC2_LIMITS.timingWarmupsPerCohort);
  assert.ok(row.timingSamples <= SEC2_LIMITS.timingSamplesPerCohort);
}

export async function runScenarioSchedule({
  context,
  rows = AUTH_SCENARIOS,
  executors = SCENARIO_EXECUTORS,
  tracker = createInFlightTracker(),
  timeout = withTimeout,
  signal,
  assertCanStart = () => {},
  now = Date.now,
} = {}) {
  const expected = executableRows(rows);
  assert.deepEqual(
    new Set(Object.keys(executors)),
    new Set(expected.map((row) => row.id))
  );
  const totals = { httpRequests: 0, authAttempts: 0, serviceOperations: 0 };
  const completed = new Map();
  let timing = { classification: "MANUAL_REVIEW_REQUIRED" };
  let timingStartedAt;
  let activeRow;
  try {
    for (const row of buildExecutionSchedule(rows)) {
      assertCanStart();
      if (signal?.aborted)
        throw signal.reason ?? codedError("AUTHENTICATION_DEADLINE_EXPIRED");
      if (row.classification === "helper") {
        if (row.disposition === "comparison") {
          const first = context.shared.get(row.dependsOn[0]);
          const second = context.shared.get(row.dependsOn[1]);
          const stats = await timeout(
            Promise.resolve(
              postProcessComparison(first.samples, second.samples)
            ),
            SEC2_LIMITS.timingComparisonDurationMs,
            row.id
          );
          timing = {
            classification: "MANUAL_REVIEW_REQUIRED",
            sampleCountA: first.samples.length,
            sampleCountB: second.samples.length,
            ...stats,
          };
        }
        continue;
      }
      activeRow = row;
      if (row.timingCohort) timingStartedAt ??= now();
      const startedAt = now();
      const execution = tracker.track(
        Promise.resolve().then(() => executors[row.id](context))
      );
      const raw = await timeout(
        execution,
        row.peakConcurrency > 1
          ? SEC2_LIMITS.concurrencyBatchTimeoutMs
          : SEC2_LIMITS.sec2AuthLiveDurationMs,
        row.id
      );
      assertCanStart();
      if (signal?.aborted)
        throw signal.reason ?? codedError("AUTHENTICATION_DEADLINE_EXPIRED");
      assertContractResult(row, raw);
      if (row.timingCohort)
        assert.ok(now() - timingStartedAt <= SEC2_LIMITS.timingTotalDurationMs);
      totals.httpRequests += raw.httpRequests;
      totals.authAttempts += raw.authAttempts;
      totals.serviceOperations += raw.serviceOperations;
      assert.ok(totals.httpRequests <= EXECUTION_BUDGET.httpRequests);
      assert.ok(
        totals.authAttempts <= SEC2_LIMITS.maxAuthOrRecoveryAttemptsTotal
      );
      assert.ok(totals.serviceOperations <= PLAN_TOTALS.serviceOperationsOwn);
      const durationMs = now() - startedAt;
      completed.set(row.id, {
        durationMs: Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0,
        evidence: safeEvidence(raw),
      });
      activeRow = null;
    }
    assert.deepEqual(totals, {
      httpRequests: PLAN_TOTALS.httpRequests,
      authAttempts: PLAN_TOTALS.authAttempts,
      serviceOperations: PLAN_TOTALS.serviceOperationsOwn,
    });
    return Object.freeze({
      scenarios: scenarioReport(rows, completed),
      timing,
      totals: Object.freeze(totals),
    });
  } catch (error) {
    const failure = codedError(
      error?.code === "RECOVERY_ACTION_URL_INVALID"
        ? error.code
        : signal?.aborted
          ? "AUTHENTICATION_DEADLINE_EXPIRED"
          : error?.code === "PARENT_DEADLINE_EXPIRED"
            ? error.code
            : "SCENARIO_FINDING"
    );
    failure.scenarios = scenarioReport(
      rows,
      completed,
      failure.code === "SCENARIO_FINDING" ? activeRow?.id : undefined
    );
    failure.timing = timing;
    throw failure;
  } finally {
    await tracker.settle();
    assert.equal(tracker.count(), 0);
  }
}

export async function runSec2AuthOffline({
  installGuards = installNoOutboundGuards,
  operation = async () => ({
    schedule: buildExecutionSchedule().map(({ id }) => id),
    totals: EXECUTION_BUDGET,
  }),
} = {}) {
  const restore = installGuards();
  try {
    return await withTimeout(
      Promise.resolve().then(operation),
      SEC2_LIMITS.sec2OfflineDurationMs,
      "offline mode"
    );
  } finally {
    restore();
  }
}

export function createSyntheticEnvironment(
  config,
  { makeBytes = randomBytes } = {}
) {
  const storageRoot = config.SECURITY_TEST_ROOT;
  return Object.freeze({
    NODE_ENV: "test",
    PORT: "5000",
    CLIENT_URL: "http://localhost:5173",
    DB_HOST: config.SECURITY_TEST_DB_HOST,
    DB_PORT: config.SECURITY_TEST_DB_PORT,
    DB_NAME: config.SECURITY_TEST_DB_NAME,
    DB_USER: config.SECURITY_TEST_DB_USER,
    DB_PASSWORD: config.SECURITY_TEST_DB_PASSWORD,
    ADMIN_COOKIE_SAME_SITE: "lax",
    AUTH_RATE_LIMIT_HMAC_KEY: makeBytes(32).toString("hex"),
    CATALOG_IMAGE_STORAGE_DIR: path.win32.join(storageRoot, "catalog"),
    CONTENT_IMAGE_STORAGE_DIR: path.win32.join(storageRoot, "content"),
    EMAIL_PROVIDER: "console",
    EMAIL_PAYLOAD_ENCRYPTION_KEY: makeBytes(32).toString("base64"),
  });
}

const noOpStorage = Object.freeze({
  initialize: async () => {},
  put: async () => {},
  read: async () => {
    throw codedError("SCENARIO_FINDING");
  },
  delete: async () => {},
  exists: async () => false,
});
const noOpRealtime = Object.freeze({
  publishAdmin: () => {},
  publishPublic: () => {},
  subscribe: () => () => {},
});

function connectionConfig(config, user, password) {
  return {
    host: config.SECURITY_TEST_DB_HOST,
    port: Number(config.SECURITY_TEST_DB_PORT),
    database: config.SECURITY_TEST_DB_NAME,
    user,
    password,
    connectionTimeoutMillis: SEC2_LIMITS.databaseConnectTimeoutMs,
    statement_timeout: SEC2_LIMITS.databaseStatementTimeoutMs,
  };
}

function guardedClient(client, phase, rollbackState) {
  return new Proxy(client, {
    get(target, property) {
      if (property === "query") {
        return async (text, params) => {
          const rollback =
            typeof text === "string" && /^\s*ROLLBACK\b/iu.test(text);
          phase.assertCanStart();
          if (rollback && rollbackState) {
            if (rollbackState.attempted)
              throw codedError(phaseTimeoutCode(phase.stage));
            rollbackState.attempted = true;
          }
          const queryTimeout = Math.min(
            SEC2_LIMITS.databaseStatementTimeoutMs,
            phase.remainingMs()
          );
          if (queryTimeout <= 0)
            throw codedError(phaseTimeoutCode(phase.stage));
          const query =
            typeof text === "string"
              ? { text, values: params, query_timeout: queryTimeout }
              : { ...text, query_timeout: queryTimeout };
          const result = await phase.wait(target.query(query));
          phase.assertCanStart();
          if (rollback && rollbackState) rollbackState.performed = true;
          return result;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function endClient(raw, phase) {
  let ending;
  try {
    ending = raw.end();
  } catch {
    return false;
  }
  if (!ending || phase.remainingMs() <= 0) return false;
  try {
    await phase.wait(ending);
    return true;
  } catch {
    return false;
  }
}

async function connectClient(Client, options, phase) {
  phase.assertCanStart();
  const raw = new Client({
    ...options,
    connectionTimeoutMillis: Math.min(
      SEC2_LIMITS.databaseConnectTimeoutMs,
      phase.remainingMs()
    ),
  });
  await phase.wait(raw.connect());
  phase.assertCanStart();
  return raw;
}

async function useConnectedClient(
  raw,
  phase,
  callback,
  rollbackState,
  settlementState
) {
  const client = guardedClient(raw, phase, rollbackState);
  let value;
  let failure;
  try {
    value = await callback(client);
  } catch (error) {
    failure = error;
  }
  const settled = await endClient(raw, phase);
  if (settlementState) settlementState.settled = settled;
  if (failure) throw failure;
  if (!settled) throw codedError(phaseTimeoutCode(phase.stage));
  return value;
}

async function readOnlyConnected(raw, phase, callback) {
  return useConnectedClient(raw, phase, async (client) => {
    await client.query("BEGIN READ ONLY");
    try {
      return await callback(client);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  });
}

function deadlinePool(rawPool, parentDeadline) {
  const guarded = new WeakMap();
  let admissionOpen = true;
  let activePhase;
  return {
    async connect() {
      parentDeadline.assertCanStart();
      if (!admissionOpen) throw codedError("POOL_DRAIN_FAILED");
      const raw = await rawPool.connect();
      if (!admissionOpen) {
        raw.release?.(true);
        throw codedError("POOL_DRAIN_FAILED");
      }
      if (!guarded.has(raw)) {
        guarded.set(
          raw,
          new Proxy(raw, {
            get(target, property) {
              if (property === "query") {
                return (text, params) => {
                  if (!admissionOpen || !activePhase)
                    throw codedError("POOL_DRAIN_FAILED");
                  return guardedClient(target, activePhase).query(text, params);
                };
              }
              const value = Reflect.get(target, property, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          })
        );
      }
      return guarded.get(raw);
    },
    setPhase(phase) {
      activePhase = phase;
    },
    closeAdmission() {
      admissionOpen = false;
    },
    end: () => rawPool.end(),
  };
}

function markFailure(error, fallbackCode) {
  return sanitizeFailure(error, fallbackCode);
}

function createReservedPhase(phase, reserveMs, code, dependencies = {}) {
  const now = dependencies.now ?? Date.now;
  const setTimer = dependencies.setTimer ?? globalThis.setTimeout;
  const clearTimer = dependencies.clearTimer ?? globalThis.clearTimeout;
  const deadlineEpochMilliseconds = phase.deadlineEpochMilliseconds - reserveMs;
  const controller = new AbortController();
  let closed = false;
  const timeoutError = codedError(code);
  const timer = setTimer(
    () => controller.abort(timeoutError),
    Math.max(0, deadlineEpochMilliseconds - now())
  );
  const signal = AbortSignal.any([phase.signal, controller.signal]);
  const assertCanStart = () => {
    if (closed) throw codedError("TRACKED_WORK_FAILED");
    phase.assertCanStart();
    if (controller.signal.aborted || now() >= deadlineEpochMilliseconds) {
      controller.abort(timeoutError);
      throw timeoutError;
    }
  };
  const wait = (promise) => {
    assertCanStart();
    let listener;
    const aborted = new Promise((_, reject) => {
      listener = () => reject(signal.reason ?? timeoutError);
      signal.addEventListener("abort", listener, { once: true });
    });
    return Promise.race([Promise.resolve(promise), aborted]).finally(() =>
      signal.removeEventListener("abort", listener)
    );
  };
  return Object.freeze({
    stage: phase.stage,
    signal,
    deadlineEpochMilliseconds,
    remainingMs: () =>
      closed ? 0 : Math.max(0, deadlineEpochMilliseconds - now()),
    assertCanStart,
    wait,
    close() {
      if (closed) return;
      closed = true;
      clearTimer(timer);
      controller.abort(codedError("TRACKED_WORK_FAILED"));
    },
  });
}

function elapsedFor(result, stage, startedAt, now) {
  const maximum = LIFECYCLE_PHASES[stage]?.budgetMs ?? 0;
  result.lifecycle.stageElapsedMs = Math.min(
    maximum,
    Math.max(0, Math.trunc(now() - startedAt))
  );
}

export async function runSec2AuthLive(input, dependencies = {}) {
  const result = createSanitizedAbortResult();
  result.outcome = "INCONCLUSIVE";
  result.errors.primary = null;
  const now = dependencies.now ?? Date.now;
  let deadline;
  let restoreGuards = () => {};
  const tracker = dependencies.tracker ?? createInFlightTracker();
  let pool;
  let poolControl;
  let pgModule;
  let dedicated;
  let appConfig;
  let baseline;
  let mutationBegan = false;
  let hashOwner;
  let cleanupSettled = true;
  const fixtureSettlement = { settled: true };
  let checkIdentity =
    dependencies.assertConnectedIdentity ?? assertConnectedIdentity;
  let checkBootstrap = dependencies.verifyBootstrap ?? verifyBootstrap;
  let capture = dependencies.captureBaseline ?? captureBaseline;
  let stage = "AUTHORIZATION_REJECTED";
  const emitStage = dependencies.emitStage ?? (async () => {});
  const performStage = async (nextStage, operation) => {
    stage = nextStage;
    result.lifecycle.lastStage = nextStage;
    result.lifecycle.stageResult = "FAILED";
    result.lifecycle.stageElapsedMs = 0;
    await emitStage(nextStage);
    const startedAt = now();
    let phase;
    try {
      phase = createPhaseDeadline(deadline, nextStage, {
        now,
        setTimer: dependencies.setTimer,
        clearTimer: dependencies.clearTimer,
      });
      const value = await phase.wait(operation(phase));
      phase.assertCanStart();
      result.lifecycle.stageResult = "PASS";
      elapsedFor(result, nextStage, startedAt, now);
      return value;
    } catch (error) {
      result.lifecycle.stageResult =
        error?.stageResult ??
        (error?.code === phaseTimeoutCode(nextStage)
          ? "DEADLINE_EXPIRED"
          : "FAILED");
      elapsedFor(result, nextStage, startedAt, now);
      throw error;
    } finally {
      phase?.close();
    }
  };
  try {
    assert.equal(input.authorization, LIVE_AUTHORIZATION);
    stage = "ENVIRONMENT_REJECTED";
    assert.equal(input.environment?.SEC2_LIVE_AUTHORIZED, "1");
    assert.notEqual(input.environment?.NODE_ENV, "production");
    deadline = createParentDeadline(input.deadlineEpochMilliseconds, {
      now,
      setTimer: dependencies.setTimer,
      clearTimer: dependencies.clearTimer,
    });
    for (const key of Object.keys(input.environment ?? {})) {
      assert.ok(
        !/^(?:DB_|TEST_DB_|PG)/u.test(key) &&
          !["DATABASE_URL", "NODE_OPTIONS", "NODE_PATH"].includes(key)
      );
    }
    stage = "CONFIGURATION_REJECTED";
    assert.equal(typeof input.configText, "string");
    assert.equal(typeof input.migratorPassword, "string");
    assert.ok(input.migratorPassword.length > 0);
    dedicated = assertExpectedConfig(parseDedicatedConfig(input.configText));
    assertIsolatedConnectionTarget(
      {
        host: dedicated.SECURITY_TEST_DB_HOST,
        port: Number(dedicated.SECURITY_TEST_DB_PORT),
        database: dedicated.SECURITY_TEST_DB_NAME,
        user: dedicated.SECURITY_TEST_DB_USER,
      },
      input.environment
    );
    await performStage("NODE_INITIALIZATION", async (phase) => {
      phase.assertCanStart();
      appConfig = (dependencies.loadConfig ?? loadConfig)(
        createSyntheticEnvironment(dedicated, dependencies)
      );
      assert.equal(appConfig.nodeEnvironment, "test");
      assert.equal(appConfig.database.user, APP_ROLE);
      assert.equal(appConfig.database.database, DATABASE);
      hashOwner = (
        dependencies.createHashOwner ?? (() => createFixtureHashOwner())
      )();
      phase.assertCanStart();
      restoreGuards = (dependencies.installGuards ?? installOutboundGuards)();
    });
    const checkAppIdentity =
      dependencies.verifyDatabaseIdentity ?? verifyDatabaseIdentity;
    const createFixtures = dependencies.createAllFixtures ?? createAllFixtures;
    const executeScenarios =
      dependencies.runScenarioSchedule ?? runScenarioSchedule;
    pgModule = await (dependencies.importPg ?? (() => import("pg")))();
    const { Client, Pool } = pgModule;
    const appOptions = connectionConfig(
      dedicated,
      APP_ROLE,
      dedicated.SECURITY_TEST_DB_PASSWORD
    );
    const migratorOptions = connectionConfig(
      dedicated,
      MIGRATOR_ROLE,
      input.migratorPassword
    );

    const appClient = await performStage("APP_CONNECTION", (phase) =>
      connectClient(Client, appOptions, phase)
    );
    await performStage("APP_IDENTITY", (phase) =>
      readOnlyConnected(appClient, phase, async (client) => {
        await checkIdentity(client, { role: APP_ROLE, readOnly: true });
        await checkAppIdentity(client);
      })
    );

    const bootstrapClient = await performStage("MIGRATOR_CONNECTION", (phase) =>
      connectClient(Client, migratorOptions, phase)
    );
    await performStage("MIGRATOR_BOOTSTRAP", (phase) =>
      readOnlyConnected(bootstrapClient, phase, async (client) => {
        await checkIdentity(client, { role: MIGRATOR_ROLE, readOnly: true });
        await checkBootstrap(client);
      })
    );

    const baselineClient = await performStage("BASELINE_CONNECTION", (phase) =>
      connectClient(Client, migratorOptions, phase)
    );
    baseline = await performStage("BASELINE_CAPTURE", (phase) =>
      readOnlyConnected(baselineClient, phase, async (client) => {
        await checkIdentity(client, { role: MIGRATOR_ROLE, readOnly: true });
        return capture(client);
      })
    );

    const fixtureClient = await performStage("FIXTURE_CONNECTION", (phase) =>
      connectClient(Client, appOptions, phase)
    );
    const fixtures = await performStage("FIXTURE_CREATION", async (phase) => {
      try {
        fixtureSettlement.settled = false;
        return await useConnectedClient(
          fixtureClient,
          phase,
          async (client) => {
            await checkIdentity(client, { role: APP_ROLE, readOnly: false });
            mutationBegan = true;
            return createFixtures(client, {
              authConfig: appConfig.auth,
              now: input.clock,
              hashPassword: (password, cost) =>
                hashOwner.hash(password, cost, phase),
              assertCanStart: phase.assertCanStart,
            });
          },
          undefined,
          fixtureSettlement
        );
      } finally {
        await hashOwner?.terminate(phase);
        hashOwner = undefined;
      }
    });

    let context;
    await performStage("APPLICATION_POOL_START", async (phase) => {
      const rawPool = new Pool(appOptions);
      poolControl = deadlinePool(rawPool, deadline);
      poolControl.setPhase(phase);
      pool = createVerifiedPool(poolControl, (client) =>
        checkIdentity(client, { role: APP_ROLE, readOnly: false })
      );
      const warmClient = await phase.wait(pool.connect());
      warmClient.release();
      phase.assertCanStart();
      const payloadCrypto = createEmailPayloadCrypto(
        appConfig.email.payloadEncryptionKey
      );
      const emailDeliveryService = createEmailDeliveryService({
        pool,
        emailProvider: Object.freeze({
          send: async () => {
            throw codedError("SCENARIO_FINDING");
          },
        }),
        payloadCrypto,
        now: input.clock,
      });
      const app = (dependencies.createApp ?? createApp)({
        clientUrl: appConfig.clientUrl,
        pool,
        authConfig: appConfig.auth,
        imageStorage: noOpStorage,
        contentImageStorage: noOpStorage,
        emailProvider: null,
        emailDeliveryService,
        realtimePublisher: noOpRealtime,
      });
      context = {
        authConfig: appConfig.auth,
        clientUrl: appConfig.clientUrl,
        crypto: payloadCrypto,
        fixtures,
        loginLimiter: createLoginRateLimitService({
          pool,
          hmacKey: appConfig.auth.rateLimitHmacKey,
        }),
        recoveryLimiter: createPasswordRecoveryRateLimitService({
          pool,
          hmacKey: appConfig.auth.rateLimitHmacKey,
        }),
        shared: createSharedState(),
        sql: pool,
        transport: createInProcessTransport(app),
      };
    });

    const execution = await performStage("SCENARIO_EXECUTION", (phase) => {
      poolControl.setPhase(phase);
      return withTimeout(
        executeScenarios({
          context,
          tracker,
          signal: phase.signal,
          assertCanStart: phase.assertCanStart,
          now,
        }),
        SEC2_LIMITS.sec2AuthLiveDurationMs,
        "authentication mode"
      );
    });
    result.scenarios = execution.scenarios;
    result.timing = execution.timing;
  } catch (error) {
    const fallback =
      STAGE_FAILURE_CODES[stage] ??
      (Object.hasOwn(SAFE_ERRORS, stage) ? stage : "TRACKED_WORK_FAILED");
    result.errors.primary = markFailure(error, fallback);
    if (error?.scenarios) result.scenarios = error.scenarios;
    if (error?.timing) result.timing = error.timing;
    if (
      stage === "AUTHORIZATION_REJECTED" ||
      stage === "ENVIRONMENT_REJECTED" ||
      stage === "CONFIGURATION_REJECTED"
    ) {
      result.outcome = "ABORT";
    }
  } finally {
    await hashOwner?.terminate().catch(() => {});
    if (pool && deadline) {
      try {
        await performStage("POOL_DRAIN", async (phase) => {
          poolControl.closeAdmission();
          await phase.wait(Promise.all([tracker.settle(), pool.end()]));
          assert.equal(tracker.count(), 0);
        });
        result.lifecycle.poolDrained = true;
      } catch (error) {
        result.errors.poolDrain = markFailure(error, "POOL_DRAIN_FAILED");
      }
    } else {
      result.lifecycle.poolDrained = true;
    }
    if (mutationBegan && baseline && deadline) {
      result.lifecycle.cleanup.attempted = true;
      let cleanupClient;
      const rollbackState = { attempted: false, performed: false };
      try {
        await performStage("CLEANUP", async (phase) => {
          cleanupSettled = false;
          if (!result.lifecycle.poolDrained)
            throw codedError("POOL_DRAIN_FAILED");
          if (!fixtureSettlement.settled) throw codedError("CLEANUP_FAILED");
          const work = createReservedPhase(
            phase,
            15_000,
            "CLEANUP_DEADLINE_EXPIRED",
            dependencies
          );
          let cleanupError;
          try {
            cleanupClient = await connectClient(
              pgModule.Client,
              connectionConfig(
                dedicated,
                MIGRATOR_ROLE,
                input.migratorPassword
              ),
              work
            );
            const client = guardedClient(cleanupClient, work, rollbackState);
            await checkIdentity(client, {
              role: MIGRATOR_ROLE,
              readOnly: false,
            });
            await (dependencies.runCleanup ?? runCleanup)({
              migratorClient: client,
              baseline,
            });
            result.lifecycle.cleanup.state = "COMMITTED";
          } catch (error) {
            cleanupError = error;
          } finally {
            work.close();
          }
          if (cleanupError && cleanupClient && !rollbackState.attempted) {
            await guardedClient(cleanupClient, phase, rollbackState)
              .query("ROLLBACK")
              .catch(() => {});
          }
          cleanupSettled = await endClient(cleanupClient, phase);
          if (!cleanupSettled) throw codedError("CLEANUP_DEADLINE_EXPIRED");
          if (cleanupError) throw cleanupError;
        });
      } catch (error) {
        cleanupSettled = cleanupSettled && rollbackState.performed;
        result.lifecycle.cleanup.state = rollbackState.performed
          ? "ROLLED_BACK"
          : "FAILED";
        result.lifecycle.cleanup.baselineRestored = false;
        result.errors.cleanup = markFailure(error, "CLEANUP_FAILED");
      }

      try {
        await performStage("FRESH_VERIFICATION", async (phase) => {
          if (!cleanupSettled) throw codedError("FRESH_VERIFICATION_FAILED");
          const work = createReservedPhase(
            phase,
            10_000,
            "FRESH_VERIFICATION_DEADLINE_EXPIRED",
            dependencies
          );
          let raw;
          try {
            raw = await connectClient(
              pgModule.Client,
              connectionConfig(
                dedicated,
                MIGRATOR_ROLE,
                input.migratorPassword
              ),
              work
            );
            await readOnlyConnected(raw, work, async (client) => {
              await checkIdentity(client, {
                role: MIGRATOR_ROLE,
                readOnly: true,
              });
              await (dependencies.verifyBootstrap ?? verifyBootstrap)(client);
              const post = await (
                dependencies.captureBaseline ?? captureBaseline
              )(client);
              assert.deepEqual(post, baseline);
            });
          } finally {
            work.close();
          }
        });
        result.lifecycle.freshVerification = "PASS";
        result.lifecycle.cleanup.baselineRestored =
          result.lifecycle.cleanup.state === "COMMITTED";
      } catch (error) {
        result.lifecycle.freshVerification = "FAIL";
        result.lifecycle.cleanup.baselineRestored = false;
        result.errors.freshVerification = markFailure(
          error,
          "FRESH_VERIFICATION_FAILED"
        );
      }
    }
    try {
      restoreGuards();
    } catch {
      result.errors.cleanup ??= markFailure(null, "OUTBOUND_GUARD_FAILED");
    }
    if (deadline) {
      result.deadline.expired = deadline.expired();
      deadline.close();
    }
  }
  const allScenariosPass = result.scenarios.every(
    (scenario) => scenario.outcome === "PASS"
  );
  const cleanupVerified =
    result.lifecycle.cleanup.state === "COMMITTED" &&
    result.lifecycle.cleanup.baselineRestored === true &&
    result.lifecycle.freshVerification === "PASS";
  if (
    !result.deadline.expired &&
    result.errors.primary?.code === "SCENARIO_FINDING" &&
    cleanupVerified
  ) {
    result.outcome = "FINDING";
  } else if (allScenariosPass && cleanupVerified) {
    result.outcome = "INCONCLUSIVE";
  } else if (result.outcome !== "ABORT") {
    result.outcome = "INCONCLUSIVE";
  }
  return result;
}

export const SEC2_AUTHORIZATION = LIVE_AUTHORIZATION;
export const SEC2_AUTH_CONTRACT = Object.freeze({
  scenarios: AUTH_SCENARIOS,
  fixtures: FIXTURE_OPERATIONS,
  totals: EXECUTION_BUDGET,
  limits: SEC2_LIMITS,
});
