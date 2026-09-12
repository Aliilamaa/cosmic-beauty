const policyBlocked = ({
  id,
  resourceAction,
  currentSourceBehavior,
  existingTestExpectation,
  documentationExpectation,
  securityRecommendation,
}) =>
  Object.freeze({
    id,
    resourceAction,
    currentSourceBehavior,
    ownerApprovedPolicy: null,
    runtimeObservation: null,
    finalExpectedBehavior: null,
    existingTestExpectation,
    documentationExpectation,
    securityRecommendation,
    ownerDecisionRequired: true,
    status: "policy-blocked",
  });

export const SEC2_LIMITS = Object.freeze({
  maxConcurrentHttpRequests: 12,
  maxAuthOrRecoveryAttemptsPerScenario: 12,
  maxAuthOrRecoveryAttemptsTotal: 96,
  maxConcurrentWebSocketConnections: 6,
  maxWebSocketConnectionsTotal: 24,
  timingWarmupsPerCohort: 2,
  timingSamplesPerCohort: 10,
  timingComparisonDurationMs: 60_000,
  timingTotalDurationMs: 120_000,
  requestTimeoutMs: 5_000,
  databaseConnectTimeoutMs: 10_000,
  databaseStatementTimeoutMs: 30_000,
  concurrencyBatchTimeoutMs: 30_000,
  sec2OfflineDurationMs: 60_000,
  sec2AuthLiveDurationMs: 480_000,
  sec2PermissionsLiveDurationMs: 600_000,
  sec2RealtimeLiveDurationMs: 300_000,
  sec2TotalDurationMs: 1_440_000,
});

export const PERMISSION_MANIFEST = Object.freeze([
  policyBlocked({
    id: "orders",
    resourceAction: "Orders: list and detail",
    currentSourceBehavior:
      "Admin and Staff; responses include customer/order data.",
    existingTestExpectation: "Focused order tests exercise both roles.",
    documentationExpectation:
      "README describes Orders as a shared area but is stale about implementation status.",
    securityRecommendation:
      "Staff sees only operational orders and fields required for fulfilment.",
  }),
  policyBlocked({
    id: "customer-information",
    resourceAction: "Customer information in order responses",
    currentSourceBehavior:
      "Admin and Staff receive name, phone, email, address, area, and notes.",
    existingTestExpectation:
      "Order response tests follow the current shared projection.",
    documentationExpectation:
      "No complete field-level Staff policy is documented.",
    securityRecommendation:
      "Minimize Staff fields; require owner approval for email, notes, and financial references.",
  }),
  policyBlocked({
    id: "fulfilment",
    resourceAction: "Order confirmation, dispatch, and delivery",
    currentSourceBehavior: "Admin and Staff may use the order-status route.",
    existingTestExpectation: "Order tests allow Staff status transitions.",
    documentationExpectation: "Route comments describe fulfilment as shared.",
    securityRecommendation:
      "Allow Staff operational fulfilment transitions only.",
  }),
  policyBlocked({
    id: "cancellation",
    resourceAction: "Order cancellation",
    currentSourceBehavior:
      "Admin and Staff may reach cancellation through the shared status route.",
    existingTestExpectation: "Current status tests reflect shared access.",
    documentationExpectation:
      "No owner-approved cancellation policy is recorded.",
    securityRecommendation:
      "Admin only until the owner explicitly delegates cancellation.",
  }),
  policyBlocked({
    id: "inventory",
    resourceAction: "Inventory read, history, adjustment, and threshold change",
    currentSourceBehavior: "Admin and Staff have read and mutation access.",
    existingTestExpectation: "Inventory tests follow the shared route guard.",
    documentationExpectation: "README states Inventory is shared.",
    securityRecommendation: "Staff read/history; Admin mutation by default.",
  }),
  policyBlocked({
    id: "catalog",
    resourceAction: "Catalog, taxonomy, and ordinary product changes",
    currentSourceBehavior:
      "Admin and Staff can perform most create, update, archive, and reactivation actions.",
    existingTestExpectation: "Catalog tests generally follow the shared guard.",
    documentationExpectation: "README states Categories and Brands are shared.",
    securityRecommendation: "Staff read; Admin mutation by default.",
  }),
  policyBlocked({
    id: "image-management",
    resourceAction: "Product, brand, category, and content image management",
    currentSourceBehavior:
      "Catalog images are shared; content images are Admin only.",
    existingTestExpectation: "Feature tests follow their current route guards.",
    documentationExpectation:
      "No unified Staff image-management policy is documented.",
    securityRecommendation: "Admin only by default.",
  }),
  policyBlocked({
    id: "permanent-deletion",
    resourceAction: "Permanent catalog deletion",
    currentSourceBehavior:
      "Admin only on routes with permanent delete semantics.",
    existingTestExpectation: "Deletion tests expect Admin authorization.",
    documentationExpectation:
      "No complete owner-approved deletion policy is recorded.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "structural-product-changes",
    resourceAction: "SKU, sellable mode, options, variants, and remove-all",
    currentSourceBehavior:
      "Mixed: selected destructive/structural actions are Admin only; other variant/configuration changes are shared.",
    existingTestExpectation: "Catalog tests mirror the mixed route guards.",
    documentationExpectation:
      "No owner-approved structural-change boundary is documented.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "payment-marking",
    resourceAction: "Mark order payment",
    currentSourceBehavior: "Admin only.",
    existingTestExpectation: "Order authorization tests deny Staff.",
    documentationExpectation: "No owner-approved finance matrix is recorded.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "refunds",
    resourceAction: "Refund order payment",
    currentSourceBehavior: "Admin only.",
    existingTestExpectation: "Order authorization tests deny Staff.",
    documentationExpectation: "No owner-approved finance matrix is recorded.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "transactions",
    resourceAction: "Transaction ledger reads",
    currentSourceBehavior: "Admin only.",
    existingTestExpectation: "Transaction tests expect Admin-only reads.",
    documentationExpectation:
      "README incorrectly calls Transactions a placeholder.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "revenue",
    resourceAction: "Revenue reporting",
    currentSourceBehavior: "Admin only.",
    existingTestExpectation: "Revenue tests expect Admin-only reads.",
    documentationExpectation: "README incorrectly calls Revenue a placeholder.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "users",
    resourceAction:
      "User creation, identity, role, reset, activation, and deactivation",
    currentSourceBehavior: "Admin only; normal creation is limited to Staff.",
    existingTestExpectation: "Admin-user tests expect Admin authorization.",
    documentationExpectation: "README describes Users as Admin only.",
    securityRecommendation:
      "Admin only; retain the separate first-Admin operational path.",
  }),
  policyBlocked({
    id: "store-details",
    resourceAction: "Store details read and update",
    currentSourceBehavior: "Admin only.",
    existingTestExpectation: "Store Details tests expect Admin authorization.",
    documentationExpectation: "Store Details is documented Admin-only.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "website-content",
    resourceAction: "Website content and policy publication",
    currentSourceBehavior: "Admin only.",
    existingTestExpectation: "Content tests expect Admin authorization.",
    documentationExpectation:
      "README incorrectly calls Website Content a placeholder.",
    securityRecommendation: "Admin only.",
  }),
  policyBlocked({
    id: "notifications",
    resourceAction: "Notification read-state and dismissal",
    currentSourceBehavior:
      "Admin and Staff may act only on their own notifications; there is no client create route.",
    existingTestExpectation: "Notification tests follow owner-scoped access.",
    documentationExpectation:
      "Route comments describe a shared, owner-scoped bell.",
    securityRecommendation:
      "Keep own-notification access only and forbid client creation.",
  }),
  policyBlocked({
    id: "websockets",
    resourceAction: "Authenticated WebSocket connection and events",
    currentSourceBehavior:
      "Admin and Staff may connect; event visibility is role-filtered by the publisher.",
    existingTestExpectation: "WebSocket tests follow current role filtering.",
    documentationExpectation:
      "No complete owner-approved event matrix is documented.",
    securityRecommendation:
      "Match every event to the approved REST permission and data projection.",
  }),
]);

export const COVERAGE_MANIFEST = Object.freeze(
  [
    ["login-enumeration-and-timing", ["planned"]],
    ["password-validation-and-expensive-input", ["planned"]],
    ["login-spraying-lockout-and-recovery-abuse", ["planned"]],
    ["session-lifecycle-and-concurrency", ["planned"]],
    ["inactive-users-and-reset-revocation", ["planned"]],
    ["recovery-token-lifecycle-and-url-construction", ["planned"]],
    ["csrf-origin-referer-samesite-and-cors", ["planned"]],
    ["cookie-security-and-production-behavior", ["planned"]],
    ["direct-api-access", ["planned"]],
    ["horizontal-and-vertical-authorization", ["deferred-permissions"]],
    ["method-parameter-and-mass-assignment-bypass", ["deferred-permissions"]],
    [
      "admin-staff-rest-and-websocket-permissions",
      ["deferred-permissions", "deferred-realtime"],
    ],
    ["first-admin-bootstrap-recovery-and-races", ["deferred-sec2-svc1"]],
    ["caching-leakage-and-security-auditing", ["planned"]],
    ["privileged-user-mfa-owner-decision", ["owner-decision"]],
    ["proxy-and-client-ip-deployment-decision", ["deployment-decision"]],
  ].map(([id, authPlanStatus]) =>
    Object.freeze({
      id,
      status: "source-reviewed",
      authPlanStatus: Object.freeze(authPlanStatus),
    })
  )
);
