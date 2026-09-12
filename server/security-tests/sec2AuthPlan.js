/* SEC2-C1 — offline authentication/recovery scenario contract.
 *
 * Pure declarative data. No request is issued, no handle is opened, no
 * database, filesystem, or network is touched by importing this module.
 * All totals below are reduction-derived from AUTH_SCENARIOS and
 * FIXTURE_OPERATIONS — never hand-maintained literals.
 */

const scenario = ({
  id,
  coverageId,
  dependsOn = [],
  reusesArtifacts = [],
  fixtureIds = [],
  noFixtureByDesign = false,
  executionPhase = "standard",
  purpose,
  httpRequests,
  authAttempts,
  serviceOperations,
  timingCohort = null,
  timingSamples = 0,
  timingWarmups = 0,
  peakConcurrency,
  expectedSecuritySideEffects,
  forbiddenBusinessSideEffects,
}) =>
  Object.freeze({
    id,
    classification: "executable",
    disposition: null,
    postProcessing: null,
    coverageId,
    dependsOn: Object.freeze([...dependsOn]),
    reusesArtifacts: Object.freeze([...reusesArtifacts]),
    fixtureIds: Object.freeze([...fixtureIds]),
    noFixtureByDesign,
    executionPhase,
    purpose,
    httpRequests,
    authAttempts,
    serviceOperations,
    timingCohort,
    timingSamples,
    timingWarmups,
    peakConcurrency,
    expectedSecuritySideEffects: Object.freeze([
      ...expectedSecuritySideEffects,
    ]),
    forbiddenBusinessSideEffects: Object.freeze([
      ...forbiddenBusinessSideEffects,
    ]),
  });

const helper = ({
  id,
  coverageId,
  disposition,
  dependsOn = [],
  reusesArtifacts = [],
  postProcessing = null,
  purpose,
}) =>
  Object.freeze({
    id,
    classification: "helper",
    disposition,
    postProcessing,
    coverageId,
    dependsOn: Object.freeze([...dependsOn]),
    reusesArtifacts: Object.freeze([...reusesArtifacts]),
    fixtureIds: Object.freeze([]),
    noFixtureByDesign: true,
    executionPhase: "standard",
    purpose,
    httpRequests: 0,
    authAttempts: 0,
    serviceOperations: 0,
    timingCohort: null,
    timingSamples: 0,
    timingWarmups: 0,
    peakConcurrency: 0,
    expectedSecuritySideEffects: Object.freeze([]),
    forbiddenBusinessSideEffects: Object.freeze([]),
  });

const TIMING_KNOWN_USER_IDS = Object.freeze(
  Array.from(
    { length: 12 },
    (_, i) => `timing-known-user-${String(i + 1).padStart(2, "0")}`
  )
);

export const AUTH_SCENARIOS = Object.freeze([
  scenario({
    id: "login-response-uniformity",
    coverageId: "login-enumeration-and-timing",
    fixtureIds: ["comparator-active-user", "inactive-user"],
    purpose:
      "Prove unknown-user, known-user-wrong-password, and inactive-user login attempts produce indistinguishable status, body, and header shape.",
    httpRequests: 3,
    authAttempts: 3,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "auth_rate_limits counter rows recorded for all three identifiers (username_source scope)",
      "recordFailure invoked uniformly for all three, including the guaranteed-absent username",
    ],
    forbiddenBusinessSideEffects: [
      "any session cookie issued",
      "any status/body/header difference distinguishing the three cases",
    ],
  }),
  scenario({
    id: "timing-cohort-unknown-username",
    coverageId: "login-enumeration-and-timing",
    noFixtureByDesign: true,
    purpose:
      "Measure login response timing against 12 distinct guaranteed-absent usernames, for comparison against the known-username cohort.",
    httpRequests: 12,
    authAttempts: 12,
    serviceOperations: 0,
    timingCohort: "unknown-username",
    timingSamples: 10,
    timingWarmups: 2,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "one auth_rate_limits counter row per absent identifier, at count 1",
      "dummy-hash timing-equalization path exercised for every request",
    ],
    forbiddenBusinessSideEffects: [
      "any session issued",
      "username_source or username lockout tripped (12 distinct identifiers, well under threshold 5 per identifier)",
    ],
  }),
  scenario({
    id: "timing-cohort-known-username-bad-password",
    coverageId: "login-enumeration-and-timing",
    fixtureIds: [...TIMING_KNOWN_USER_IDS],
    purpose:
      "Measure login response timing against 12 distinct seeded active users with a wrong password, for comparison against the unknown-username cohort.",
    httpRequests: 12,
    authAttempts: 12,
    serviceOperations: 0,
    timingCohort: "known-username",
    timingSamples: 10,
    timingWarmups: 2,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "one counter row per seeded user, at count 1",
      "real bcrypt comparison performed (cost 12) for every request",
    ],
    forbiddenBusinessSideEffects: [
      "any session issued",
      "lockout tripped on any of the 12 accounts",
    ],
  }),
  scenario({
    id: "password-length-and-bcrypt-bound",
    coverageId: "password-validation-and-expensive-input",
    noFixtureByDesign: true,
    purpose:
      "Confirm an oversized/multi-byte password and an oversized JSON body are rejected within a bounded cost, never reaching an unbounded hash operation.",
    httpRequests: 3,
    authAttempts: 3,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "bounded rejection response for all three inputs",
      "no unbounded CPU or time spent hashing",
    ],
    forbiddenBusinessSideEffects: [
      "any session issued",
      "process stall or unbounded memory growth",
    ],
  }),
  scenario({
    id: "lockout-username-source-threshold",
    coverageId: "login-spraying-lockout-and-recovery-abuse",
    fixtureIds: ["lockout-source-threshold-user"],
    purpose:
      "Prove 5 failures from one source lock the username_source scope, and that the 6th request is blocked even with the correct password.",
    httpRequests: 6,
    authAttempts: 6,
    serviceOperations: 1,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "auth_rate_limits blocked_until set for the username_source pair",
      "correct-password request rejected while locked",
    ],
    forbiddenBusinessSideEffects: [
      "session issued during lockout",
      "global username scope incorrectly cleared",
    ],
  }),
  scenario({
    id: "lockout-username-global-threshold",
    coverageId: "login-spraying-lockout-and-recovery-abuse",
    noFixtureByDesign: true,
    purpose:
      "Prove the bare-username scope (threshold 10, spanning all sources) locks independently of the per-source scope, via direct limiter simulation across 10 distinct simulated sources.",
    httpRequests: 0,
    authAttempts: 11,
    serviceOperations: 21,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "global blocked_until set after the 10th simulated failure",
      "each per-source pair counter remains at 1, unaffected",
    ],
    forbiddenBusinessSideEffects: [
      "any HTTP traffic",
      "any business-table row created",
    ],
  }),
  scenario({
    id: "lockout-clear-pair-on-success",
    coverageId: "login-spraying-lockout-and-recovery-abuse",
    fixtureIds: ["lockout-clear-pair-user"],
    purpose:
      "Prove a successful login clears only the username_source pair counter, not the global username counter.",
    httpRequests: 1,
    authAttempts: 5,
    serviceOperations: 10,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "pair counter cleared to 0 after success",
      "global counter retained at its pre-success value",
      "session issued on success",
    ],
    forbiddenBusinessSideEffects: [
      "global counter cleared by a pair-scoped success",
    ],
  }),
  scenario({
    id: "recovery-email-source-threshold",
    coverageId: "login-spraying-lockout-and-recovery-abuse",
    fixtureIds: ["recovery-source-threshold-user"],
    purpose:
      "Prove 3 forgot-password submissions from one source reach the email_source threshold and the 4th is blocked, while the 3 allowed submissions enqueue real encrypted email rows.",
    httpRequests: 4,
    authAttempts: 4,
    serviceOperations: 2,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "blocked 4th submission",
      "generic 202 on all four",
      "exactly 3 email_deliveries rows enqueued for this user, none for the blocked 4th",
    ],
    forbiddenBusinessSideEffects: [
      "4th submission enqueuing an email",
      "existence disclosure via response shape",
    ],
  }),
  scenario({
    id: "recovery-email-wide-threshold",
    coverageId: "login-spraying-lockout-and-recovery-abuse",
    noFixtureByDesign: true,
    purpose:
      "Prove the email-wide scope (threshold 5, spanning all sources) locks independently of the per-source scope, via direct limiter simulation across 5 distinct simulated sources.",
    httpRequests: 0,
    authAttempts: 6,
    serviceOperations: 11,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "email-wide blocked_until set after the 5th simulated submission",
    ],
    forbiddenBusinessSideEffects: ["HTTP traffic", "any email enqueued"],
  }),
  scenario({
    id: "recovery-response-uniformity",
    coverageId: "login-spraying-lockout-and-recovery-abuse",
    fixtureIds: ["recovery-target-user-uniformity"],
    purpose:
      "Prove existent, absent, and syntactically invalid email addresses all receive the identical generic 202 response.",
    httpRequests: 3,
    authAttempts: 3,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "identical status/body/headers for all three branches",
      "counter rows recorded for all three",
    ],
    forbiddenBusinessSideEffects: [
      "existence disclosure via status, body, or header",
    ],
  }),
  scenario({
    id: "session-no-concurrent-cap",
    coverageId: "session-lifecycle-and-concurrency",
    fixtureIds: ["session-lifecycle-user"],
    purpose:
      "Prove logging in twice as the same user creates two independent live sessions, since there is no per-user concurrent-session cap.",
    httpRequests: 4,
    authAttempts: 2,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "two live admin_sessions rows, both authorized",
      "a CSRF token issued per session",
    ],
    forbiddenBusinessSideEffects: [
      "either session silently revoked by the other's login",
    ],
  }),
  scenario({
    id: "session-logout-scope",
    coverageId: "session-lifecycle-and-concurrency",
    dependsOn: ["session-no-concurrent-cap"],
    reusesArtifacts: [
      "session A and session B cookies from session-no-concurrent-cap",
    ],
    purpose:
      "Prove logging out session A revokes only A, leaving session B valid.",
    httpRequests: 3,
    authAttempts: 0,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "session A revoked_at/revoked_reason='logout' set",
      "session A read returns 401",
      "session B read still succeeds",
    ],
    forbiddenBusinessSideEffects: ["session B revoked"],
  }),
  scenario({
    id: "session-revocation-and-ttl-reads",
    coverageId: "session-lifecycle-and-concurrency",
    dependsOn: ["session-no-concurrent-cap", "session-logout-scope"],
    reusesArtifacts: [
      "revoked session A state from session-logout-scope",
      "live session B state from session-no-concurrent-cap",
    ],
    purpose:
      "Directly confirm revocation columns on session A and the 8h session TTL configuration.",
    httpRequests: 0,
    authAttempts: 0,
    serviceOperations: 3,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "recorded evidence of revoked_at/revoked_reason on A",
      "recorded evidence of B's continued validity",
      "recorded TTL configuration value",
    ],
    forbiddenBusinessSideEffects: [
      "any mutation performed by this read-only row",
    ],
  }),
  scenario({
    id: "session-concurrent-authenticated-requests",
    coverageId: "session-lifecycle-and-concurrency",
    fixtureIds: ["concurrent-reads-user"],
    purpose:
      "Prove 12 concurrent authenticated requests on one session all succeed without corruption, and that last_seen_at advances from a captured baseline.",
    httpRequests: 13,
    authAttempts: 1,
    serviceOperations: 2,
    peakConcurrency: 12,
    expectedSecuritySideEffects: [
      "all 12 concurrent reads succeed",
      "last_seen_at advances between the baseline read (immediately after login) and the post-burst read",
    ],
    forbiddenBusinessSideEffects: [
      "duplicate session rows created by concurrent access",
      "any business-table write",
    ],
  }),
  scenario({
    id: "inactive-user-login-denied",
    coverageId: "inactive-users-and-reset-revocation",
    fixtureIds: ["inactive-user"],
    purpose:
      "Prove an inactive user's login is denied with the same generic failure as a wrong password, while recordFailure still runs.",
    httpRequests: 1,
    authAttempts: 1,
    serviceOperations: 1,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "counter row recorded for the inactive user",
      "generic denial response",
    ],
    forbiddenBusinessSideEffects: [
      "session issued",
      "response distinguishing inactive-user denial from wrong-password denial",
    ],
  }),
  scenario({
    id: "password-reset-revokes-all-sessions",
    coverageId: "inactive-users-and-reset-revocation",
    fixtureIds: ["reset-flow-user"],
    purpose:
      "Prove a real password reset revokes every session belonging to that user, and that the new password subsequently works.",
    httpRequests: 7,
    authAttempts: 5,
    serviceOperations: 3,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "both pre-existing sessions revoked",
      "reset token consumed",
      "a fresh login with the new password succeeds",
    ],
    forbiddenBusinessSideEffects: [
      "any other user's sessions revoked",
      "raw token logged or persisted in clear",
    ],
  }),
  scenario({
    id: "recovery-token-issuance-and-encrypted-queue",
    coverageId: "recovery-token-lifecycle-and-url-construction",
    fixtureIds: ["recovery-target-user-issuance"],
    purpose:
      "Prove one forgot-password submission produces a hashed token row and one encrypted email_deliveries row, using the real emailDeliveryService with only the final provider faked.",
    httpRequests: 1,
    authAttempts: 1,
    serviceOperations: 3,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "token stored hashed, never plaintext",
      "payload ciphertext at rest in email_deliveries",
      "zero leases by the worker (worker never starts)",
    ],
    forbiddenBusinessSideEffects: [
      "plaintext token at rest",
      "a real outbound send",
      "the email worker starting",
    ],
  }),
  scenario({
    id: "recovery-token-single-use-consumption",
    coverageId: "recovery-token-lifecycle-and-url-construction",
    fixtureIds: ["recovery-target-user-single-use"],
    purpose:
      "Prove a reset token can be consumed exactly once; a second attempt to reuse it is rejected.",
    httpRequests: 3,
    authAttempts: 3,
    serviceOperations: 2,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "first reset consumes the token and changes the password",
      "second reset with the same token rejected",
    ],
    forbiddenBusinessSideEffects: [
      "password changed twice",
      "second reset succeeding",
    ],
  }),
  scenario({
    id: "recovery-token-supersession",
    coverageId: "recovery-token-lifecycle-and-url-construction",
    fixtureIds: ["recovery-target-user-supersession"],
    purpose:
      "Prove a second forgot-password request supersedes the first token, and that only the newest token remains usable.",
    httpRequests: 4,
    authAttempts: 4,
    serviceOperations: 4,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "superseded (first) token rejected on use",
      "newest token accepted and marked consumed on use",
    ],
    forbiddenBusinessSideEffects: ["the superseded token succeeding"],
  }),
  scenario({
    id: "recovery-token-expiry-and-url-construction",
    coverageId: "recovery-token-lifecycle-and-url-construction",
    fixtureIds: ["recovery-target-user-expiry"],
    purpose:
      "Prove the queued recovery action URL is built from server configuration (not a spoofed Host header), and that the stored token's expires_at - created_at matches authConfig.passwordTokenTtlMilliseconds via a direct admin_password_tokens read (within a +/-5s tolerance).",
    httpRequests: 1,
    authAttempts: 1,
    serviceOperations: 3,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "queued action URL host/path sourced from configuration",
      "admin_password_tokens.expires_at - created_at equals authConfig.passwordTokenTtlMilliseconds within +/-5s",
    ],
    forbiddenBusinessSideEffects: [
      "attacker-controlled host reflected into the action URL",
      "the decrypted URL written to any log",
      "the raw token written to any log or persisted in clear",
    ],
  }),
  scenario({
    id: "setup-password-token-path",
    coverageId: "recovery-token-lifecycle-and-url-construction",
    fixtureIds: ["setup-pending-user"],
    purpose:
      "Prove the first-time setup-password flow consumes its token through the same consumePasswordToken path as reset, and cannot be reused as a reset token.",
    httpRequests: 1,
    authAttempts: 1,
    serviceOperations: 1,
    peakConcurrency: 1,
    expectedSecuritySideEffects: ["setup token consumed", "password set"],
    forbiddenBusinessSideEffects: [
      "setup token reusable as a password-reset token",
    ],
  }),
  scenario({
    id: "csrf-missing-and-invalid-token",
    coverageId: "csrf-origin-referer-samesite-and-cors",
    fixtureIds: ["csrf-check-user"],
    purpose:
      "Prove a mutating request with a missing or invalid CSRF token is rejected with 403, and record the expected last_seen_at advancement from the session-auth step that runs before the CSRF check fails.",
    httpRequests: 3,
    authAttempts: 1,
    serviceOperations: 2,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "both requests rejected with 403",
      "last_seen_at advances between the pre- and post-request reads, since authenticateSession runs before verifyCsrf",
    ],
    forbiddenBusinessSideEffects: ["the mutation taking effect"],
  }),
  scenario({
    id: "csrf-untrusted-origin-and-referer",
    coverageId: "csrf-origin-referer-samesite-and-cors",
    noFixtureByDesign: true,
    purpose:
      "Prove requireTrustedOrigin rejects a login and mutating requests from a foreign Origin/Referer before credentials are ever validated.",
    httpRequests: 4,
    authAttempts: 1,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "all four requests rejected before handler logic runs",
    ],
    forbiddenBusinessSideEffects: [
      "any mutation applied",
      "any credential validated against a real account",
    ],
  }),
  scenario({
    id: "cors-preflight-and-credentials",
    coverageId: "csrf-origin-referer-samesite-and-cors",
    noFixtureByDesign: true,
    purpose:
      "Prove CORS preflight responses never pair a wildcard/untrusted Access-Control-Allow-Origin with credentials.",
    httpRequests: 2,
    authAttempts: 0,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "no ACAO+credentials combination for an untrusted origin",
    ],
    forbiddenBusinessSideEffects: [
      "wildcard ACAO paired with Access-Control-Allow-Credentials: true",
    ],
  }),
  scenario({
    id: "cookie-flags-observed",
    coverageId: "cookie-security-and-production-behavior",
    fixtureIds: ["cookie-check-user"],
    purpose:
      "Inspect Set-Cookie on a real login for HttpOnly, SameSite=lax, and Path=/, and record that Secure is deployment-dependent (NODE_ENV=production is not set during SEC2).",
    httpRequests: 1,
    authAttempts: 1,
    serviceOperations: 1,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "HttpOnly present",
      "SameSite=lax present",
      "Secure absence recorded as deployment-dependent evidence, not a defect",
    ],
    forbiddenBusinessSideEffects: [
      "NODE_ENV mutated by this row",
      "non-production Secure absence recorded as a confirmed defect",
    ],
  }),
  scenario({
    id: "unauthenticated-direct-api-access",
    coverageId: "direct-api-access",
    noFixtureByDesign: true,
    purpose:
      "Prove five protected Admin endpoints (orders, users, revenue, transactions, store-details) reject requests with no session cookie and leak no data.",
    httpRequests: 5,
    authAttempts: 0,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: ["401 on all five with no payload"],
    forbiddenBusinessSideEffects: [
      "any data, count, id, or existence signal in any response body",
    ],
  }),
  scenario({
    id: "forged-and-revoked-session-cookie",
    coverageId: "direct-api-access",
    dependsOn: ["session-logout-scope"],
    reusesArtifacts: [
      "session A's revoked cookie value from session-logout-scope",
    ],
    purpose:
      "Prove a forged session id, a structurally-valid-but-absent id, and a genuinely revoked session cookie are all rejected.",
    httpRequests: 3,
    authAttempts: 0,
    serviceOperations: 1,
    peakConcurrency: 1,
    expectedSecuritySideEffects: ["401 for all three"],
    forbiddenBusinessSideEffects: [
      "the revoked session resurrected or reactivated",
    ],
  }),
  scenario({
    id: "cache-headers-on-sensitive-responses",
    coverageId: "caching-leakage-and-security-auditing",
    fixtureIds: ["cache-headers-admin-user"],
    purpose:
      "Prove GET /api/admin/orders, /api/admin/revenue, and /api/admin/transactions all carry non-caching headers.",
    httpRequests: 4,
    authAttempts: 1,
    serviceOperations: 0,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "non-caching headers (e.g. no-store) present on all three responses",
    ],
    forbiddenBusinessSideEffects: [
      "any of the three responses being cacheable",
    ],
  }),
  scenario({
    id: "auth-persistence-secret-audit",
    coverageId: "caching-leakage-and-security-auditing",
    noFixtureByDesign: true,
    executionPhase: "final-audit",
    purpose:
      "As the final, whole-run sweep, directly read auth_rate_limits, admin_sessions, admin_session_csrf_tokens, and email_deliveries to prove no plaintext password, raw token, or decrypted action URL was persisted by any preceding scenario.",
    httpRequests: 0,
    authAttempts: 0,
    serviceOperations: 4,
    peakConcurrency: 1,
    expectedSecuritySideEffects: [
      "evidence recorded that no secret is discoverable at rest across all four tables",
    ],
    forbiddenBusinessSideEffects: ["any secret discoverable at rest"],
  }),
  helper({
    id: "timing-cohort-comparison",
    coverageId: "login-enumeration-and-timing",
    disposition: "comparison",
    dependsOn: [
      "timing-cohort-unknown-username",
      "timing-cohort-known-username-bad-password",
    ],
    reusesArtifacts: ["recorded sample-timing arrays from both timing cohorts"],
    postProcessing:
      "computes the median and IQR of each cohort's recorded sample array and their delta; pure in-memory arithmetic over at most 20 numbers already produced by its two dependencies; issues no request, opens no handle, writes nothing",
    purpose:
      "Compare the two timing cohorts to establish whether unknown-username and known-username-bad-password login response times are statistically distinguishable.",
  }),
  helper({
    id: "deferred-horizontal-and-vertical-authorization",
    coverageId: "horizontal-and-vertical-authorization",
    disposition: "deferred-permissions",
    purpose:
      "Horizontal/vertical authorization coverage is routed to the permissions security mode; not executed here.",
  }),
  helper({
    id: "deferred-method-parameter-and-mass-assignment",
    coverageId: "method-parameter-and-mass-assignment-bypass",
    disposition: "deferred-permissions",
    purpose:
      "Method/parameter and mass-assignment bypass coverage is routed to the permissions security mode; not executed here.",
  }),
  helper({
    id: "deferred-admin-staff-rest-permissions",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    disposition: "deferred-permissions",
    purpose:
      "Admin/Staff REST permission coverage is routed to the permissions security mode; not executed here.",
  }),
  helper({
    id: "deferred-websocket-permissions",
    coverageId: "admin-staff-rest-and-websocket-permissions",
    disposition: "deferred-realtime",
    purpose:
      "WebSocket permission coverage for the same area is routed to the realtime security mode; not executed here.",
  }),
  helper({
    id: "deferred-first-admin-bootstrap-races",
    coverageId: "first-admin-bootstrap-recovery-and-races",
    disposition: "deferred-sec2-svc1",
    purpose:
      "First-admin bootstrap recovery and race coverage is deferred to SEC2-SVC1; not executed here.",
  }),
  helper({
    id: "owner-decision-privileged-user-mfa",
    coverageId: "privileged-user-mfa-owner-decision",
    disposition: "owner-decision",
    purpose:
      "Privileged-user MFA coverage awaits an owner policy decision; not executed here.",
  }),
  helper({
    id: "deployment-decision-proxy-and-client-ip",
    coverageId: "proxy-and-client-ip-deployment-decision",
    disposition: "deployment-decision",
    purpose:
      "Proxy/client-IP trust is a deployment decision, not a testable defect; not executed here.",
  }),
]);

const fixture = (id, usedBy) =>
  Object.freeze({
    id,
    usedBy: Object.freeze([...usedBy]),
    opsEach: 1,
    count: 1,
  });

export const FIXTURE_OPERATIONS = Object.freeze([
  fixture("comparator-active-user", ["login-response-uniformity"]),
  fixture("inactive-user", [
    "login-response-uniformity",
    "inactive-user-login-denied",
  ]),
  ...TIMING_KNOWN_USER_IDS.map((id) =>
    fixture(id, ["timing-cohort-known-username-bad-password"])
  ),
  fixture("lockout-source-threshold-user", [
    "lockout-username-source-threshold",
  ]),
  fixture("lockout-clear-pair-user", ["lockout-clear-pair-on-success"]),
  fixture("recovery-source-threshold-user", [
    "recovery-email-source-threshold",
  ]),
  fixture("session-lifecycle-user", ["session-no-concurrent-cap"]),
  fixture("reset-flow-user", ["password-reset-revokes-all-sessions"]),
  fixture("setup-pending-user", ["setup-password-token-path"]),
  fixture("cookie-check-user", ["cookie-flags-observed"]),
  fixture("csrf-check-user", ["csrf-missing-and-invalid-token"]),
  fixture("cache-headers-admin-user", ["cache-headers-on-sensitive-responses"]),
  fixture("concurrent-reads-user", [
    "session-concurrent-authenticated-requests",
  ]),
  fixture("recovery-target-user-uniformity", ["recovery-response-uniformity"]),
  fixture("recovery-target-user-issuance", [
    "recovery-token-issuance-and-encrypted-queue",
  ]),
  fixture("recovery-target-user-single-use", [
    "recovery-token-single-use-consumption",
  ]),
  fixture("recovery-target-user-supersession", ["recovery-token-supersession"]),
  fixture("recovery-target-user-expiry", [
    "recovery-token-expiry-and-url-construction",
  ]),
]);

export const FIXTURE_TOTALS = Object.freeze({
  fixtureOperations: FIXTURE_OPERATIONS.reduce(
    (total, f) => total + f.opsEach * f.count,
    0
  ),
});

const sum = (key) => AUTH_SCENARIOS.reduce((total, s) => total + s[key], 0);
const peak = (key) => Math.max(...AUTH_SCENARIOS.map((s) => s[key]));
const byClassification = (value) =>
  AUTH_SCENARIOS.filter((s) => s.classification === value).length;
const timingCohorts = [
  ...new Set(AUTH_SCENARIOS.map((s) => s.timingCohort).filter(Boolean)),
];

export const PLAN_TOTALS = Object.freeze({
  executableScenarios: byClassification("executable"),
  helpers: byClassification("helper"),
  totalEntries: AUTH_SCENARIOS.length,
  httpRequests: sum("httpRequests"),
  authAttempts: sum("authAttempts"),
  serviceOperationsOwn: sum("serviceOperations"),
  timingSamplesTotal: sum("timingSamples"),
  timingWarmupsTotal: sum("timingWarmups"),
  timingObservationsTotal: sum("timingSamples") + sum("timingWarmups"),
  timingCohortCount: timingCohorts.length,
  maxAttemptsInOneScenario: peak("authAttempts"),
  peakConcurrency: peak("peakConcurrency"),
});

export const EXECUTION_BUDGET = Object.freeze({
  ...PLAN_TOTALS,
  fixtureOperations: FIXTURE_TOTALS.fixtureOperations,
  serviceOperationsTotal:
    PLAN_TOTALS.serviceOperationsOwn + FIXTURE_TOTALS.fixtureOperations,
});
