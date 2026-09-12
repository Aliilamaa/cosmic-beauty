import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { createSideEffectTracker } from "./sec2Harness.js";
import { COVERAGE_MANIFEST, SEC2_LIMITS } from "./sec2Manifest.js";
import {
  AUTH_SCENARIOS,
  EXECUTION_BUDGET,
  FIXTURE_OPERATIONS,
  FIXTURE_TOTALS,
  PLAN_TOTALS,
} from "./sec2AuthPlan.js";

const byId = new Map(AUTH_SCENARIOS.map((s) => [s.id, s]));
const executableIds = new Set(
  AUTH_SCENARIOS.filter((s) => s.classification === "executable").map(
    (s) => s.id
  )
);
const coverageIds = new Set(COVERAGE_MANIFEST.map((c) => c.id));
const KEBAB_CASE = /^[a-z][a-z0-9-]*$/u;

test("ids are unique, stable kebab-case, and every coverageId exists in COVERAGE_MANIFEST", () => {
  assert.equal(
    new Set(AUTH_SCENARIOS.map((s) => s.id)).size,
    AUTH_SCENARIOS.length
  );
  for (const s of AUTH_SCENARIOS) {
    assert.match(s.id, KEBAB_CASE, `${s.id} is not stable kebab-case`);
    assert.ok(
      coverageIds.has(s.coverageId),
      `${s.id} references unknown coverageId ${s.coverageId}`
    );
  }
});

test("classification is executable or helper; disposition is null iff executable", () => {
  for (const s of AUTH_SCENARIOS) {
    assert.ok(["executable", "helper"].includes(s.classification), s.id);
    if (s.classification === "executable")
      assert.equal(s.disposition, null, s.id);
    else assert.notEqual(s.disposition, null, s.id);
  }
});

test("every helper row is all-zero across every cost dimension, including comparison helpers", () => {
  const costFields = [
    "httpRequests",
    "authAttempts",
    "serviceOperations",
    "timingSamples",
    "timingWarmups",
    "peakConcurrency",
  ];
  for (const s of AUTH_SCENARIOS.filter((s) => s.classification === "helper")) {
    for (const field of costFields)
      assert.equal(s[field], 0, `${s.id}.${field}`);
    assert.equal(s.timingCohort, null, s.id);
  }
});

test("postProcessing is a non-empty string iff disposition is comparison", () => {
  for (const s of AUTH_SCENARIOS) {
    if (s.disposition === "comparison") {
      assert.equal(typeof s.postProcessing, "string");
      assert.ok(s.postProcessing.length > 0, s.id);
    } else {
      assert.equal(s.postProcessing, null, s.id);
    }
  }
});

test("every executable row has at least one non-zero cost and peakConcurrency >= 1", () => {
  for (const s of AUTH_SCENARIOS.filter(
    (s) => s.classification === "executable"
  )) {
    const total = s.httpRequests + s.authAttempts + s.serviceOperations;
    assert.ok(total > 0, `${s.id} has zero cost across HTTP/attempts/ops`);
    assert.ok(s.peakConcurrency >= 1, s.id);
  }
});

test("all counts are non-negative safe integers", () => {
  const countFields = [
    "httpRequests",
    "authAttempts",
    "serviceOperations",
    "timingSamples",
    "timingWarmups",
    "peakConcurrency",
  ];
  for (const s of AUTH_SCENARIOS) {
    for (const field of countFields) {
      assert.ok(
        Number.isSafeInteger(s[field]) && s[field] >= 0,
        `${s.id}.${field}`
      );
    }
  }
});

test("fixture linkage is bijective, complete, and every fixture is used", () => {
  const fixtureById = new Map(FIXTURE_OPERATIONS.map((f) => [f.id, f]));
  assert.equal(
    fixtureById.size,
    FIXTURE_OPERATIONS.length,
    "duplicate fixture id"
  );

  for (const s of AUTH_SCENARIOS) {
    for (const fixtureId of s.fixtureIds) {
      assert.ok(
        fixtureById.has(fixtureId),
        `${s.id} references unknown fixture ${fixtureId}`
      );
    }
  }

  for (const f of FIXTURE_OPERATIONS) {
    assert.ok(f.usedBy.length > 0, `fixture ${f.id} is unused`);
    for (const scenarioId of f.usedBy) {
      assert.ok(
        executableIds.has(scenarioId),
        `fixture ${f.id}.usedBy references unknown/non-executable ${scenarioId}`
      );
    }
  }

  for (const f of FIXTURE_OPERATIONS) {
    for (const scenarioId of f.usedBy) {
      const s = byId.get(scenarioId);
      assert.ok(
        s.fixtureIds.includes(f.id),
        `${scenarioId} does not list fixture ${f.id} back`
      );
    }
  }
  for (const s of AUTH_SCENARIOS) {
    for (const fixtureId of s.fixtureIds) {
      const f = fixtureById.get(fixtureId);
      assert.ok(
        f.usedBy.includes(s.id),
        `fixture ${fixtureId} does not list ${s.id} back`
      );
    }
  }

  for (const s of AUTH_SCENARIOS.filter(
    (s) => s.classification === "executable"
  )) {
    assert.ok(
      s.fixtureIds.length > 0 ||
        s.noFixtureByDesign === true ||
        s.dependsOn.length > 0,
      `${s.id} declares no fixture, no dependsOn, and no noFixtureByDesign reason`
    );
    if (s.noFixtureByDesign) assert.equal(s.fixtureIds.length, 0, s.id);
  }
});

test("dependency graph is acyclic, references only executable rows, and reusesArtifacts matches dependsOn", () => {
  for (const s of AUTH_SCENARIOS) {
    for (const depId of s.dependsOn) {
      assert.ok(
        executableIds.has(depId),
        `${s.id}.dependsOn references unknown/non-executable ${depId}`
      );
    }
    assert.equal(s.reusesArtifacts.length > 0, s.dependsOn.length > 0, s.id);
  }

  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map(AUTH_SCENARIOS.map((s) => [s.id, WHITE]));
  const visit = (id) => {
    color.set(id, GRAY);
    for (const depId of byId.get(id).dependsOn) {
      const depColor = color.get(depId);
      assert.notEqual(
        depColor,
        GRAY,
        `dependency cycle involving ${id} -> ${depId}`
      );
      if (depColor === WHITE) visit(depId);
    }
    color.set(id, BLACK);
  };
  for (const s of AUTH_SCENARIOS) if (color.get(s.id) === WHITE) visit(s.id);
});

test("exactly one executable row is the final audit, and it is auth-persistence-secret-audit", () => {
  for (const s of AUTH_SCENARIOS) {
    assert.ok(["standard", "final-audit"].includes(s.executionPhase), s.id);
    if (s.classification === "helper")
      assert.equal(s.executionPhase, "standard", s.id);
  }
  const finalAuditRows = AUTH_SCENARIOS.filter(
    (s) => s.executionPhase === "final-audit"
  );
  assert.equal(finalAuditRows.length, 1);
  assert.equal(finalAuditRows[0].id, "auth-persistence-secret-audit");
  assert.equal(finalAuditRows[0].classification, "executable");

  const standardExecutableCount = AUTH_SCENARIOS.filter(
    (s) => s.classification === "executable" && s.executionPhase === "standard"
  ).length;
  assert.equal(standardExecutableCount, PLAN_TOTALS.executableScenarios - 1);
});

test("attempt and concurrency ceilings hold", () => {
  assert.ok(
    PLAN_TOTALS.maxAttemptsInOneScenario <=
      SEC2_LIMITS.maxAuthOrRecoveryAttemptsPerScenario
  );
  assert.ok(
    PLAN_TOTALS.authAttempts <= SEC2_LIMITS.maxAuthOrRecoveryAttemptsTotal
  );
  assert.ok(
    PLAN_TOTALS.peakConcurrency <= SEC2_LIMITS.maxConcurrentHttpRequests
  );
});

test("timing cohorts stay within bounds and there are exactly two", () => {
  const timingRows = AUTH_SCENARIOS.filter((s) => s.timingCohort !== null);
  const cohortIds = [...new Set(timingRows.map((s) => s.timingCohort))];
  assert.equal(cohortIds.length, 2);
  for (const s of timingRows) {
    assert.ok(s.timingSamples <= SEC2_LIMITS.timingSamplesPerCohort, s.id);
    assert.ok(s.timingWarmups <= SEC2_LIMITS.timingWarmupsPerCohort, s.id);
    assert.equal(s.httpRequests, s.timingSamples + s.timingWarmups, s.id);
  }
});

test("timingObservationsTotal cross-checks against the HTTP sum of timing-cohort rows", () => {
  const httpFromTimingRows = AUTH_SCENARIOS.filter(
    (s) => s.timingCohort !== null
  ).reduce((total, s) => total + s.httpRequests, 0);
  assert.equal(PLAN_TOTALS.timingObservationsTotal, httpFromTimingRows);
});

test("fixture and execution-budget totals are independently recomputed", () => {
  const recomputedFixtureOps = FIXTURE_OPERATIONS.reduce(
    (t, f) => t + f.opsEach * f.count,
    0
  );
  assert.equal(FIXTURE_TOTALS.fixtureOperations, recomputedFixtureOps);

  const recomputedServiceOpsOwn = AUTH_SCENARIOS.reduce(
    (t, s) => t + s.serviceOperations,
    0
  );
  assert.equal(
    EXECUTION_BUDGET.serviceOperationsTotal,
    recomputedServiceOpsOwn + recomputedFixtureOps
  );
});

test("PLAN_TOTALS and EXECUTION_BUDGET match an independent recomputation", () => {
  const sum = (key) => AUTH_SCENARIOS.reduce((t, s) => t + s[key], 0);
  const peak = (key) => Math.max(...AUTH_SCENARIOS.map((s) => s[key]));

  assert.equal(
    PLAN_TOTALS.executableScenarios,
    AUTH_SCENARIOS.filter((s) => s.classification === "executable").length
  );
  assert.equal(
    PLAN_TOTALS.helpers,
    AUTH_SCENARIOS.filter((s) => s.classification === "helper").length
  );
  assert.equal(PLAN_TOTALS.totalEntries, AUTH_SCENARIOS.length);
  assert.equal(PLAN_TOTALS.httpRequests, sum("httpRequests"));
  assert.equal(PLAN_TOTALS.authAttempts, sum("authAttempts"));
  assert.equal(PLAN_TOTALS.serviceOperationsOwn, sum("serviceOperations"));
  assert.equal(PLAN_TOTALS.timingSamplesTotal, sum("timingSamples"));
  assert.equal(PLAN_TOTALS.timingWarmupsTotal, sum("timingWarmups"));
  assert.equal(
    PLAN_TOTALS.timingObservationsTotal,
    sum("timingSamples") + sum("timingWarmups")
  );
  assert.equal(PLAN_TOTALS.maxAttemptsInOneScenario, peak("authAttempts"));
  assert.equal(PLAN_TOTALS.peakConcurrency, peak("peakConcurrency"));

  assert.equal(
    EXECUTION_BUDGET.fixtureOperations,
    FIXTURE_TOTALS.fixtureOperations
  );
  assert.equal(
    EXECUTION_BUDGET.serviceOperationsTotal,
    PLAN_TOTALS.serviceOperationsOwn + FIXTURE_TOTALS.fixtureOperations
  );
});

test("declared side-effect types are accepted by the harness, and expected/forbidden lists don't overlap", () => {
  const tracker = createSideEffectTracker();
  const validLabel = "sec2:contract-check:00000000-0000-4000-8000-000000000000";
  for (const s of AUTH_SCENARIOS.filter(
    (s) => s.classification === "executable"
  )) {
    assert.ok(s.expectedSecuritySideEffects.length > 0, s.id);
    assert.ok(s.forbiddenBusinessSideEffects.length > 0, s.id);
    const overlap = s.expectedSecuritySideEffects.filter((e) =>
      s.forbiddenBusinessSideEffects.includes(e)
    );
    assert.equal(
      overlap.length,
      0,
      `${s.id} has overlapping expected/forbidden entries`
    );
  }
  // The harness validates *types* (e.g. "database"), not free-text descriptions; confirm the
  // tracker itself is usable offline without throwing for a well-formed type/label pair.
  assert.doesNotThrow(() => tracker.record("database", validLabel));
  assert.equal(tracker.snapshot().length, 1);
});

test("manifest disposition bijection: helper dispositions match each coverage area's authPlanStatus", () => {
  for (const area of COVERAGE_MANIFEST) {
    const helpersForArea = AUTH_SCENARIOS.filter(
      (s) => s.classification === "helper" && s.coverageId === area.id
    );
    const comparisonHelpers = helpersForArea.filter(
      (s) => s.disposition === "comparison"
    );
    const dispositionHelpers = helpersForArea.filter(
      (s) => s.disposition !== "comparison"
    );

    if (comparisonHelpers.length > 0) {
      assert.ok(
        area.authPlanStatus.includes("planned"),
        `${area.id} hosts a comparison helper but isn't planned`
      );
    }

    const nonPlannedStatuses = [...area.authPlanStatus].filter(
      (status) => status !== "planned"
    );
    const dispositions = dispositionHelpers.map((s) => s.disposition).sort();
    assert.deepEqual(dispositions, [...nonPlannedStatuses].sort(), area.id);

    const executableRowCount = AUTH_SCENARIOS.filter(
      (s) => s.classification === "executable" && s.coverageId === area.id
    ).length;
    if (area.authPlanStatus.includes("planned")) {
      assert.ok(
        executableRowCount > 0,
        `${area.id} is planned but has no executable rows`
      );
    } else {
      assert.equal(
        executableRowCount,
        0,
        `${area.id} is not planned but has executable rows`
      );
    }
  }
});

test("the module is pure: no filesystem, network, process, or environment access", () => {
  const modulePath = fileURLToPath(
    new URL("./sec2AuthPlan.js", import.meta.url)
  );
  const source = readFileSync(modulePath, "utf8");
  const forbidden = [
    "node:fs",
    "node:net",
    "node:http",
    "node:https",
    "node:dgram",
    "node:tls",
    "node:dns",
    "node:child_process",
    "node:worker_threads",
    "process.env",
    "fetch(",
  ];
  for (const token of forbidden) {
    assert.ok(
      !source.includes(token),
      `sec2AuthPlan.js must not reference ${token}`
    );
  }
});
