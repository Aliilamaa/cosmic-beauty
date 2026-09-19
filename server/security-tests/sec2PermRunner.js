/* SEC2-PERM live composition root -- the Permissions-mode analog of
 * sec2AuthRunner.js#runSec2AuthLive. Follows the same overall lifecycle shape
 * (parse -> connect -> bootstrap -> baseline -> fixtures -> stand up the real
 * app -> establish sessions -> run scenarios -> drain -> cleanup -> re-verify
 * -> always-attempted shutdown proof upstream in sec2PermRun.ps1), but is
 * deliberately lighter where C2B's own weight doesn't apply here:
 *
 *  - No FIXTURE_CONNECTION/FIXTURE_CREATION worker-thread bcrypt offload
 *    (sec2AuthFixtureHashWorker.js): Permissions needs three admin_users
 *    rows, not twenty-nine, so hashing them inline is negligible.
 *  - One extra phase, SESSION_ESTABLISHMENT, that C2B has no equivalent for:
 *    Permissions scenarios test authorization on top of already-authenticated
 *    sessions, not login itself (C2B already proved login/CSRF/cookie
 *    mechanics), so this harness logs the two fixture accounts in once, here,
 *    and hands every scenario an already-authenticated jar.
 *
 * Genuinely reused, not reimplemented, from sec2AuthRunner.js: createParentDeadline
 * and createInFlightTracker (fully generic -- no closure over C2B's own
 * LIFECYCLE_PHASES or scenario rows) and buildExecutionSchedule/withTimeout
 * (generic, parameterized by the rows/executors passed in). createPhaseDeadline,
 * sanitizeFailure, createSanitizedAbortResult, and the raw pg connection
 * helpers are NOT reused: each one closes over sec2AuthRunner.js's own
 * module-level LIFECYCLE_PHASES/SAFE_ERRORS/AUTH_SCENARIOS, so importing them
 * would silently apply C2B's phase budgets and error vocabulary to Permissions
 * runs. This module defines its own equivalents instead, at roughly a third
 * the size, since Permissions needs none of C2B's worker-thread/rollback-state
 * machinery.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { createApp } from "../app.js";
import { loadConfig } from "../config/env.js";
import { createEmailDeliveryService } from "../services/emailDeliveryService.js";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";
import {
  createInFlightTracker,
  createParentDeadline,
  buildExecutionSchedule,
  withTimeout,
} from "./sec2AuthRunner.js";
import {
  SMOKE_EXECUTION_BUDGET as EXECUTION_BUDGET,
  PERM_SMOKE_SCENARIOS as PERM_SCENARIOS,
  SMOKE_PLAN_TOTALS as PLAN_TOTALS,
  SETUP_TOTALS,
} from "./sec2PermPlan.js";
import {
  captureBaseline,
  createIdentityFixtures,
  createNotificationFixtures,
  createOrderFixture,
  PERM_KNOWN_PASSWORD,
  PERM_STORE_DETAILS,
  runCleanup,
} from "./sec2PermFixtures.js";
import {
  assertConnectedIdentity,
  assertIsolatedConnectionTarget,
  createVerifiedPool,
} from "./sec2AuthPreflight.js";
import {
  createInProcessTransport,
  createCookieJar,
} from "./sec2AuthTransport.js";
import {
  createSharedState,
  SMOKE_EXECUTORS as SCENARIO_EXECUTORS,
  getPermFailureEvidence,
  uploadImage,
} from "./sec2PermScenarios.js";
import { assertCertifiedBaseline } from "./sec2Harness.js";
import { SEC2_LIMITS } from "./sec2Manifest.js";
import { APP_ROLE, MIGRATOR_ROLE, verifyBootstrap } from "./schemaBootstrap.js";
import {
  assertExpectedConfig,
  installNoOutboundGuards,
  installOutboundGuards,
  parseDedicatedConfig,
  verifyDatabaseIdentity,
} from "./testEnvironment.js";

const LIVE_AUTHORIZATION = "SEC2-PERM-AUTHORIZED";
const LIVE_ENVIRONMENT_GATE = "SEC2_PERM_LIVE_AUTHORIZED";
const RESULT_SCHEMA = "sec2-perm-result-v1";

export const SEC2_PERM_AUTHORIZATION = LIVE_AUTHORIZATION;
export const SEC2_PERM_LIVE_ENVIRONMENT_GATE = LIVE_ENVIRONMENT_GATE;

export const LIFECYCLE_PHASES = Object.freeze({
  NODE_INITIALIZATION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  APP_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  APP_IDENTITY: Object.freeze({ budgetMs: 30_000, reserveMs: 0 }),
  MIGRATOR_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  MIGRATOR_BOOTSTRAP: Object.freeze({ budgetMs: 30_000, reserveMs: 0 }),
  BASELINE_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 0 }),
  BASELINE_CAPTURE: Object.freeze({ budgetMs: 60_000, reserveMs: 0 }),
  FIXTURE_CONNECTION: Object.freeze({ budgetMs: 15_000, reserveMs: 300_000 }),
  FIXTURE_CREATION: Object.freeze({ budgetMs: 30_000, reserveMs: 270_000 }),
  APPLICATION_POOL_START: Object.freeze({
    budgetMs: 30_000,
    reserveMs: 240_000,
  }),
  SESSION_ESTABLISHMENT: Object.freeze({
    budgetMs: 30_000,
    reserveMs: 210_000,
  }),
  SCENARIO_EXECUTION: Object.freeze({ budgetMs: 180_000, reserveMs: 30_000 }),
  POOL_DRAIN: Object.freeze({ budgetMs: 20_000, reserveMs: 10_000 }),
  CLEANUP: Object.freeze({ budgetMs: 60_000, reserveMs: 0 }),
  FRESH_VERIFICATION: Object.freeze({ budgetMs: 60_000, reserveMs: 0 }),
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
  APPLICATION_POOL_START: "APPLICATION_START_FAILED",
  SESSION_ESTABLISHMENT: "SESSION_ESTABLISHMENT_FAILED",
  SCENARIO_EXECUTION: "SCENARIO_EXECUTION_FAILED",
  POOL_DRAIN: "POOL_DRAIN_FAILED",
  CLEANUP: "CLEANUP_FAILED",
  FRESH_VERIFICATION: "FRESH_VERIFICATION_FAILED",
});

const SAFE_ERRORS_BASE = {
  AUTHORIZATION_REJECTED: "SEC2 Perm live authorization was rejected.",
  ENVIRONMENT_REJECTED: "SEC2 Perm live environment gate was rejected.",
  LAUNCHER_INPUT_INVALID: "SEC2 Perm launcher input was invalid.",
  CONFIGURATION_REJECTED: "SEC2 Perm configuration was rejected.",
  DATABASE_CONNECTION_FAILED: "SEC2 Perm could not connect to the database.",
  APPLICATION_START_FAILED:
    "SEC2 Perm could not start the in-process application.",
  IDENTITY_REJECTED: "SEC2 Perm connection identity verification failed.",
  BASELINE_CAPTURE_FAILED: "SEC2 Perm baseline capture failed.",
  FIXTURE_CREATION_FAILED: "SEC2 Perm fixture creation failed.",
  SESSION_ESTABLISHMENT_FAILED: "SEC2 Perm session establishment failed.",
  SCENARIO_FINDING: "SEC2 Perm scenario execution found a finding.",
  SCENARIO_EXECUTION_FAILED:
    "SEC2 Perm scenario infrastructure or fixture state failed.",
  POOL_DRAIN_FAILED: "SEC2 Perm could not drain the application pool.",
  CLEANUP_FAILED: "SEC2 Perm cleanup failed.",
  CLEANUP_DEADLINE_EXPIRED: "SEC2 Perm cleanup exceeded its deadline.",
  FRESH_VERIFICATION_FAILED:
    "SEC2 Perm post-cleanup Fresh verification failed.",
  FRESH_VERIFICATION_DEADLINE_EXPIRED:
    "SEC2 Perm Fresh verification exceeded its deadline.",
  DEADLINE_INVALID: "SEC2 Perm parent deadline was invalid.",
  PARENT_DEADLINE_EXPIRED: "SEC2 Perm exceeded its overall deadline.",
  TRACKED_WORK_FAILED: "SEC2 Perm tracked work failed.",
  CLIENT_SETTLEMENT_FAILED: "SEC2 Perm could not settle a database client.",
  OUTBOUND_GUARD_FAILED: "SEC2 Perm outbound guard restoration failed.",
};
for (const stage of NODE_STAGES) {
  const code = `${stage}_DEADLINE_EXPIRED`;
  SAFE_ERRORS_BASE[code] ??= `SEC2 Perm phase ${stage} exceeded its deadline.`;
}
const SAFE_ERRORS = Object.freeze(SAFE_ERRORS_BASE);

function codedError(code) {
  return Object.assign(new Error(SAFE_ERRORS[code] ?? code), { code });
}

export function sanitizeFailure(error, fallbackCode) {
  const code = Object.hasOwn(SAFE_ERRORS, error?.code)
    ? error.code
    : fallbackCode;
  const evidence = getPermFailureEvidence(error);
  return Object.freeze({
    code,
    message: SAFE_ERRORS[code] ?? code,
    ...(evidence ? { evidence } : {}),
  });
}

function scenarioReport(rows, completed = new Map(), findingId = null) {
  return Object.freeze(
    rows
      .filter((row) => row.classification === "executable")
      .map((row) =>
        Object.freeze({
          id: row.id,
          coverageId: row.coverageId,
          status:
            row.id === findingId
              ? "FINDING"
              : completed.has(row.id)
                ? "PASS"
                : "NOT_RUN",
        })
      )
  );
}

export function createSanitizedAbortResult(code = "LAUNCHER_INPUT_INVALID") {
  return {
    schemaVersion: RESULT_SCHEMA,
    mode: "SEC2-PERM",
    outcome: "ABORT",
    target: { host: "127.0.0.1", port: 55432, database: "cosmic_beauty_test" },
    deadline: { expired: false, containmentGraceUsed: false },
    scenarios: scenarioReport(PERM_SCENARIOS),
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

/* Own createPhaseDeadline, parameterized by LIFECYCLE_PHASES above instead of
 * closing over sec2AuthRunner.js's C2B-specific module constant -- see the
 * file header for why this one function is not imported. */
function createPhaseDeadline(parent, stage) {
  const definition = LIFECYCLE_PHASES[stage];
  assert.ok(definition, "a known SEC2-PERM lifecycle phase is required");
  const startedAt = Date.now();
  const latestEnd = parent.deadlineEpochMilliseconds - definition.reserveMs;
  if (latestEnd - startedAt < definition.budgetMs) {
    const error = codedError(`${stage}_DEADLINE_EXPIRED`);
    throw error;
  }
  const deadlineEpochMilliseconds = Math.min(
    startedAt + definition.budgetMs,
    latestEnd
  );
  const controller = new AbortController();
  const timeoutError = codedError(`${stage}_DEADLINE_EXPIRED`);
  const timer = setTimeout(
    () => controller.abort(timeoutError),
    Math.max(0, deadlineEpochMilliseconds - Date.now())
  );
  const combinedSignal = AbortSignal.any([parent.signal, controller.signal]);
  const assertCanStart = () => {
    if (parent.expired()) throw codedError("PARENT_DEADLINE_EXPIRED");
    if (controller.signal.aborted || Date.now() >= deadlineEpochMilliseconds) {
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
    return Promise.race([Promise.resolve(promise), aborted]).finally(() =>
      combinedSignal.removeEventListener("abort", listener)
    );
  };
  return Object.freeze({
    stage,
    signal: combinedSignal,
    deadlineEpochMilliseconds,
    remainingMs: () => Math.max(0, deadlineEpochMilliseconds - Date.now()),
    assertCanStart,
    wait,
    close: () => clearTimeout(timer),
  });
}

export function createConnectionConfig(config, user, password) {
  return {
    host: config.SECURITY_TEST_DB_HOST,
    port: Number(config.SECURITY_TEST_DB_PORT),
    database: config.SECURITY_TEST_DB_NAME,
    user,
    password,
    ssl: false,
    connectionTimeoutMillis: SEC2_LIMITS.databaseConnectTimeoutMs,
    statement_timeout: SEC2_LIMITS.databaseStatementTimeoutMs,
  };
}

export function createApplicationConfig(
  config,
  { makeHmacKey = () => "0".repeat(64), makeEncryptionKey } = {}
) {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "5000",
    CLIENT_URL: "http://localhost:5173",
    DB_HOST: config.SECURITY_TEST_DB_HOST,
    DB_PORT: config.SECURITY_TEST_DB_PORT,
    DB_NAME: config.SECURITY_TEST_DB_NAME,
    DB_USER: APP_ROLE,
    DB_PASSWORD: config.SECURITY_TEST_DB_PASSWORD,
    ADMIN_COOKIE_SAME_SITE: "lax",
    AUTH_RATE_LIMIT_HMAC_KEY: makeHmacKey(),
    EMAIL_PROVIDER: "console",
    EMAIL_PAYLOAD_ENCRYPTION_KEY: (
      makeEncryptionKey ?? (() => Buffer.alloc(32, 7).toString("base64"))
    )(),
    // createApp receives in-memory adapters below; loadConfig still requires
    // non-empty local-provider paths even though this harness never reads them.
    CATALOG_IMAGE_STORAGE_DIR: "SEC2-PERM-IN-MEMORY",
    CONTENT_IMAGE_STORAGE_DIR: "SEC2-PERM-IN-MEMORY",
  });
}

async function connectClient(Client, options, phase) {
  phase.assertCanStart();
  const raw = new Client(options);
  await phase.wait(raw.connect());
  phase.assertCanStart();
  return raw;
}

async function endClient(raw, phase) {
  try {
    const ending = raw.end();
    if (!ending || phase.remainingMs() <= 0) return false;
    await phase.wait(ending);
    return true;
  } catch {
    return false;
  }
}

export async function readOnlyConnected(raw, phase, operation) {
  await phase.wait(raw.query("BEGIN TRANSACTION READ ONLY"));
  try {
    const value = await phase.wait(operation(raw));
    await phase.wait(raw.query("COMMIT"));
    return value;
  } catch (error) {
    await raw.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

/* A real in-memory image store: unlike C2B's noOpStorage (whose read()
 * always throws -- fine, since no C2B scenario ever reads an image back),
 * the public-boundary Permissions scenario genuinely uploads, activates, and
 * reads images through both the Admin and public paths, so this fake has to
 * actually hold and return bytes. */
export function createInMemoryImageStorage() {
  const store = new Map();
  const journal = [];
  return Object.freeze({
    initialize: async () => {},
    put: async (key, buffer) => {
      store.set(key, Buffer.from(buffer));
      journal.push(Object.freeze({ operation: "put", key }));
    },
    read: async (key) => {
      if (!store.has(key)) {
        throw Object.assign(new Error("SEC2 Perm: image not found"), {
          code: "IMAGE_STORAGE_NOT_FOUND",
        });
      }
      return store.get(key);
    },
    delete: async (key) => {
      store.delete(key);
      journal.push(Object.freeze({ operation: "delete", key }));
    },
    exists: async (key) => store.has(key),
    checkpoint: () => journal.length,
    since: (checkpoint) => journal.slice(checkpoint),
  });
}

export function createRecordingRealtimePublisher() {
  const journal = [];
  const record = (channel) => (event, payload) => {
    journal.push(Object.freeze({ channel, event, payload }));
  };
  return Object.freeze({
    publishAdmin: record("admin"),
    publishPublic: record("public"),
    subscribe: () => () => {},
    checkpoint: () => journal.length,
    since: (checkpoint) => journal.slice(checkpoint),
  });
}

export async function runSec2PermOffline({
  installGuards = installNoOutboundGuards,
} = {}) {
  const restore = installGuards();
  try {
    assert.equal(PLAN_TOTALS.executableScenarios, PERM_SCENARIOS.length);
    assert.equal(
      EXECUTION_BUDGET.httpRequests,
      PLAN_TOTALS.httpRequests + SETUP_TOTALS.httpRequests
    );
    assert.equal(
      EXECUTION_BUDGET.authAttempts,
      PLAN_TOTALS.authAttempts + SETUP_TOTALS.authAttempts
    );
    assert.equal(
      EXECUTION_BUDGET.serviceOperations,
      PLAN_TOTALS.serviceOperations + SETUP_TOTALS.serviceOperations
    );
    assert.deepEqual(
      new Set(Object.keys(SCENARIO_EXECUTORS)),
      new Set(PERM_SCENARIOS.map(({ id }) => id))
    );
    buildExecutionSchedule(PERM_SCENARIOS);
    return Object.freeze({
      schemaVersion: RESULT_SCHEMA,
      mode: "SEC2-PERM-OFFLINE",
      outcome: "PASS",
      planTotals: PLAN_TOTALS,
      setupTotals: SETUP_TOTALS,
      executionBudget: EXECUTION_BUDGET,
    });
  } finally {
    restore();
  }
}

export async function runSec2PermLive(input, dependencies = {}) {
  const result = createSanitizedAbortResult();
  result.outcome = "INCONCLUSIVE";
  result.errors.primary = null;
  let stage = "NODE_INITIALIZATION";
  let deadline;
  let pool;
  let baseline;
  let mutationBegan = false;
  let pgModule;
  let restoreGuards;
  let guardRestoreFailed = false;
  let dedicated;
  let appOptions;
  const tracker = createInFlightTracker();
  const completed = new Map();
  let currentScenario = null;
  const openClients = new Set();
  const setupCounts = {
    httpRequests: 0,
    authAttempts: 0,
    serviceOperations: 0,
  };
  const emitStage = dependencies.emitStage ?? (async () => {});
  const capture = dependencies.captureBaseline ?? captureBaseline;
  const verify = dependencies.verifyBootstrap ?? verifyBootstrap;
  const installGuards = dependencies.installGuards ?? installOutboundGuards;

  const beginStage = async (nextStage) => {
    stage = nextStage;
    result.lifecycle.lastStage = nextStage;
    result.lifecycle.stageResult = "RUNNING";
    await emitStage(nextStage);
    return createPhaseDeadline(deadline, nextStage);
  };
  const passStage = (phase) => {
    phase.close();
    result.lifecycle.stageResult = "PASSED";
  };
  const openClient = async (Client, options, phase) => {
    const client = await connectClient(Client, options, phase);
    openClients.add(client);
    return client;
  };
  const settleClient = async (client, phase) => {
    if (!client) return;
    if (!(await endClient(client, phase)))
      throw codedError("CLIENT_SETTLEMENT_FAILED");
    openClients.delete(client);
  };

  try {
    if (input.authorization !== LIVE_AUTHORIZATION)
      throw codedError("AUTHORIZATION_REJECTED");
    if (
      input.environment?.[LIVE_ENVIRONMENT_GATE] !== "1" ||
      input.environment?.NODE_ENV === "production"
    )
      throw codedError("ENVIRONMENT_REJECTED");

    dedicated = parseDedicatedConfig(input.configText ?? "");
    assertExpectedConfig(dedicated);
    if (
      typeof input.migratorPassword !== "string" ||
      input.migratorPassword.length === 0
    )
      throw codedError("CONFIGURATION_REJECTED");
    deadline = createParentDeadline(input.deadlineEpochMilliseconds, {
      now: dependencies.now ?? Date.now,
    });
    restoreGuards = installGuards({ allowDatabaseConnections: true });
    assert.equal(typeof restoreGuards, "function");
    let phase = await beginStage("NODE_INITIALIZATION");
    passStage(phase);

    pgModule = await (dependencies.importPg ?? (() => import("pg")))();
    const { Client, Pool } = pgModule;
    appOptions = createConnectionConfig(
      dedicated,
      APP_ROLE,
      dedicated.SECURITY_TEST_DB_PASSWORD
    );
    assertIsolatedConnectionTarget(appOptions, input.environment);
    phase = await beginStage("APP_CONNECTION");
    const appProbe = await openClient(Client, appOptions, phase);
    passStage(phase);

    phase = await beginStage("APP_IDENTITY");
    await readOnlyConnected(appProbe, phase, (client) =>
      (dependencies.verifyDatabaseIdentity ?? verifyDatabaseIdentity)(client)
    );
    await settleClient(appProbe, phase);
    passStage(phase);

    phase = await beginStage("MIGRATOR_CONNECTION");
    const migratorOptions = createConnectionConfig(
      dedicated,
      MIGRATOR_ROLE,
      input.migratorPassword
    );
    const migratorProbe = await openClient(Client, migratorOptions, phase);
    passStage(phase);

    phase = await beginStage("MIGRATOR_BOOTSTRAP");
    await readOnlyConnected(migratorProbe, phase, async (client) => {
      await (dependencies.assertConnectedIdentity ?? assertConnectedIdentity)(
        client,
        { role: MIGRATOR_ROLE, readOnly: true }
      );
      await verify(client);
    });
    await settleClient(migratorProbe, phase);
    passStage(phase);

    phase = await beginStage("BASELINE_CONNECTION");
    const baselineClient = await openClient(Client, migratorOptions, phase);
    passStage(phase);

    phase = await beginStage("BASELINE_CAPTURE");
    baseline = await readOnlyConnected(
      baselineClient,
      phase,
      async (client) => {
        await (dependencies.assertConnectedIdentity ?? assertConnectedIdentity)(
          client,
          { role: MIGRATOR_ROLE, readOnly: true }
        );
        return capture(client);
      }
    );
    assertCertifiedBaseline(baseline);
    // Retain the verified harness-only observer until POOL_DRAIN. Each later
    // observation uses a new READ ONLY transaction, so committed changes are visible.
    passStage(phase);

    phase = await beginStage("FIXTURE_CONNECTION");
    const fixtureClient = await openClient(Client, appOptions, phase);
    await phase.wait(
      (dependencies.assertConnectedIdentity ?? assertConnectedIdentity)(
        fixtureClient,
        {
          role: APP_ROLE,
          readOnly: false,
        }
      )
    );
    passStage(phase);

    phase = await beginStage("FIXTURE_CREATION");
    mutationBegan = true;
    const identities = await phase.wait(
      createIdentityFixtures(fixtureClient, {
        bcryptCost: dedicated.SECURITY_TEST_BCRYPT_COST
          ? Number(dedicated.SECURITY_TEST_BCRYPT_COST)
          : 4,
        onOperation: () => {
          setupCounts.serviceOperations += 1;
          assert.ok(
            setupCounts.serviceOperations <= SETUP_TOTALS.serviceOperations,
            "SEC2 Perm fixture setup exceeded its declarative budget"
          );
        },
      })
    );
    const admin = identities.get("perm-admin-user");
    const staff = identities.get("perm-staff-user");
    const staffB = identities.get("perm-staff-b-user");
    const notifications = await phase.wait(
      createNotificationFixtures(fixtureClient, {
        adminUserId: admin.id,
        staffUserId: staff.id,
        staffBUserId: staffB.id,
        onOperation: () => {
          setupCounts.serviceOperations += 1;
          assert.ok(
            setupCounts.serviceOperations <= SETUP_TOTALS.serviceOperations,
            "SEC2 Perm fixture setup exceeded its declarative budget"
          );
        },
      })
    );
    await settleClient(fixtureClient, phase);
    passStage(phase);

    let context;
    phase = await beginStage("APPLICATION_POOL_START");
    const rawPool = new Pool(appOptions);
    pool = createVerifiedPool(rawPool, (client) =>
      assertConnectedIdentity(client, { role: APP_ROLE, readOnly: false })
    );
    let warm;
    try {
      warm = await phase.wait(pool.connect());
    } catch (error) {
      if (Object.hasOwn(SAFE_ERRORS, error?.code)) throw error;
      throw codedError(
        error?.code === "ERR_ASSERTION"
          ? "IDENTITY_REJECTED"
          : "DATABASE_CONNECTION_FAILED"
      );
    }
    warm.release();
    const appConfig = createApplicationConfig(dedicated, dependencies);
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
      now: () => new Date(),
    });
    const imageStorage = createInMemoryImageStorage();
    const realtimePublisher = createRecordingRealtimePublisher();
    const app = (dependencies.createApp ?? createApp)({
      clientUrl: appConfig.clientUrl,
      pool,
      authConfig: appConfig.auth,
      imageStorage,
      contentImageStorage: imageStorage,
      emailProvider: null,
      emailDeliveryService,
      realtimePublisher,
    });
    context = {
      clientUrl: appConfig.clientUrl,
      app,
      shared: createSharedState(),
      sql: pool,
      observationSql: {
        query: (text, values) =>
          readOnlyConnected(baselineClient, phase, (client) =>
            client.query(text, values)
          ),
      },
      transport: createInProcessTransport(app),
      sideEffects: { realtime: realtimePublisher, storage: imageStorage },
    };
    passStage(phase);

    phase = await beginStage("SESSION_ESTABLISHMENT");
    const setupRequest = async (request, { authentication = false } = {}) => {
      setupCounts.httpRequests += 1;
      if (authentication) setupCounts.authAttempts += 1;
      assert.ok(
        setupCounts.httpRequests <= SETUP_TOTALS.httpRequests &&
          setupCounts.authAttempts <= SETUP_TOTALS.authAttempts,
        "SEC2 Perm setup exceeded its declarative budget"
      );
      return phase.wait(context.transport.request(request));
    };
    const adminJar = createCookieJar();
    const staffJar = createCookieJar();
    const staffBJar = createCookieJar();
    const adminLogin = await phase.wait(
      setupRequest(
        {
          method: "POST",
          path: "/api/admin/auth/login",
          body: { username: admin.username, password: PERM_KNOWN_PASSWORD },
          headers: { origin: context.clientUrl },
          jar: adminJar,
        },
        { authentication: true }
      )
    );
    assert.equal(adminLogin.status, 200, "Admin fixture login must succeed");
    const staffLogin = await phase.wait(
      setupRequest(
        {
          method: "POST",
          path: "/api/admin/auth/login",
          body: { username: staff.username, password: PERM_KNOWN_PASSWORD },
          headers: { origin: context.clientUrl },
          jar: staffJar,
        },
        { authentication: true }
      )
    );
    assert.equal(staffLogin.status, 200, "Staff fixture login must succeed");
    const staffBLogin = await phase.wait(
      setupRequest(
        {
          method: "POST",
          path: "/api/admin/auth/login",
          body: { username: staffB.username, password: PERM_KNOWN_PASSWORD },
          headers: { origin: context.clientUrl },
          jar: staffBJar,
        },
        { authentication: true }
      )
    );
    assert.equal(staffBLogin.status, 200, "Staff-B fixture login must succeed");
    context.sessions = {
      admin: {
        userId: admin.id,
        jar: adminJar,
        csrfToken: JSON.parse(adminLogin.body).csrfToken,
      },
      staff: {
        userId: staff.id,
        jar: staffJar,
        csrfToken: JSON.parse(staffLogin.body).csrfToken,
      },
      staffB: {
        userId: staffB.id,
        jar: staffBJar,
        csrfToken: JSON.parse(staffBLogin.body).csrfToken,
      },
    };

    // The certified empty baseline has no store_details row; checkout needs one.
    const checkoutStore = await setupRequest({
      method: "PUT",
      path: "/api/admin/store-details",
      jar: adminJar,
      headers: {
        origin: context.clientUrl,
        "x-csrf-token": context.sessions.admin.csrfToken,
      },
      body: PERM_STORE_DETAILS,
    });
    assert.equal(
      checkoutStore.status,
      200,
      "checkout Store Details must exist"
    );

    // The Permissions plan needs a real, active, purchasable Product to
    // check out against for its Order fixtures. Built here (not through a
    // Staff-owned scenario) so it never competes with the Staff-created
    // catalog fixture the scenarios themselves build and tear down.
    const suffix = (
      dependencies.makeRunSuffix ?? (() => randomUUID().slice(0, 8))
    )();
    const checkoutCategory = await setupRequest({
      method: "POST",
      path: "/api/admin/catalog/categories",
      jar: adminJar,
      headers: {
        origin: context.clientUrl,
        "x-csrf-token": context.sessions.admin.csrfToken,
      },
      body: { name: `SEC2 Perm Checkout Category ${suffix}` },
    });
    assert.equal(checkoutCategory.status, 201, checkoutCategory.body);
    const checkoutBrand = await setupRequest({
      method: "POST",
      path: "/api/admin/catalog/brands",
      jar: adminJar,
      headers: {
        origin: context.clientUrl,
        "x-csrf-token": context.sessions.admin.csrfToken,
      },
      body: { name: `SEC2 Perm Checkout Brand ${suffix}` },
    });
    assert.equal(checkoutBrand.status, 201, checkoutBrand.body);
    const categoryId = JSON.parse(checkoutCategory.body).category.id;
    const brandId = JSON.parse(checkoutBrand.body).brand.id;
    const checkoutProduct = await setupRequest({
      method: "POST",
      path: "/api/admin/catalog/products",
      jar: adminJar,
      headers: {
        origin: context.clientUrl,
        "x-csrf-token": context.sessions.admin.csrfToken,
      },
      body: {
        name: `SEC2 Perm Checkout Product ${suffix}`,
        brandId,
        categoryId,
        description: "SEC2 Perm fixture Product used only for checkout.",
        sellableMode: "simple",
        simpleSku: `SEC2-CHECKOUT-${suffix}`,
        basePriceCents: 2500,
      },
    });
    assert.equal(checkoutProduct.status, 201, checkoutProduct.body);
    const createdCheckoutProduct = JSON.parse(checkoutProduct.body).product;
    // Image upload for the checkout product goes through the same
    // multipart mechanism the scenarios use (see sec2PermScenarios.js).
    setupCounts.httpRequests += 1;
    const checkoutImage = await phase.wait(
      uploadImage(
        context,
        { countHttp() {} },
        {
          path: `/api/admin/catalog/products/${createdCheckoutProduct.id}/images`,
          jar: adminJar,
          csrfToken: context.sessions.admin.csrfToken,
          expectedVersion: createdCheckoutProduct.version,
        }
      )
    );
    assert.equal(checkoutImage.status, 201, checkoutImage.body);
    const activated = await setupRequest({
      method: "POST",
      path: `/api/admin/catalog/products/${createdCheckoutProduct.id}/activate`,
      jar: adminJar,
      headers: {
        origin: context.clientUrl,
        "x-csrf-token": context.sessions.admin.csrfToken,
      },
      body: { version: JSON.parse(checkoutImage.body).productVersion },
    });
    assert.equal(activated.status, 200, "checkout Product must activate");
    const activatedProduct = JSON.parse(activated.body).product;

    const stocked = await setupRequest({
      method: "POST",
      path: `/api/admin/inventory/${activatedProduct.id}/adjustments`,
      jar: adminJar,
      headers: {
        origin: context.clientUrl,
        "x-csrf-token": context.sessions.admin.csrfToken,
      },
      body: {
        requestId: randomUUID(),
        quantityChange: 10,
        reason: "new_stock_received",
      },
    });
    assert.equal(stocked.status, 200, stocked.body);

    setupCounts.httpRequests += 1;
    setupCounts.serviceOperations += 1;
    const orderA = await phase.wait(
      createOrderFixture(context.transport, {
        productSlug: activatedProduct.slug,
        sql: context.sql,
      })
    );
    setupCounts.httpRequests += 1;
    setupCounts.serviceOperations += 1;
    const orderB = await phase.wait(
      createOrderFixture(context.transport, {
        productSlug: activatedProduct.slug,
        sql: context.sql,
      })
    );
    context.shared.set("perm-order-a", orderA);
    context.shared.set("perm-order-b", orderB);
    context.shared.set(
      "perm-notification-admin",
      notifications.get("perm-notification-admin")
    );
    context.shared.set(
      "perm-notification-staff",
      notifications.get("perm-notification-staff")
    );
    context.shared.set(
      "perm-notification-staff-b",
      notifications.get("perm-notification-staff-b")
    );
    assert.deepEqual(setupCounts, SETUP_TOTALS);
    passStage(phase);

    phase = await beginStage("SCENARIO_EXECUTION");
    const totals = { httpRequests: 0, authAttempts: 0, serviceOperations: 0 };
    for (const row of buildExecutionSchedule(PERM_SCENARIOS)) {
      currentScenario = row.id;
      phase.assertCanStart();
      const execution = tracker.track(
        Promise.resolve().then(() => SCENARIO_EXECUTORS[row.id](context))
      );
      const raw = await withTimeout(
        execution,
        SEC2_LIMITS.sec2PermissionsLiveDurationMs,
        row.id
      );
      assert.equal(raw.httpRequests, row.httpRequests, row.id);
      assert.equal(raw.serviceOperations, row.serviceOperations, row.id);
      totals.httpRequests += raw.httpRequests;
      totals.serviceOperations += raw.serviceOperations;
      completed.set(row.id, { evidence: raw.evidence ?? null });
      result.scenarios = scenarioReport(PERM_SCENARIOS, completed);
    }
    currentScenario = null;
    assert.equal(totals.httpRequests, PLAN_TOTALS.httpRequests);
    assert.equal(totals.serviceOperations, PLAN_TOTALS.serviceOperations);
    result.scenarios = scenarioReport(PERM_SCENARIOS, completed);
    passStage(phase);
  } catch (error) {
    const fallback = STAGE_FAILURE_CODES[stage] ?? "TRACKED_WORK_FAILED";
    result.errors.primary = markFailure(error, fallback);
    if (
      stage === "SCENARIO_EXECUTION" &&
      result.errors.primary.code === "SCENARIO_FINDING"
    )
      result.scenarios = scenarioReport(
        PERM_SCENARIOS,
        completed,
        currentScenario
      );
    if (
      stage === "NODE_INITIALIZATION" &&
      [
        "AUTHORIZATION_REJECTED",
        "ENVIRONMENT_REJECTED",
        "CONFIGURATION_REJECTED",
        "DEADLINE_INVALID",
      ].includes(result.errors.primary.code)
    ) {
      result.outcome = "ABORT";
    }
  } finally {
    if (deadline) {
      try {
        const phase = await beginStage("POOL_DRAIN");
        await phase.wait(tracker.settle());
        for (const client of [...openClients])
          await settleClient(client, phase);
        if (pool) await phase.wait(pool.end());
        assert.equal(tracker.count(), 0);
        result.lifecycle.poolDrained = true;
        passStage(phase);
      } catch (error) {
        result.lifecycle.poolDrained = false;
        result.errors.poolDrain = markFailure(error, "POOL_DRAIN_FAILED");
      }
    }
    if (mutationBegan && baseline && deadline && result.lifecycle.poolDrained) {
      result.lifecycle.cleanup.attempted = true;
      let cleanupClient;
      try {
        const phase = await beginStage("CLEANUP");
        cleanupClient = await openClient(
          pgModule.Client,
          createConnectionConfig(
            dedicated,
            MIGRATOR_ROLE,
            input.migratorPassword
          ),
          phase
        );
        await phase.wait(
          (dependencies.assertConnectedIdentity ?? assertConnectedIdentity)(
            cleanupClient,
            {
              role: MIGRATOR_ROLE,
              readOnly: false,
            }
          )
        );
        await phase.wait(
          (dependencies.runCleanup ?? runCleanup)({
            migratorClient: cleanupClient,
            baseline,
          })
        );
        result.lifecycle.cleanup.state = "COMMITTED";
        await settleClient(cleanupClient, phase);
        passStage(phase);
      } catch (error) {
        result.lifecycle.cleanup.state = "FAILED";
        result.lifecycle.cleanup.baselineRestored = false;
        result.errors.cleanup = markFailure(error, "CLEANUP_FAILED");
      }

      if (result.lifecycle.cleanup.state === "COMMITTED") {
        try {
          const phase = await beginStage("FRESH_VERIFICATION");
          const verifyClient = await openClient(
            pgModule.Client,
            createConnectionConfig(
              dedicated,
              MIGRATOR_ROLE,
              input.migratorPassword
            ),
            phase
          );
          const freshBaseline = await readOnlyConnected(
            verifyClient,
            phase,
            async (client) => {
              await (
                dependencies.assertConnectedIdentity ?? assertConnectedIdentity
              )(client, {
                role: MIGRATOR_ROLE,
                readOnly: true,
              });
              await verify(client);
              return capture(client);
            }
          );
          assert.deepEqual(freshBaseline, baseline);
          assertCertifiedBaseline(freshBaseline);
          await settleClient(verifyClient, phase);
          result.lifecycle.freshVerification = "PASS";
          result.lifecycle.cleanup.baselineRestored = true;
          passStage(phase);
        } catch (error) {
          result.lifecycle.freshVerification = "FAILED";
          result.errors.freshVerification = markFailure(
            error,
            "FRESH_VERIFICATION_FAILED"
          );
        }
      } else {
        result.lifecycle.freshVerification = "FAILED";
        result.errors.freshVerification = markFailure(
          null,
          "FRESH_VERIFICATION_FAILED"
        );
      }
    } else {
      if (!mutationBegan) result.lifecycle.cleanup.state = "NOT_STARTED";
      result.lifecycle.freshVerification = "NOT_RUN";
    }
    try {
      restoreGuards?.();
    } catch (error) {
      guardRestoreFailed = true;
      result.errors.primary ??= markFailure(error, "OUTBOUND_GUARD_FAILED");
    }
    result.deadline.expired = deadline?.expired() ?? false;
    const lifecyclePassed =
      result.lifecycle.poolDrained &&
      result.lifecycle.cleanup.state === "COMMITTED" &&
      result.lifecycle.cleanup.baselineRestored === true &&
      result.lifecycle.freshVerification === "PASS" &&
      !result.errors.poolDrain &&
      !result.errors.cleanup &&
      !result.errors.freshVerification &&
      !guardRestoreFailed &&
      !result.deadline.expired;
    if (result.outcome !== "ABORT") {
      if (lifecyclePassed && !result.errors.primary) result.outcome = "PASS";
      else if (
        lifecyclePassed &&
        result.errors.primary?.code === "SCENARIO_FINDING"
      )
        result.outcome = "FINDING";
      else result.outcome = "INCONCLUSIVE";
    }
    deadline?.close();
    result.lifecycle.lastStage = stage;
    if (result.lifecycle.stageResult === "RUNNING")
      result.lifecycle.stageResult = "FAILED";
    result.lifecycle.shutdown = "PENDING";
  }
  return result;
}

function markFailure(error, fallbackCode) {
  return sanitizeFailure(error, fallbackCode);
}
