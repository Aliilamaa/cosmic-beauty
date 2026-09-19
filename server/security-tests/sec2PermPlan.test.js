import assert from "node:assert/strict";
import test from "node:test";

import { buildExecutionSchedule } from "./sec2AuthRunner.js";
import {
  EXECUTION_BUDGET,
  PERM_SCENARIOS,
  PERM_SETUP,
  PLAN_TOTALS,
  SETUP_TOTALS,
} from "./sec2PermPlan.js";
import { SCENARIO_EXECUTORS } from "./sec2PermScenarios.js";

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

test("Permissions costs are derived from declarative scenario and setup rows", () => {
  assert.deepEqual(PLAN_TOTALS, {
    executableScenarios: 16,
    helpers: 0,
    totalEntries: 16,
    httpRequests: sum(PERM_SCENARIOS, "httpRequests"),
    authAttempts: sum(PERM_SCENARIOS, "authAttempts"),
    serviceOperations: sum(PERM_SCENARIOS, "serviceOperations"),
  });
  assert.deepEqual(SETUP_TOTALS, {
    httpRequests: sum(PERM_SETUP, "httpRequests"),
    authAttempts: sum(PERM_SETUP, "authAttempts"),
    serviceOperations: sum(PERM_SETUP, "serviceOperations"),
  });
  assert.deepEqual(PLAN_TOTALS, {
    executableScenarios: 16,
    helpers: 0,
    totalEntries: 16,
    httpRequests: 69,
    authAttempts: 0,
    serviceOperations: 12,
  });
  assert.deepEqual(SETUP_TOTALS, {
    httpRequests: 11,
    authAttempts: 3,
    serviceOperations: 6,
  });
  assert.deepEqual(EXECUTION_BUDGET, {
    executableScenarios: 16,
    httpRequests: 80,
    authAttempts: 3,
    serviceOperations: 18,
  });
});

test("dependency schedule is complete, acyclic, and executor-exact", () => {
  const scheduled = buildExecutionSchedule(PERM_SCENARIOS);
  assert.equal(scheduled.length, 16);
  const positions = new Map(scheduled.map((row, index) => [row.id, index]));
  for (const row of scheduled) {
    for (const dependency of row.dependsOn)
      assert.ok(positions.get(dependency) < positions.get(row.id));
  }
  assert.deepEqual(
    new Set(Object.keys(SCENARIO_EXECUTORS)),
    new Set(PERM_SCENARIOS.map(({ id }) => id))
  );
});

test("all sixteen locked policy families remain represented", () => {
  const byId = new Map(PERM_SCENARIOS.map((row) => [row.id, row]));
  for (const id of [
    "staff-denied-admin-only-modules",
    "staff-denied-id-bearing-no-oracle",
    "staff-orders-read-allowed",
    "staff-orders-status-and-cancel-allowed",
    "staff-orders-payment-and-refund-denied",
    "staff-inventory-allowed",
    "staff-catalog-ordinary-allowed",
    "staff-catalog-image-management-allowed",
    "staff-catalog-structural-denied",
    "staff-catalog-permanent-deletion-denied",
    "notifications-own-row-access",
    "overview-role-projection",
    "unauthenticated-boundary-sweep",
    "csrf-and-origin-denied-mutations",
    "input-validation-f1-f2-live",
    "public-boundary-image-and-storefront",
  ])
    assert.ok(byId.has(id), id);

  assert.match(
    byId.get("staff-orders-read-allowed").purpose,
    /full approved customer PII/u
  );
  assert.match(
    byId.get("staff-orders-status-and-cancel-allowed").purpose,
    /cancel/u
  );
  assert.match(
    byId.get("staff-inventory-allowed").purpose,
    /quantity adjustment/u
  );
  assert.match(byId.get("staff-catalog-ordinary-allowed").purpose, /price/u);
  assert.match(
    byId.get("staff-catalog-image-management-allowed").purpose,
    /replaces/u
  );
  assert.match(
    byId.get("notifications-own-row-access").purpose,
    /own notification/u
  );
});
