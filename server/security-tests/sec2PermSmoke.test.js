import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import { createAdminOrderRoutes } from "../routes/orderRoutes.js";
import { createAdminUserRoutes } from "../routes/adminUserRoutes.js";
import { createAuthenticateAdmin } from "../middleware/authenticateAdmin.js";
import { createCsrfProtection } from "../middleware/csrfProtection.js";
import { createRequireTrustedOrigin } from "../middleware/requireTrustedOrigin.js";
import { errorHandler } from "../middleware/errorHandler.js";
import {
  createCookieJar,
  createInProcessTransport,
} from "./sec2AuthTransport.js";
import { TABLE_GRANTS } from "./schemaBootstrap.js";
import {
  PERM_SMOKE_SCENARIOS,
  SMOKE_PLAN_TOTALS,
  SMOKE_EXECUTION_BUDGET,
} from "./sec2PermPlan.js";
import {
  createSharedState,
  criticalPermissionsSmoke,
  SMOKE_EXECUTORS,
  staffDeniedIdBearingNoOracle,
} from "./sec2PermScenarios.js";
import {
  createSanitizedAbortResult,
  readOnlyConnected,
  runSec2PermOffline,
  sanitizeFailure,
} from "./sec2PermRunner.js";

const ids = {
  admin: "10000000-0000-4000-8000-000000000001",
  staff: "10000000-0000-4000-8000-000000000002",
  staffB: "10000000-0000-4000-8000-000000000003",
  order: "10000000-0000-4000-8000-000000000004",
};

// Only authentication storage, business services, and SQL are faked. Requests
// traverse the real routers/controllers, role, Origin, CSRF and error middleware.
function fixture() {
  const sessions = {};
  const authentication = new Map();
  for (const key of ["admin", "staff", "staffB"]) {
    const jar = createCookieJar();
    jar.set("cb_admin_session", `synthetic-cookie-${key}`);
    sessions[key] = {
      userId: ids[key],
      jar,
      csrfToken: `synthetic-csrf-${key}`,
    };
    authentication.set(`synthetic-cookie-${key}`, {
      sessionId: key,
      user: { id: ids[key], role: key === "admin" ? "admin" : "staff" },
    });
  }
  const authService = {
    authenticateSession: async (token) => authentication.get(token),
    verifyCsrf: async (session, token) => sessions[session].csrfToken === token,
  };
  const clientUrl = "http://localhost:5173";
  const guards = {
    authenticateAdmin: createAuthenticateAdmin({
      authService,
      cookieName: "cb_admin_session",
    }),
    csrfProtection: createCsrfProtection({ authService }),
    requireTrustedOrigin: createRequireTrustedOrigin(clientUrl),
  };
  const state = {
    order: { id: ids.order, version: 1, status: "placed" },
    active: true,
    audit: 0,
  };
  const calls = [];
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use(
    "/api/admin/orders",
    createAdminOrderRoutes({
      ...guards,
      orderService: {
        async updateStatus(id, body, actor) {
          calls.push("status");
          assert.equal(id, ids.order);
          assert.equal(actor, ids.staff);
          assert.deepEqual(body, { expectedVersion: 1, status: "confirmed" });
          state.order = { ...state.order, version: 2, status: "confirmed" };
          state.audit += 1;
          return { order: state.order };
        },
        updatePayment: () =>
          assert.fail("Staff must never reach payment service"),
      },
    })
  );
  app.use(
    "/api/admin/users",
    createAdminUserRoutes({
      ...guards,
      authConfig: {},
      adminUserService: {
        async setActive({ userId, isActive, actorUserId }) {
          calls.push("deactivate");
          assert.equal(userId, ids.staffB);
          assert.equal(actorUserId, ids.admin);
          assert.equal(isActive, false);
          state.active = false;
          state.audit += 1;
          return { id: userId, role: "staff", is_active: false };
        },
      },
    })
  );
  app.use(errorHandler);
  const wire = createInProcessTransport(app);
  const requests = [];
  const shared = createSharedState();
  shared.set("perm-order-a", { ...state.order });
  let observations = 0;
  const context = {
    clientUrl,
    sessions,
    shared,
    transport: {
      async request(request) {
        const response = await wire.request(request);
        requests.push({
          method: request.method,
          path: request.path,
          status: response.status,
          body: response.body,
        });
        return response;
      },
    },
    sql: {
      async query(sql) {
        if (
          sql.includes("FROM audit_events") &&
          !TABLE_GRANTS.audit_events.includes("SELECT")
        )
          throw Object.assign(
            new Error("permission denied for table audit_events"),
            { code: "42501" }
          );
        assert.fail("smoke observations must not use the application role");
      },
    },
    observationSql: {
      async query(sql) {
        observations += 1;
        assert.match(sql, /SELECT count\(\*\)::integer FROM audit_events/u);
        return {
          rowCount: 1,
          rows: [
            structuredClone({
              active: state.active,
              order: state.order,
              audit_count: state.audit,
            }),
          ],
        };
      },
    },
    sideEffects: {
      realtime: { checkpoint: () => 0, since: () => [] },
      storage: { checkpoint: () => 0, since: () => [] },
    },
  };
  return { context, state, requests, calls, observations: () => observations };
}

test("application audit read reproduces the pre-request harness failure; grants stay INSERT-only", async () => {
  const f = fixture();
  assert.deepEqual(TABLE_GRANTS.audit_events, ["INSERT"]);
  f.context.observationSql = f.context.sql;
  await assert.rejects(staffDeniedIdBearingNoOracle(f.context), (error) => {
    const safe = sanitizeFailure(error, "SCENARIO_EXECUTION_FAILED");
    assert.equal(safe.code, "SCENARIO_EXECUTION_FAILED");
    assert.equal(safe.evidence.step, "denied-checkpoint-before");
    assert.equal(safe.evidence.actualStatus, null);
    return true;
  });
  assert.equal(f.requests.length, 0);
});

test("original ID-bearing checks get identical real 403 bodies with no controller mutation", async () => {
  const f = fixture();
  const result = await staffDeniedIdBearingNoOracle(f.context);
  assert.equal(result.httpRequests, 4);
  assert.equal(result.serviceOperations, 2);
  assert.deepEqual(
    f.requests.map(({ status }) => status),
    [403, 403, 403, 403]
  );
  for (const response of f.requests)
    assert.deepEqual(JSON.parse(response.body), {
      status: "error",
      message: "Forbidden",
      code: "FORBIDDEN",
    });
  assert.deepEqual(f.calls, []);
  assert.equal(f.observations(), 2);
});

test("one smoke traverses all nine real route checks and permits only the two intended mutations", async () => {
  const f = fixture();
  const result = await criticalPermissionsSmoke(f.context);
  assert.equal(result.httpRequests, 9);
  assert.equal(result.serviceOperations, 2);
  assert.deepEqual(
    f.requests.map(({ status }) => status),
    [401, 200, 403, 403, 403, 403, 403, 403, 200]
  );
  assert.deepEqual(f.calls, ["status", "deactivate"]);
  assert.equal(f.state.order.status, "confirmed");
  assert.equal(f.state.active, false);
  assert.equal(f.observations(), 2);
});

test("live runner selection and result manifest contain ONLY critical-permissions-smoke", async () => {
  assert.deepEqual(
    PERM_SMOKE_SCENARIOS.map(({ id }) => id),
    ["critical-permissions-smoke"]
  );
  assert.deepEqual(Object.keys(SMOKE_EXECUTORS), [
    "critical-permissions-smoke",
  ]);
  assert.deepEqual(
    createSanitizedAbortResult().scenarios.map(({ id }) => id),
    ["critical-permissions-smoke"]
  );
  const result = await runSec2PermOffline();
  assert.deepEqual(result.planTotals, SMOKE_PLAN_TOTALS);
  assert.deepEqual(result.executionBudget, SMOKE_EXECUTION_BUDGET);
  assert.equal(result.planTotals.executableScenarios, 1);
  assert.equal(result.executionBudget.httpRequests, 21);
  const source = await readFile(
    new URL("./sec2PermRunner.js", import.meta.url),
    "utf8"
  );
  assert.match(source, /PERM_SMOKE_SCENARIOS as PERM_SCENARIOS/u);
  assert.match(source, /SMOKE_EXECUTORS as SCENARIO_EXECUTORS/u);
  assert.match(
    source,
    /for \(const row of buildExecutionSchedule\(PERM_SCENARIOS\)\)/u
  );
});

test("finding evidence contains templates and statuses, never arbitrary response or error data", async () => {
  const f = fixture();
  f.context.transport.request = async () => ({
    status: 403,
    body: JSON.stringify({
      code: "SECRET_CODE",
      password: "secret-password",
      csrf: "secret-csrf",
    }),
    setCookie: ["secret-cookie"],
  });
  await assert.rejects(criticalPermissionsSmoke(f.context), (error) => {
    const safe = sanitizeFailure(error, "SCENARIO_EXECUTION_FAILED");
    assert.equal(safe.code, "SCENARIO_FINDING");
    assert.deepEqual(safe.evidence, {
      step: "unauthenticated-denied",
      method: "GET",
      route: "/api/admin/orders",
      expectedStatus: 401,
      expectedCode: "AUTHENTICATION_REQUIRED",
      actualStatus: 403,
      actualCode: "OTHER",
      classification: "RESPONSE_MISMATCH",
    });
    assert.doesNotMatch(JSON.stringify(safe), /secret|SECRET_CODE|synthetic/u);
    return true;
  });
  assert.equal(
    sanitizeFailure(
      { code: "SCENARIO_FINDING", evidence: { password: "secret" } },
      "SCENARIO_EXECUTION_FAILED"
    ).evidence,
    undefined
  );
});

test("different denial bodies are reported as an oracle-check mismatch without copying either body", async () => {
  const f = fixture();
  const request = f.context.transport.request;
  let calls = 0;
  f.context.transport.request = async (input) => {
    const response = await request(input);
    calls += 1;
    return calls === 2
      ? {
          ...response,
          body: JSON.stringify({
            code: "FORBIDDEN",
            message: "secret target detail",
          }),
        }
      : response;
  };
  await assert.rejects(staffDeniedIdBearingNoOracle(f.context), (error) => {
    const safe = sanitizeFailure(error, "SCENARIO_EXECUTION_FAILED");
    assert.equal(safe.evidence.step, "user-no-oracle");
    assert.equal(safe.evidence.classification, "RESPONSE_BODY_MISMATCH");
    assert.doesNotMatch(JSON.stringify(safe), /secret|10000000/u);
    return true;
  });
  assert.equal(calls, 2);
  assert.deepEqual(f.calls, []);
});

test("server, transport, malformed state, and observation failures stop immediately, not as findings", async () => {
  for (const failure of [
    "server",
    "transport",
    "state",
    "observation",
    "unsafe-state",
  ]) {
    const f = fixture();
    const request = f.context.transport.request;
    let attempted = 0;
    f.context.transport.request = async (input) => {
      attempted += 1;
      if (failure === "server") return { status: 500, body: "secret" };
      if (failure === "transport") throw new Error("secret transport config");
      if (failure === "state" && attempted === 2)
        return { status: 200, body: "{}" };
      return request(input);
    };
    if (failure === "observation")
      f.context.observationSql.query = async () => {
        throw new Error("secret SQL config");
      };
    if (failure === "unsafe-state") {
      let reads = 0;
      f.context.observationSql.query = async () => ({
        rows: [{ audit_count: reads++ }],
      });
    }
    await assert.rejects(criticalPermissionsSmoke(f.context), (error) => {
      const safe = sanitizeFailure(error, "SCENARIO_EXECUTION_FAILED");
      assert.equal(safe.code, "SCENARIO_EXECUTION_FAILED", failure);
      assert.doesNotMatch(JSON.stringify(safe), /secret/u);
      return true;
    });
    assert.equal(
      attempted,
      { server: 1, transport: 1, state: 2, observation: 3, "unsafe-state": 7 }[
        failure
      ]
    );
    assert.equal(f.state.active, true);
  }
});

test("harness observations use fresh READ ONLY transactions and roll back errors", async () => {
  const statements = [];
  const client = {
    query: async (sql) => {
      statements.push(sql);
      return { rows: [{ count: 0 }] };
    },
  };
  const phase = { wait: async (promise) => promise };
  await readOnlyConnected(client, phase, (raw) =>
    raw.query("SELECT count(*) FROM audit_events")
  );
  await assert.rejects(
    readOnlyConnected(client, phase, () => {
      throw new Error("synthetic");
    }),
    /synthetic/u
  );
  assert.deepEqual(statements, [
    "BEGIN TRANSACTION READ ONLY",
    "SELECT count(*) FROM audit_events",
    "COMMIT",
    "BEGIN TRANSACTION READ ONLY",
    "ROLLBACK",
  ]);
});

test("observer remains harness-only, drains before cleanup, and final success still requires containment", async () => {
  const source = await readFile(
    new URL("./sec2PermRunner.js", import.meta.url),
    "utf8"
  );
  const appConstruction = source.slice(
    source.indexOf("const app = (dependencies.createApp"),
    source.indexOf("context = {")
  );
  assert.doesNotMatch(appConstruction, /baselineClient|observationSql/u);
  assert.doesNotMatch(source, /settleClient\(baselineClient/u);
  assert.match(
    source,
    /observationSql:[\s\S]*?readOnlyConnected\(\s*baselineClient/u
  );
  assert.match(
    source,
    /finally \{[\s\S]*?beginStage\("POOL_DRAIN"\)[\s\S]*?tracker.settle\(\)[\s\S]*?for \(const client of \[\.\.\.openClients\]\)[\s\S]*?settleClient\(client, phase\)[\s\S]*?pool.end\(\)/u
  );
  assert.match(
    source,
    /if \(mutationBegan && baseline && deadline && result.lifecycle.poolDrained\)/u
  );
  assert.match(source, /assert.deepEqual\(freshBaseline, baseline\)/u);
  assert.match(source, /!guardRestoreFailed &&\s*!result.deadline.expired/u);
  assert.match(source, /result.lifecycle.shutdown = "PENDING"/u);
});
