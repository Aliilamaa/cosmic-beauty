import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTH_SCENARIOS,
  FIXTURE_OPERATIONS,
  PLAN_TOTALS,
} from "./sec2AuthPlan.js";
import { hashToken } from "../utils/authTokens.js";
import {
  createSharedState,
  parseRecoveryActionUrl,
  postProcessComparison,
  SCENARIO_EXECUTORS,
} from "./sec2AuthScenarios.js";

const executableRows = AUTH_SCENARIOS.filter(
  (row) => row.classification === "executable"
);

test("executors are an exact bijection with the 29 executable contract rows", () => {
  assert.equal(executableRows.length, 29);
  assert.equal(
    AUTH_SCENARIOS.filter((row) => row.classification === "helper").length,
    8
  );
  assert.deepEqual(
    new Set(Object.keys(SCENARIO_EXECUTORS)),
    new Set(executableRows.map((row) => row.id))
  );
});

test("postProcessComparison uses fixed bounded inputs without mutating them", () => {
  const left = [9, 1, 7, 3];
  const right = [8, 2, 6, 4];
  assert.deepEqual(postProcessComparison(left, right), {
    medianA: 5,
    medianB: 5,
    iqrA: 5,
    iqrB: 3,
    medianDeltaMs: 0,
  });
  assert.deepEqual(left, [9, 1, 7, 3]);
  assert.deepEqual(right, [8, 2, 6, 4]);
});

test("recovery URL boundary returns a token only for a valid fragment", () => {
  const parsed = parseRecoveryActionUrl(
    "http://localhost:5173/reset-password#token=memory-only-token"
  );
  assert.equal(parsed.url.origin, "http://localhost:5173");
  assert.equal(parsed.token, "memory-only-token");
});

test("missing and malformed recovery URLs expose only the fixed failure", () => {
  for (const value of [
    undefined,
    "not a url",
    "http://localhost/reset#other=x",
  ]) {
    assert.throws(() => parseRecoveryActionUrl(value), {
      code: "RECOVERY_ACTION_URL_INVALID",
      message: "Recovery action URL validation failed",
    });
  }
});

function fixtures() {
  const records = new Map(
    FIXTURE_OPERATIONS.map(({ id }, index) => [
      id,
      Object.freeze({
        fixtureId: id,
        id: `fixture-${index}`,
        username: `user-${index}`,
        email: `user-${index}@sec2-runner.invalid`,
        knownPassword: "Known-Password-123!",
        rawToken: "setup-token-memory-only",
        tokenId: "setup-token-id",
      }),
    ])
  );
  const requested = new Set();
  return {
    get(id) {
      assert.ok(records.has(id), `undeclared fixture requested: ${id}`);
      requested.add(id);
      return records.get(id);
    },
    requested,
  };
}

function response(status, body = null, headers = {}, setCookie = []) {
  return {
    status,
    body: body === null ? "" : JSON.stringify(body),
    headers,
    setCookie,
    durationMs: 10,
  };
}

function fakeContext() {
  let scenarioId = "";
  let requestNumber = 0;
  let sqlNumber = 0;
  const fixtureRegistry = fixtures();
  const shared = createSharedState();
  /* hashToken(cookie) -> { revoked, reason }. Populated by /login, updated by
   * /logout. This is what makes the fake behave like the real database for
   * the session-revocation-and-ttl-reads / forged-and-revoked-session-cookie
   * contract: a session row is only found by the hash actually bound to the
   * query, not conjured unconditionally from matching SQL text. */
  const sessionTokens = new Map();
  const loginState = { attempts: 0 };
  const recoveryState = { attempts: 0 };
  const memoryOnlyUrls = [];
  const persistedParameters = [];

  const transport = {
    async request(request) {
      requestNumber += 1;
      const { path, method, headers, jar } = request;
      if (method === "OPTIONS") {
        return headers.origin === "https://attacker.invalid"
          ? response(204)
          : response(204, null, {
              "access-control-allow-origin": "http://localhost:5173",
              "access-control-allow-credentials": "true",
            });
      }
      if (
        headers.origin === "https://attacker.invalid" ||
        headers.origin === undefined
      ) {
        return response(403, { code: "UNTRUSTED_ORIGIN" });
      }
      if (path.endsWith("/forgot-password"))
        return response(202, { accepted: true });
      if (path.endsWith("/setup-password")) return response(204);
      if (path.endsWith("/reset-password")) {
        if (
          scenarioId === "recovery-token-single-use-consumption" &&
          requestNumber === 3
        )
          return response(400);
        if (scenarioId === "recovery-token-supersession" && requestNumber === 3)
          return response(400);
        return response(204);
      }
      if (path.endsWith("/login")) {
        if (
          scenarioId === "lockout-username-source-threshold" &&
          requestNumber === 6
        )
          return response(429, { code: "LOGIN_THROTTLED" });
        if (scenarioId === "lockout-username-source-threshold")
          return response(401, { code: "INVALID_CREDENTIALS" });
        if (
          scenarioId === "login-response-uniformity" ||
          scenarioId.startsWith("timing-cohort-")
        )
          return response(401, { code: "INVALID_CREDENTIALS" });
        if (scenarioId === "password-length-and-bcrypt-bound")
          return response(400);
        if (scenarioId === "inactive-user-login-denied")
          return response(401, { code: "INVALID_CREDENTIALS" });
        const cookie = `${scenarioId}-${requestNumber}`;
        const setCookie = [
          `cb_admin_session=${cookie}; HttpOnly; SameSite=Lax; Path=/`,
        ];
        sessionTokens.set(hashToken(cookie), { revoked: false, reason: null });
        jar?.absorb(setCookie);
        return response(200, { ok: true }, {}, setCookie);
      }
      if (path.endsWith("/logout")) {
        if (scenarioId === "csrf-missing-and-invalid-token")
          return response(403);
        /* Mirrors real Express: clearCookie serializes an empty value
         * (cb_admin_session=; Path=/; Expires=...), and the jar absorbs it,
         * overwriting whatever token it held. The token being revoked must be
         * read from the jar BEFORE this response is built -- exactly the
         * ordering constraint session-logout-scope's own fix now honours. */
        const outgoing = jar?.get("cb_admin_session");
        if (outgoing && sessionTokens.has(hashToken(outgoing))) {
          sessionTokens.set(hashToken(outgoing), {
            revoked: true,
            reason: "logout",
          });
        }
        const clearCookie = [
          "cb_admin_session=; Path=/; Expires=" + new Date(1).toUTCString(),
        ];
        jar?.absorb(clearCookie);
        return response(204, null, {}, clearCookie);
      }
      if (path.endsWith("/session")) {
        if (scenarioId === "session-logout-scope" && requestNumber === 2)
          return response(401);
        if (scenarioId === "password-reset-revokes-all-sessions")
          return response(401);
        return response(200, { csrfToken: `csrf-${requestNumber}` });
      }
      if (scenarioId === "unauthenticated-direct-api-access")
        return response(401, { code: "AUTHENTICATION_REQUIRED" });
      if (scenarioId === "forged-and-revoked-session-cookie")
        return response(401);
      return response(200, {}, { "cache-control": "no-store" });
    },
  };

  const sql = {
    async query(text, params = []) {
      sqlNumber += 1;
      persistedParameters.push(...params);
      if (text.includes("blocked_until"))
        return { rows: [{ blocked_until: new Date() }] };
      if (text.includes("attempt_count")) {
        if (scenarioId === "lockout-clear-pair-on-success" && sqlNumber === 1)
          return { rows: [] };
        return {
          rows: [
            {
              attempt_count:
                scenarioId === "inactive-user-login-denied" ? 1 : 4,
            },
          ],
        };
      }
      if (text.includes("count(*)") && text.includes("email_deliveries"))
        return {
          rows: [
            { count: scenarioId === "recovery-email-source-threshold" ? 3 : 0 },
          ],
        };
      if (text.includes("FROM email_deliveries")) {
        return {
          rowCount: 1,
          rows: [
            {
              id: `delivery-${scenarioId}-${sqlNumber}`,
              payload_ciphertext: Buffer.from("ciphertext"),
              payload_iv: Buffer.alloc(12),
              payload_auth_tag: Buffer.alloc(16),
              payload_version: 1,
              template_key: "admin_password_reset",
            },
          ],
        };
      }
      if (text.includes("expires_at, created_at")) {
        return {
          rows: [{ created_at: new Date(0), expires_at: new Date(3_600_000) }],
        };
      }
      if (text.includes("token_hash FROM admin_password_tokens"))
        return { rows: [{ token_hash: "a".repeat(64) }] };
      if (text.includes("consumed_at, purpose"))
        return { rows: [{ consumed_at: new Date(), purpose: "setup" }] };
      /* Token-hash-keyed session queries are answered from sessionTokens by
       * the bound parameter, not unconditionally from SQL text. An empty or
       * unknown hash -- exactly what a post-logout capture bug would bind --
       * now correctly finds no row, the same way the real database would. */
      if (text.includes("revoked_at, revoked_reason")) {
        const state = sessionTokens.get(params[0]);
        return state?.revoked
          ? { rows: [{ revoked_at: new Date(), revoked_reason: state.reason }] }
          : { rows: [] };
      }
      if (text.includes("revoked_at, expires_at")) {
        const state = sessionTokens.get(params[0]);
        return state && !state.revoked
          ? {
              rows: [
                {
                  revoked_at: null,
                  expires_at: new Date(Date.now() + 28_800_000),
                },
              ],
            }
          : { rows: [] };
      }
      if (text.includes("SELECT revoked_at FROM admin_sessions WHERE user_id"))
        return {
          rows: [{ revoked_at: new Date() }, { revoked_at: new Date() }],
        };
      if (text.includes("SELECT revoked_at FROM admin_sessions")) {
        const state = sessionTokens.get(params[0]);
        return state?.revoked
          ? { rows: [{ revoked_at: new Date() }] }
          : { rows: [] };
      }
      if (text.includes("last_seen_at"))
        return { rows: [{ last_seen_at: new Date(sqlNumber * 1000) }] };
      if (text.includes("count(*)")) return { rows: [{ count: 0 }] };
      throw new Error(`unmodeled SQL in ${scenarioId}: ${text}`);
    },
  };

  const limiter = (state, threshold, code) => ({
    async assertAllowed() {
      if (state.attempts >= threshold)
        throw Object.assign(new Error(code), { code });
    },
    async recordFailure() {
      state.attempts += 1;
    },
    async recordAttempt() {
      state.attempts += 1;
    },
  });

  const context = {
    authConfig: {
      rateLimitHmacKey: "h".repeat(32),
      sessionTtlMilliseconds: 28_800_000,
      passwordTokenTtlMilliseconds: 3_600_000,
      cookieSecure: false,
    },
    clientUrl: "http://localhost:5173",
    crypto: {
      decrypt() {
        const actionUrl = `http://localhost:5173/reset-password#token=memory-token-${scenarioId}-${sqlNumber}`;
        memoryOnlyUrls.push(actionUrl);
        return { templateData: { actionUrl } };
      },
    },
    fixtures: fixtureRegistry,
    loginLimiter: limiter(loginState, 10, "LOGIN_THROTTLED"),
    recoveryLimiter: limiter(recoveryState, 5, "PASSWORD_RESET_THROTTLED"),
    shared,
    sql,
    transport,
  };

  return {
    context,
    fixtureRegistry,
    memoryOnlyUrls,
    persistedParameters,
    begin(id) {
      scenarioId = id;
      requestNumber = 0;
      sqlNumber = 0;
      loginState.attempts = 0;
      recoveryState.attempts = 0;
    },
  };
}

test("all 29 executors run socket-free and reconcile their exact contract counts", async () => {
  const fake = fakeContext();
  const results = new Map();
  const pending = new Set(executableRows.map((row) => row.id));
  while (pending.size) {
    const ready = executableRows.filter(
      (row) =>
        pending.has(row.id) && row.dependsOn.every((id) => results.has(id))
    );
    assert.ok(
      ready.length,
      "fixture-driven executor test encountered a dependency cycle"
    );
    for (const row of ready) {
      fake.begin(row.id);
      const result = await SCENARIO_EXECUTORS[row.id](fake.context);
      assert.deepEqual(
        {
          httpRequests: result.httpRequests,
          authAttempts: result.authAttempts,
          serviceOperations: result.serviceOperations,
        },
        {
          httpRequests: row.httpRequests,
          authAttempts: row.authAttempts,
          serviceOperations: row.serviceOperations,
        },
        row.id
      );
      results.set(row.id, result);
      pending.delete(row.id);
    }
  }
  assert.equal(results.size, PLAN_TOTALS.executableScenarios);

  /* Regression coverage for the session-logout-scope capture-order defect:
   * sessionLogoutScope must read the session cookie BEFORE the logout
   * request, because a real (and this fake's) logout response clears it via
   * an empty-value Set-Cookie that the jar absorbs. If that read ever moves
   * back to after the logout call, revokedCookie collapses to "", which
   * matches no entry in sessionTokens -- and, with the SQL branches above now
   * token-aware, session-revocation-and-ttl-reads and
   * forged-and-revoked-session-cookie would throw well before this line is
   * reached, failing this whole test. This assertion additionally pins the
   * captured value itself, so a regression is diagnosable without re-deriving
   * the failure from a downstream assertion error. */
  const loggedOut = fake.context.shared.get("session-logout-scope");
  assert.ok(
    loggedOut.revokedCookie,
    "revokedCookie must be a real pre-logout token, not the post-logout empty string"
  );
  assert.equal(
    loggedOut.revokedCookie,
    "session-no-concurrent-cap-1",
    "revokedCookie must be jarA's original login cookie, unchanged by the logout call"
  );

  assert.deepEqual(
    [...fake.fixtureRegistry.requested].sort(),
    [...new Set(executableRows.flatMap((row) => row.fixtureIds))].sort(),
    "executors must share declared fixtures and never invent one"
  );
  assert.ok(
    fake.memoryOnlyUrls.length > 0,
    "real recovery paths must decrypt action URLs in memory"
  );
  for (const url of fake.memoryOnlyUrls) {
    assert.ok(
      !fake.persistedParameters.some(
        (value) => typeof value === "string" && value.includes(url)
      ),
      "decrypted action URLs must never be persisted"
    );
  }
  assert.ok(
    !fake.persistedParameters.some(
      (value) => typeof value === "string" && value.includes("memory-token-")
    ),
    "raw recovery tokens must remain memory-only"
  );
});
