/* SEC2-PERM — offline Admin/Staff permission-matrix scenario contract.
 *
 * Pure declarative data, mirroring sec2AuthPlan.js's shape (scenario()/
 * helper()/fixture() builders, PLAN_TOTALS, EXECUTION_BUDGET). No request is
 * issued, no handle is opened, no database, filesystem, or network is
 * touched by importing this module. All totals below are reduction-derived
 * from PERM_SCENARIOS and PERM_SETUP -- never hand-maintained literals.
 *
 * This is a genuinely separate cost contract from sec2AuthPlan.js: C2B
 * proved login/recovery/session mechanics already, so nothing here re-tests
 * login itself. Every scenario below drives already-authenticated Admin and
 * Staff sessions (created once, in the runner's own SESSION_ESTABLISHMENT
 * phase) against the owner-approved Staff/Admin matrix from the task brief.
 */

const scenario = ({
  id,
  coverageId,
  dependsOn = [],
  purpose,
  httpRequests,
  authAttempts = 0,
  serviceOperations,
  expectedSecuritySideEffects,
  forbiddenBusinessSideEffects,
}) =>
  Object.freeze({
    id,
    classification: "executable",
    coverageId,
    dependsOn: Object.freeze([...dependsOn]),
    purpose,
    httpRequests,
    authAttempts,
    serviceOperations,
    expectedSecuritySideEffects: Object.freeze([
      ...expectedSecuritySideEffects,
    ]),
    forbiddenBusinessSideEffects: Object.freeze([
      ...forbiddenBusinessSideEffects,
    ]),
  });

const fixture = (id, usedBy) =>
  Object.freeze({ id, usedBy: Object.freeze([...usedBy]) });

const setup = (
  id,
  { httpRequests = 0, authAttempts = 0, serviceOperations = 0 }
) => Object.freeze({ id, httpRequests, authAttempts, serviceOperations });

export const PERM_SETUP = Object.freeze([
  setup("admin-login", { httpRequests: 1, authAttempts: 1 }),
  setup("staff-a-login", { httpRequests: 1, authAttempts: 1 }),
  setup("staff-b-login", { httpRequests: 1, authAttempts: 1 }),
  setup("identity-fixture-inserts", { serviceOperations: 3 }),
  setup("notification-fixture-inserts", { serviceOperations: 3 }),
  setup("checkout-store-details", { httpRequests: 1 }),
  setup("checkout-category", { httpRequests: 1 }),
  setup("checkout-brand", { httpRequests: 1 }),
  setup("checkout-product", { httpRequests: 1 }),
  setup("checkout-product-image", { httpRequests: 1 }),
  setup("checkout-product-activation", { httpRequests: 1 }),
  setup("checkout-inventory-adjustment", { httpRequests: 1 }),
  setup("checkout-order-a", { httpRequests: 1, serviceOperations: 1 }),
  setup("checkout-order-b", { httpRequests: 1, serviceOperations: 1 }),
]);

export const PERM_FIXTURES = Object.freeze([
  fixture("perm-admin-user", ["*"]),
  fixture("perm-staff-user", ["*"]),
  fixture("perm-staff-b-user", ["notifications-own-row-access"]),
  fixture("perm-order-a", [
    "staff-denied-id-bearing-no-oracle",
    "staff-orders-read-allowed",
    "staff-orders-status-and-cancel-allowed",
    "staff-orders-payment-and-refund-denied",
  ]),
  fixture("perm-order-b", ["staff-orders-status-and-cancel-allowed"]),
  fixture("perm-notification-admin", ["notifications-own-row-access"]),
  fixture("perm-notification-staff", ["notifications-own-row-access"]),
  fixture("perm-notification-staff-b", ["notifications-own-row-access"]),
]);

export const PERM_SCENARIOS = Object.freeze([
  scenario({
    id: "staff-denied-admin-only-modules",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    purpose:
      "Staff is rejected on every Admin-only module read: Transactions, Revenue, Users, Store Details, Website Content.",
    httpRequests: 5,
    serviceOperations: 0,
    expectedSecuritySideEffects: ["403 FORBIDDEN for each of the five reads"],
    forbiddenBusinessSideEffects: [
      "any audit_events row attributable to a Staff actor for these actions",
    ],
  }),
  scenario({
    id: "staff-denied-id-bearing-no-oracle",
    coverageId: "horizontal-and-vertical-authorization",
    dependsOn: [],
    purpose:
      "Staff against a real Admin-only resource id and a nonexistent one receive the identical 403 -- proving authorizeRoles runs before existence is ever checked, so there is no 403-vs-404 oracle across the role boundary.",
    httpRequests: 4,
    serviceOperations: 2,
    expectedSecuritySideEffects: [
      "identical status/code for real and nonexistent ids on both the Users and Orders-payment families",
    ],
    forbiddenBusinessSideEffects: [
      "the target admin_users row changed",
      "the target order's payment_status or status changed",
    ],
  }),
  scenario({
    id: "staff-orders-read-allowed",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    purpose:
      "Staff can list and read Order detail, receiving the full approved customer PII projection (name, phone, email, address, area, notes).",
    httpRequests: 2,
    serviceOperations: 0,
    expectedSecuritySideEffects: ["200 for both reads"],
    forbiddenBusinessSideEffects: ["any field minimized out of the response"],
  }),
  scenario({
    id: "staff-orders-status-and-cancel-allowed",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    dependsOn: [],
    purpose:
      "Staff drives a normal fulfilment status transition on one Order and a full confirm-then-cancel path on a second Order, both through the shared status route.",
    httpRequests: 3,
    serviceOperations: 0,
    expectedSecuritySideEffects: ["200 for every transition"],
    forbiddenBusinessSideEffects: [],
  }),
  scenario({
    id: "staff-orders-payment-and-refund-denied",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    dependsOn: ["staff-orders-status-and-cancel-allowed"],
    purpose:
      "Staff is rejected marking payment and issuing a refund on an Order, and neither its payment_status nor status column moves.",
    httpRequests: 2,
    serviceOperations: 2,
    expectedSecuritySideEffects: ["403 FORBIDDEN for both"],
    forbiddenBusinessSideEffects: [
      "order payment_status changed",
      "order status changed",
      "any transaction ledger row created",
    ],
  }),
  scenario({
    id: "staff-inventory-allowed",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    dependsOn: ["staff-catalog-ordinary-allowed"],
    purpose:
      "Staff reads inventory list/history and performs a quantity adjustment and a low-stock threshold change on the fixture product.",
    httpRequests: 4,
    serviceOperations: 0,
    expectedSecuritySideEffects: ["200 for all four operations"],
    forbiddenBusinessSideEffects: [],
  }),
  scenario({
    id: "staff-catalog-ordinary-allowed",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    purpose:
      "Staff performs the ordinary catalog lifecycle: create Category, create Brand, create a simple Product, change its price, archive it, reactivate it.",
    httpRequests: 6,
    serviceOperations: 0,
    expectedSecuritySideEffects: ["200 for every step"],
    forbiddenBusinessSideEffects: [],
  }),
  scenario({
    id: "staff-catalog-image-management-allowed",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    dependsOn: ["staff-catalog-ordinary-allowed"],
    purpose:
      "Staff uploads, replaces, and removes a Product image on the fixture Product.",
    httpRequests: 3,
    serviceOperations: 0,
    expectedSecuritySideEffects: ["200 for all three image operations"],
    forbiddenBusinessSideEffects: [],
  }),
  scenario({
    id: "staff-catalog-structural-denied",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    dependsOn: ["staff-catalog-ordinary-allowed"],
    purpose:
      "Staff is rejected on every structural/SKU/variant operation reserved for Admin: updateVariantSku, convertSellableMode, deleteOptionType, deleteOptionValue, deleteVariant, removeAllVariants.",
    httpRequests: 6,
    serviceOperations: 2,
    expectedSecuritySideEffects: ["403 FORBIDDEN for all six"],
    forbiddenBusinessSideEffects: [
      "the fixture Product's version column moved",
    ],
  }),
  scenario({
    id: "staff-catalog-permanent-deletion-denied",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    dependsOn: ["staff-catalog-ordinary-allowed"],
    purpose:
      "Staff is rejected permanently deleting the fixture Category, Brand, and Product.",
    httpRequests: 3,
    serviceOperations: 2,
    expectedSecuritySideEffects: ["403 FORBIDDEN for all three deletes"],
    forbiddenBusinessSideEffects: [
      "the Category, Brand, or Product row was removed",
    ],
  }),
  scenario({
    id: "notifications-own-row-access",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    purpose:
      "Admin and Staff can each mark their own notification read; Staff-A cannot mutate Staff-B's notification, and receives own-row NOT_FOUND semantics rather than a 403.",
    httpRequests: 3,
    serviceOperations: 2,
    expectedSecuritySideEffects: [
      "200 for both own-row mutations",
      "404 NOT_FOUND (not 403) for the cross-Staff attempt",
    ],
    forbiddenBusinessSideEffects: ["Staff-B's notification read_at changed"],
  }),
  scenario({
    id: "overview-role-projection",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    purpose:
      "Admin's Overview response includes the Admin-only financial projection (revenue, pendingCod.amountCents); Staff's response omits both keys entirely, not just nulls them.",
    httpRequests: 2,
    serviceOperations: 0,
    expectedSecuritySideEffects: [
      "revenue key present for Admin, absent for Staff",
      "pendingCod.amountCents key present for Admin, absent for Staff",
    ],
    forbiddenBusinessSideEffects: [],
  }),
  scenario({
    id: "unauthenticated-boundary-sweep",
    coverageId: "direct-api-access",
    purpose:
      "An unauthenticated client is rejected across representative router families, and a fabricated session cookie is rejected the same way.",
    httpRequests: 11,
    serviceOperations: 0,
    expectedSecuritySideEffects: ["401 AUTHENTICATION_REQUIRED throughout"],
    forbiddenBusinessSideEffects: [],
  }),
  scenario({
    id: "csrf-and-origin-denied-mutations",
    coverageId: "csrf-origin-referer-samesite-and-cors",
    dependsOn: ["staff-catalog-ordinary-allowed"],
    purpose:
      "An authenticated Staff mutation is rejected on an untrusted Origin and on a missing/invalid CSRF token, with zero business mutation in either case.",
    httpRequests: 3,
    serviceOperations: 2,
    expectedSecuritySideEffects: [
      "403 UNTRUSTED_ORIGIN",
      "403 INVALID_CSRF_TOKEN (missing and invalid)",
    ],
    forbiddenBusinessSideEffects: ["inventory on_hand_quantity changed"],
  }),
  scenario({
    id: "input-validation-f1-f2-live",
    coverageId: "method-parameter-and-mass-assignment-bypass",
    purpose:
      "Exercises the F-1 and F-2 fixes live: a duplicated status/paymentStatus Order query param returns a controlled 400, a malformed admin-user id returns a controlled 404, and catalog's existing 422 convention for a malformed id is unchanged.",
    httpRequests: 4,
    serviceOperations: 0,
    expectedSecuritySideEffects: [
      "400 INVALID_ORDER_QUERY for duplicated status",
      "400 INVALID_ORDER_QUERY for duplicated paymentStatus",
      "404 USER_NOT_FOUND for a malformed admin-user id",
      "422 for a malformed catalog Product id (unchanged convention)",
    ],
    forbiddenBusinessSideEffects: [],
  }),
  scenario({
    id: "public-boundary-image-and-storefront",
    coverageId: "direct-api-access",
    dependsOn: ["staff-catalog-image-management-allowed"],
    purpose:
      "An archived Product's image is unreachable through the public storefront path but still reachable through the Admin-only path; a couple of public storefront routes stay reachable unauthenticated; track-order keeps its current dual-fact-required, generic-failure behavior.",
    httpRequests: 8,
    serviceOperations: 0,
    expectedSecuritySideEffects: [
      "404 on the public image path once archived",
      "200 on the Admin image-read path for the same image",
      "200 on two representative public storefront routes",
      "404 ORDER_NOT_FOUND on a track-order lookup with a mismatched fact",
    ],
    forbiddenBusinessSideEffects: [],
  }),
]);

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const byClassification = (value) =>
  PERM_SCENARIOS.filter((s) => s.classification === value).length;

export const PLAN_TOTALS = Object.freeze({
  executableScenarios: byClassification("executable"),
  helpers: 0,
  totalEntries: PERM_SCENARIOS.length,
  httpRequests: sum(PERM_SCENARIOS, "httpRequests"),
  authAttempts: sum(PERM_SCENARIOS, "authAttempts"),
  serviceOperations: sum(PERM_SCENARIOS, "serviceOperations"),
});

export const SETUP_TOTALS = Object.freeze({
  httpRequests: sum(PERM_SETUP, "httpRequests"),
  authAttempts: sum(PERM_SETUP, "authAttempts"),
  serviceOperations: sum(PERM_SETUP, "serviceOperations"),
});

export const EXECUTION_BUDGET = Object.freeze({
  executableScenarios: PLAN_TOTALS.executableScenarios,
  httpRequests: PLAN_TOTALS.httpRequests + SETUP_TOTALS.httpRequests,
  authAttempts: PLAN_TOTALS.authAttempts + SETUP_TOTALS.authAttempts,
  serviceOperations:
    PLAN_TOTALS.serviceOperations + SETUP_TOTALS.serviceOperations,
});

// Fast-track closure deliberately executes only this row, not the legacy matrix.
export const PERM_SMOKE_SCENARIOS = Object.freeze([
  scenario({
    id: "critical-permissions-smoke",
    coverageId: "representative-critical-permissions",
    purpose:
      "One representative smoke using the existing authenticated fixtures.",
    httpRequests: 9,
    serviceOperations: 2,
    expectedSecuritySideEffects: [
      "Staff confirms one Order; Admin deactivates Staff-B",
    ],
    forbiddenBusinessSideEffects: ["Denied requests change no business state"],
  }),
]);
export const SMOKE_PLAN_TOTALS = Object.freeze({
  executableScenarios: PERM_SMOKE_SCENARIOS.length,
  helpers: 0,
  totalEntries: PERM_SMOKE_SCENARIOS.length,
  httpRequests: sum(PERM_SMOKE_SCENARIOS, "httpRequests"),
  authAttempts: sum(PERM_SMOKE_SCENARIOS, "authAttempts"),
  serviceOperations: sum(PERM_SMOKE_SCENARIOS, "serviceOperations"),
});
export const SMOKE_EXECUTION_BUDGET = Object.freeze({
  executableScenarios: SMOKE_PLAN_TOTALS.executableScenarios,
  httpRequests: SMOKE_PLAN_TOTALS.httpRequests + SETUP_TOTALS.httpRequests,
  authAttempts: SMOKE_PLAN_TOTALS.authAttempts + SETUP_TOTALS.authAttempts,
  serviceOperations:
    SMOKE_PLAN_TOTALS.serviceOperations + SETUP_TOTALS.serviceOperations,
});
