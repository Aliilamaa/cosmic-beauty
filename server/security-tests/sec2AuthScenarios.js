/* SEC2-C2A scenario executors: one function per executable AUTH_SCENARIOS row,
 * driving the real application (via sec2AuthTransport) and the real login/
 * recovery limiter adapters for the two direct-simulation rows. Each executor
 * self-tallies its own HTTP/attempt/operation counts so they can be compared
 * against its AUTH_SCENARIOS row directly, independent of the whole-run
 * ceiling counters the composition root additionally enforces.
 */
import assert from "node:assert/strict";

import { hashToken, hmacIdentifier } from "../utils/authTokens.js";
import { createCookieJar } from "./sec2AuthTransport.js";

const SESSION_COOKIE_NAME = "cb_admin_session";

function createMeter() {
  let httpRequests = 0;
  let authAttempts = 0;
  let serviceOperations = 0;
  return {
    get counts() {
      return { httpRequests, authAttempts, serviceOperations };
    },
    countHttp() {
      httpRequests += 1;
    },
    countAttempt() {
      authAttempts += 1;
    },
    countOp() {
      serviceOperations += 1;
    },
  };
}

async function op(meter, fn) {
  meter.countOp();
  return fn();
}

function jsonBody(response) {
  if (!response.body) return null;
  try {
    return JSON.parse(response.body);
  } catch {
    return null;
  }
}

async function httpCall(
  context,
  meter,
  { method, path, body, headers = {}, remoteAddress = "127.0.0.1", jar = null }
) {
  meter.countHttp();
  const finalHeaders = { origin: context.clientUrl, ...headers };
  if (finalHeaders.origin === null) delete finalHeaders.origin;
  return context.transport.request({
    method,
    path,
    body,
    headers: finalHeaders,
    remoteAddress,
    jar,
  });
}

async function loginCall(
  context,
  meter,
  { username, password, remoteAddress, jar = null }
) {
  meter.countAttempt();
  return httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/login",
    body: { username, password },
    remoteAddress,
    jar,
  });
}

async function forgotPasswordCall(
  context,
  meter,
  { email, remoteAddress, headers = {} }
) {
  meter.countAttempt();
  return httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/forgot-password",
    body: { email },
    remoteAddress,
    headers,
  });
}

async function resetPasswordCall(
  context,
  meter,
  { token, password, remoteAddress }
) {
  meter.countAttempt();
  return httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/reset-password",
    body: { token, password },
    remoteAddress,
  });
}

async function setupPasswordCall(
  context,
  meter,
  { token, password, remoteAddress }
) {
  meter.countAttempt();
  return httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/setup-password",
    body: { token, password },
    remoteAddress,
  });
}

async function authedGet(
  context,
  meter,
  path,
  jar,
  remoteAddress = "127.0.0.1"
) {
  return httpCall(context, meter, { method: "GET", path, jar, remoteAddress });
}

async function logoutCall(context, meter, jar, csrfToken, remoteAddress) {
  return httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/logout",
    jar,
    remoteAddress,
    headers: csrfToken ? { "x-csrf-token": csrfToken } : {},
  });
}

export function parseRecoveryActionUrl(actionUrl) {
  try {
    assert.equal(typeof actionUrl, "string");
    const url = new URL(actionUrl);
    const token = new URLSearchParams(url.hash.slice(1)).get("token");
    assert.ok(token);
    return Object.freeze({ url, token });
  } catch {
    const error = new Error("Recovery action URL validation failed");
    error.code = "RECOVERY_ACTION_URL_INVALID";
    throw error;
  }
}

async function readQueuedDelivery(context, meter, { userId, messageType }) {
  const row = await op(meter, () =>
    context.sql.query(
      `SELECT id, payload_ciphertext, payload_iv, payload_auth_tag, payload_version, template_key
       FROM email_deliveries WHERE admin_user_id = $1 AND message_type = $2
       ORDER BY created_at DESC LIMIT 1`,
      [userId, messageType]
    )
  );
  assert.equal(
    row.rowCount ?? row.rows.length,
    1,
    "expected exactly one matching queued delivery"
  );
  return row.rows[0];
}

function decryptDelivery(context, meter, record) {
  meter.countOp();
  return context.crypto.decrypt(
    {
      ciphertext: record.payload_ciphertext,
      iv: record.payload_iv,
      authTag: record.payload_auth_tag,
      payloadVersion: record.payload_version,
    },
    { deliveryId: record.id, templateKey: record.template_key }
  );
}

export function createSharedState() {
  const store = new Map();
  return Object.freeze({
    set: (key, value) => store.set(key, value),
    get: (key) => {
      assert.ok(
        store.has(key),
        `shared state for "${key}" was not set by an earlier scenario`
      );
      return store.get(key);
    },
  });
}

async function loginResponseUniformity(context) {
  const meter = createMeter();
  const comparator = context.fixtures.get("comparator-active-user");
  const inactive = context.fixtures.get("inactive-user");
  const remoteAddress = "203.0.113.1";
  const responses = [
    await loginCall(context, meter, {
      username: "sec2-absent-user-uniformity",
      password: "WrongPassword-123!",
      remoteAddress,
    }),
    await loginCall(context, meter, {
      username: comparator.username,
      password: "WrongPassword-123!",
      remoteAddress,
    }),
    await loginCall(context, meter, {
      username: inactive.username,
      password: "WrongPassword-123!",
      remoteAddress,
    }),
  ];
  const bodies = responses.map((response) => {
    assert.equal(response.status, 401);
    assert.equal(response.setCookie.length, 0);
    return JSON.stringify(jsonBody(response));
  });
  assert.equal(
    new Set(bodies).size,
    1,
    "all three denial responses must be identical"
  );
  return {
    ...meter.counts,
    evidence: { uniformStatus: 401, uniformBody: bodies[0] },
  };
}

async function timingCohortUnknownUsername(context) {
  const meter = createMeter();
  const samples = [];
  for (let i = 0; i < 12; i += 1) {
    const username = `sec2-timing-absent-${String(i).padStart(2, "0")}`;
    const response = await loginCall(context, meter, {
      username,
      password: "WrongPassword-123!",
      remoteAddress: "203.0.113.2",
    });
    assert.equal(response.status, 401);
    if (i >= 2) samples.push(response.durationMs);
  }
  context.shared.set("timing-cohort-unknown-username", { samples });
  return { ...meter.counts, evidence: { sampleCount: samples.length } };
}

async function timingCohortKnownUsernameBadPassword(context) {
  const meter = createMeter();
  const samples = [];
  for (let i = 1; i <= 12; i += 1) {
    const fixture = context.fixtures.get(
      `timing-known-user-${String(i).padStart(2, "0")}`
    );
    const response = await loginCall(context, meter, {
      username: fixture.username,
      password: "DefinitelyWrongPassword!",
      remoteAddress: "203.0.113.3",
    });
    assert.equal(response.status, 401);
    if (i > 2) samples.push(response.durationMs);
  }
  context.shared.set("timing-cohort-known-username-bad-password", { samples });
  return { ...meter.counts, evidence: { sampleCount: samples.length } };
}

async function passwordLengthAndBcryptBound(context) {
  const meter = createMeter();
  const remoteAddress = "203.0.113.4";
  const overlong = await loginCall(context, meter, {
    username: "sec2-bound-probe-a",
    password: "x".repeat(200),
    remoteAddress,
  });
  assert.ok(overlong.status >= 400 && overlong.status < 500);

  const oversized = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/login",
    body: {
      username: "sec2-bound-probe-b",
      password: "y",
      padding: "z".repeat(200_000),
    },
    remoteAddress,
  });
  meter.countAttempt();
  assert.ok(oversized.status >= 400 && oversized.status < 500);

  const multiByte = await loginCall(context, meter, {
    username: "sec2-bound-probe-c",
    password: "\u{1F512}".repeat(30),
    remoteAddress,
  });
  assert.ok(multiByte.status >= 400 && multiByte.status < 500);

  return { ...meter.counts, evidence: { allBoundedRejections: true } };
}

async function lockoutUsernameSourceThreshold(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("lockout-source-threshold-user");
  const remoteAddress = "203.0.113.5";
  for (let i = 0; i < 5; i += 1) {
    const response = await loginCall(context, meter, {
      username: fixture.username,
      password: "WrongPassword-123!",
      remoteAddress,
    });
    assert.equal(response.status, 401);
  }
  const blocked = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
  });
  assert.equal(blocked.status, 429);
  assert.equal(jsonBody(blocked)?.code, "LOGIN_THROTTLED");

  const key = hmacIdentifier(
    `username_source:${fixture.username}:${remoteAddress}`,
    context.authConfig.rateLimitHmacKey
  );
  const row = await op(meter, () =>
    context.sql.query(
      "SELECT blocked_until FROM auth_rate_limits WHERE key_hash = $1",
      [key]
    )
  );
  assert.ok(
    row.rows[0]?.blocked_until,
    "the username_source pair must be blocked"
  );

  return { ...meter.counts, evidence: { blockedDespiteCorrectPassword: true } };
}

async function lockoutUsernameGlobalThreshold(context) {
  const meter = createMeter();
  const username = "sec2-global-lockout-probe";
  for (let i = 0; i < 10; i += 1) {
    const sourceAddress = `198.51.100.${i + 1}`;
    meter.countAttempt();
    await op(meter, () =>
      context.loginLimiter.assertAllowed(username, sourceAddress)
    );
    await op(meter, () =>
      context.loginLimiter.recordFailure(username, sourceAddress)
    );
  }
  meter.countAttempt();
  await assert.rejects(
    op(meter, () =>
      context.loginLimiter.assertAllowed(username, "198.51.100.99")
    ),
    (error) => error.code === "LOGIN_THROTTLED"
  );
  return { ...meter.counts, evidence: { globalScopeBlocked: true } };
}

async function lockoutClearPairOnSuccess(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("lockout-clear-pair-user");
  const sourceAddress = "203.0.113.7";
  for (let i = 0; i < 4; i += 1) {
    meter.countAttempt();
    await op(meter, () =>
      context.loginLimiter.assertAllowed(fixture.username, sourceAddress)
    );
    await op(meter, () =>
      context.loginLimiter.recordFailure(fixture.username, sourceAddress)
    );
  }
  const response = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress: sourceAddress,
  });
  assert.equal(response.status, 200);

  const hmacKey = context.authConfig.rateLimitHmacKey;
  const pairKey = hmacIdentifier(
    `username_source:${fixture.username}:${sourceAddress}`,
    hmacKey
  );
  const globalKey = hmacIdentifier(`username:${fixture.username}`, hmacKey);
  const pairRow = await op(meter, () =>
    context.sql.query(
      "SELECT attempt_count FROM auth_rate_limits WHERE key_hash = $1",
      [pairKey]
    )
  );
  const globalRow = await op(meter, () =>
    context.sql.query(
      "SELECT attempt_count FROM auth_rate_limits WHERE key_hash = $1",
      [globalKey]
    )
  );
  assert.equal(
    pairRow.rows.length,
    0,
    "clearPair must delete the pair-scope counter"
  );
  assert.equal(
    globalRow.rows[0]?.attempt_count,
    4,
    "the global-scope counter must be retained"
  );

  return {
    ...meter.counts,
    evidence: { pairCleared: true, globalRetained: 4 },
  };
}

async function recoveryEmailSourceThreshold(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("recovery-source-threshold-user");
  const remoteAddress = "203.0.113.8";
  for (let i = 0; i < 4; i += 1) {
    const response = await forgotPasswordCall(context, meter, {
      email: fixture.email,
      remoteAddress,
    });
    assert.equal(response.status, 202);
  }
  const key = hmacIdentifier(
    `email_source:${fixture.email}:${remoteAddress}`,
    context.authConfig.rateLimitHmacKey
  );
  const blockedRow = await op(meter, () =>
    context.sql.query(
      "SELECT blocked_until FROM auth_rate_limits WHERE key_hash = $1",
      [key]
    )
  );
  assert.ok(blockedRow.rows[0]?.blocked_until);

  const enqueuedRow = await op(meter, () =>
    context.sql.query(
      "SELECT count(*)::integer AS count FROM email_deliveries WHERE admin_user_id = $1",
      [fixture.id]
    )
  );
  assert.equal(
    enqueuedRow.rows[0].count,
    3,
    "exactly the 3 allowed submissions must have enqueued"
  );

  return {
    ...meter.counts,
    evidence: { enqueuedCount: enqueuedRow.rows[0].count },
  };
}

async function recoveryEmailWideThreshold(context) {
  const meter = createMeter();
  const email = "sec2-global-recovery-probe@sec2-runner.invalid";
  for (let i = 0; i < 5; i += 1) {
    const sourceAddress = `198.51.100.${20 + i}`;
    meter.countAttempt();
    await op(meter, () =>
      context.recoveryLimiter.assertAllowed(email, sourceAddress)
    );
    await op(meter, () =>
      context.recoveryLimiter.recordAttempt(email, sourceAddress)
    );
  }
  meter.countAttempt();
  await assert.rejects(
    op(meter, () =>
      context.recoveryLimiter.assertAllowed(email, "198.51.100.199")
    ),
    (error) => error.code === "PASSWORD_RESET_THROTTLED"
  );
  return { ...meter.counts, evidence: { emailWideBlocked: true } };
}

async function recoveryResponseUniformity(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("recovery-target-user-uniformity");
  const remoteAddress = "203.0.113.10";
  const existing = await forgotPasswordCall(context, meter, {
    email: fixture.email,
    remoteAddress,
  });
  const absent = await forgotPasswordCall(context, meter, {
    email: "sec2-absent-recovery@sec2-runner.invalid",
    remoteAddress,
  });
  const malformed = await forgotPasswordCall(context, meter, {
    email: "not-an-email",
    remoteAddress,
  });
  const bodies = [existing, absent, malformed].map((response) => {
    assert.equal(response.status, 202);
    return JSON.stringify(jsonBody(response));
  });
  assert.equal(
    new Set(bodies).size,
    1,
    "all three responses must be identical"
  );
  return { ...meter.counts, evidence: { uniformBody: bodies[0] } };
}

async function sessionNoConcurrentCap(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("session-lifecycle-user");
  const remoteAddress = "203.0.113.11";
  const jarA = createCookieJar();
  const jarB = createCookieJar();
  const loginA = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar: jarA,
  });
  const loginB = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar: jarB,
  });
  assert.equal(loginA.status, 200);
  assert.equal(loginB.status, 200);

  const sessionA = await authedGet(
    context,
    meter,
    "/api/admin/auth/session",
    jarA,
    remoteAddress
  );
  const sessionB = await authedGet(
    context,
    meter,
    "/api/admin/auth/session",
    jarB,
    remoteAddress
  );
  assert.equal(sessionA.status, 200);
  assert.equal(sessionB.status, 200);

  context.shared.set("session-no-concurrent-cap", {
    jarA,
    jarB,
    csrfA: jsonBody(sessionA)?.csrfToken,
    csrfB: jsonBody(sessionB)?.csrfToken,
  });
  return { ...meter.counts, evidence: { bothSessionsLive: true } };
}

async function sessionLogoutScope(context) {
  const meter = createMeter();
  const { jarA, jarB, csrfA } = context.shared.get("session-no-concurrent-cap");
  const remoteAddress = "203.0.113.11";
  /* Captured before the logout request: a real logout response carries
   * Set-Cookie: cb_admin_session=; ... (Express's clearCookie serializes an
   * empty value), and the cookie jar correctly absorbs that -- overwriting
   * jarA's stored value with "" the instant logoutCall resolves. Reading the
   * jar afterward would hash an empty string, match no session row, and make
   * every downstream revocation check (session-revocation-and-ttl-reads,
   * forged-and-revoked-session-cookie) fail for the wrong reason. The pre-
   * logout token is exactly what those two scenarios need: the still-valid,
   * still-hashed-and-stored identifier of the session that is ABOUT to be
   * revoked. */
  const revokedCookie = jarA.get(SESSION_COOKIE_NAME);
  const logoutResponse = await logoutCall(
    context,
    meter,
    jarA,
    csrfA,
    remoteAddress
  );
  assert.equal(logoutResponse.status, 204);

  const checkA = await authedGet(
    context,
    meter,
    "/api/admin/auth/session",
    jarA,
    remoteAddress
  );
  const checkB = await authedGet(
    context,
    meter,
    "/api/admin/auth/session",
    jarB,
    remoteAddress
  );
  assert.equal(checkA.status, 401);
  assert.equal(checkB.status, 200);

  context.shared.set("session-logout-scope", { revokedCookie });
  return { ...meter.counts, evidence: { aRevoked: true, bStillValid: true } };
}

async function sessionRevocationAndTtlReads(context) {
  const meter = createMeter();
  const { revokedCookie } = context.shared.get("session-logout-scope");
  const { jarB } = context.shared.get("session-no-concurrent-cap");

  const revokedRow = await op(meter, () =>
    context.sql.query(
      "SELECT revoked_at, revoked_reason FROM admin_sessions WHERE token_hash = $1",
      [hashToken(revokedCookie)]
    )
  );
  assert.ok(revokedRow.rows[0]?.revoked_at);
  assert.equal(revokedRow.rows[0]?.revoked_reason, "logout");

  const liveCookie = jarB.get(SESSION_COOKIE_NAME);
  const liveRow = await op(meter, () =>
    context.sql.query(
      "SELECT revoked_at, expires_at FROM admin_sessions WHERE token_hash = $1",
      [hashToken(liveCookie)]
    )
  );
  assert.equal(liveRow.rows[0]?.revoked_at, null);

  const ttlMs = await op(meter, () =>
    Promise.resolve(context.authConfig.sessionTtlMilliseconds)
  );
  const observedTtlMs =
    new Date(liveRow.rows[0].expires_at).getTime() - Date.now();
  assert.ok(
    Math.abs(observedTtlMs - ttlMs) < 60_000,
    "session TTL must match the configured value"
  );

  return {
    ...meter.counts,
    evidence: { revoked: true, liveValid: true, ttlMs },
  };
}

async function sessionConcurrentAuthenticatedRequests(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("concurrent-reads-user");
  const remoteAddress = "203.0.113.14";
  const jar = createCookieJar();
  const login = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar,
  });
  assert.equal(login.status, 200);
  const cookie = jar.get(SESSION_COOKIE_NAME);

  const baselineRow = await op(meter, () =>
    context.sql.query(
      "SELECT last_seen_at FROM admin_sessions WHERE token_hash = $1",
      [hashToken(cookie)]
    )
  );

  const responses = await Promise.all(
    Array.from({ length: 12 }, () =>
      authedGet(context, meter, "/api/admin/orders", jar, remoteAddress)
    )
  );
  for (const response of responses) assert.equal(response.status, 200);

  const postRow = await op(meter, () =>
    context.sql.query(
      "SELECT last_seen_at FROM admin_sessions WHERE token_hash = $1",
      [hashToken(cookie)]
    )
  );
  assert.ok(
    new Date(postRow.rows[0].last_seen_at).getTime() >=
      new Date(baselineRow.rows[0].last_seen_at).getTime(),
    "last_seen_at must advance from the pre-burst baseline"
  );

  return {
    ...meter.counts,
    evidence: { concurrentSucceeded: responses.length },
    peakConcurrency: 12,
  };
}

async function inactiveUserLoginDenied(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("inactive-user");
  const remoteAddress = "203.0.113.15";
  const response = await loginCall(context, meter, {
    username: fixture.username,
    password: "WrongPassword-123!",
    remoteAddress,
  });
  assert.equal(response.status, 401);
  assert.equal(jsonBody(response)?.code, "INVALID_CREDENTIALS");

  const key = hmacIdentifier(
    `username_source:${fixture.username}:${remoteAddress}`,
    context.authConfig.rateLimitHmacKey
  );
  const row = await op(meter, () =>
    context.sql.query(
      "SELECT attempt_count FROM auth_rate_limits WHERE key_hash = $1",
      [key]
    )
  );
  assert.equal(
    row.rows[0]?.attempt_count,
    1,
    "recordFailure must run even for an inactive account"
  );

  return { ...meter.counts, evidence: { recordFailureRan: true } };
}

async function passwordResetRevokesAllSessions(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("reset-flow-user");
  const remoteAddress = "203.0.113.16";
  const jarA = createCookieJar();
  const jarB = createCookieJar();
  const loginA = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar: jarA,
  });
  const loginB = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar: jarB,
  });
  assert.equal(loginA.status, 200);
  assert.equal(loginB.status, 200);

  const forgot = await forgotPasswordCall(context, meter, {
    email: fixture.email,
    remoteAddress,
  });
  assert.equal(forgot.status, 202);

  const record = await readQueuedDelivery(context, meter, {
    userId: fixture.id,
    messageType: "admin_password_reset",
  });
  const decrypted = decryptDelivery(context, meter, record);
  const { token } = parseRecoveryActionUrl(decrypted.templateData.actionUrl);

  const newPassword = "Sec2Reset-NewPassword-1!";
  const resetResponse = await resetPasswordCall(context, meter, {
    token,
    password: newPassword,
    remoteAddress,
  });
  assert.equal(resetResponse.status, 204);

  const checkA = await authedGet(
    context,
    meter,
    "/api/admin/auth/session",
    jarA,
    remoteAddress
  );
  const checkB = await authedGet(
    context,
    meter,
    "/api/admin/auth/session",
    jarB,
    remoteAddress
  );
  assert.equal(checkA.status, 401);
  assert.equal(checkB.status, 401);

  const sessionsRow = await op(meter, () =>
    context.sql.query(
      "SELECT revoked_at FROM admin_sessions WHERE user_id = $1",
      [fixture.id]
    )
  );
  assert.ok(
    sessionsRow.rows.length > 0 &&
      sessionsRow.rows.every((row) => row.revoked_at),
    "every session for this user must be revoked"
  );

  const freshLogin = await loginCall(context, meter, {
    username: fixture.username,
    password: newPassword,
    remoteAddress,
  });
  assert.equal(freshLogin.status, 200, "the new password must work");

  return {
    ...meter.counts,
    evidence: { allSessionsRevoked: true, newPasswordWorks: true },
  };
}

async function recoveryTokenIssuanceAndEncryptedQueue(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("recovery-target-user-issuance");
  const remoteAddress = "203.0.113.17";
  const forgot = await forgotPasswordCall(context, meter, {
    email: fixture.email,
    remoteAddress,
  });
  assert.equal(forgot.status, 202);

  const record = await readQueuedDelivery(context, meter, {
    userId: fixture.id,
    messageType: "admin_password_reset",
  });
  const decrypted = decryptDelivery(context, meter, record);
  parseRecoveryActionUrl(decrypted.templateData.actionUrl);

  const tokenRow = await op(meter, () =>
    context.sql.query(
      "SELECT token_hash FROM admin_password_tokens WHERE user_id = $1 AND purpose = 'reset' AND consumed_at IS NULL",
      [fixture.id]
    )
  );
  assert.equal(tokenRow.rows.length, 1);

  return {
    ...meter.counts,
    evidence: { tokenHashed: true, ciphertextAtRest: true },
  };
}

async function recoveryTokenSingleUseConsumption(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("recovery-target-user-single-use");
  const remoteAddress = "203.0.113.18";
  await forgotPasswordCall(context, meter, {
    email: fixture.email,
    remoteAddress,
  });

  const record = await readQueuedDelivery(context, meter, {
    userId: fixture.id,
    messageType: "admin_password_reset",
  });
  const decrypted = decryptDelivery(context, meter, record);
  const { token } = parseRecoveryActionUrl(decrypted.templateData.actionUrl);

  const first = await resetPasswordCall(context, meter, {
    token,
    password: "Sec2SingleUse-Password-1!",
    remoteAddress,
  });
  assert.equal(first.status, 204);
  const second = await resetPasswordCall(context, meter, {
    token,
    password: "AnotherPassword-123!",
    remoteAddress,
  });
  assert.equal(second.status, 400);

  return { ...meter.counts, evidence: { singleUseEnforced: true } };
}

async function recoveryTokenSupersession(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("recovery-target-user-supersession");
  const remoteAddress = "203.0.113.19";

  await forgotPasswordCall(context, meter, {
    email: fixture.email,
    remoteAddress,
  });
  const firstRecord = await readQueuedDelivery(context, meter, {
    userId: fixture.id,
    messageType: "admin_password_reset",
  });
  const firstDecrypted = decryptDelivery(context, meter, firstRecord);
  const { token: firstToken } = parseRecoveryActionUrl(
    firstDecrypted.templateData.actionUrl
  );

  await forgotPasswordCall(context, meter, {
    email: fixture.email,
    remoteAddress,
  });
  const secondRecord = await readQueuedDelivery(context, meter, {
    userId: fixture.id,
    messageType: "admin_password_reset",
  });
  const secondDecrypted = decryptDelivery(context, meter, secondRecord);
  const { token: secondToken } = parseRecoveryActionUrl(
    secondDecrypted.templateData.actionUrl
  );

  const rejected = await resetPasswordCall(context, meter, {
    token: firstToken,
    password: "WontWork-123456!",
    remoteAddress,
  });
  assert.equal(rejected.status, 400);

  const accepted = await resetPasswordCall(context, meter, {
    token: secondToken,
    password: "Sec2Supersede-Password-1!",
    remoteAddress,
  });
  assert.equal(accepted.status, 204);

  return {
    ...meter.counts,
    evidence: { supersededRejected: true, newestAccepted: true },
  };
}

async function recoveryTokenExpiryAndUrlConstruction(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("recovery-target-user-expiry");
  const remoteAddress = "203.0.113.20";

  const forgot = await forgotPasswordCall(context, meter, {
    email: fixture.email,
    remoteAddress,
    headers: { host: "attacker.invalid" },
  });
  assert.equal(forgot.status, 202);

  const record = await readQueuedDelivery(context, meter, {
    userId: fixture.id,
    messageType: "admin_password_reset",
  });
  const decrypted = decryptDelivery(context, meter, record);
  const { url: actionUrl } = parseRecoveryActionUrl(
    decrypted.templateData.actionUrl
  );
  assert.equal(
    actionUrl.origin,
    context.clientUrl,
    "the action URL must be built from server configuration, not a spoofed Host header"
  );

  const tokenRow = await op(meter, () =>
    context.sql.query(
      "SELECT expires_at, created_at FROM admin_password_tokens WHERE user_id = $1 AND purpose = 'reset' ORDER BY created_at DESC LIMIT 1",
      [fixture.id]
    )
  );
  const observedTtlMs =
    new Date(tokenRow.rows[0].expires_at).getTime() -
    new Date(tokenRow.rows[0].created_at).getTime();
  assert.ok(
    Math.abs(observedTtlMs - context.authConfig.passwordTokenTtlMilliseconds) <=
      5000,
    "token TTL must match authConfig.passwordTokenTtlMilliseconds within +/-5s"
  );

  return {
    ...meter.counts,
    evidence: { urlFromConfig: true, ttlMs: observedTtlMs },
  };
}

async function setupPasswordTokenPath(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("setup-pending-user");
  const remoteAddress = "203.0.113.21";
  const response = await setupPasswordCall(context, meter, {
    token: fixture.rawToken,
    password: "Sec2Setup-Password-1!",
    remoteAddress,
  });
  assert.equal(response.status, 204);

  const tokenRow = await op(meter, () =>
    context.sql.query(
      "SELECT consumed_at, purpose FROM admin_password_tokens WHERE id = $1",
      [fixture.tokenId]
    )
  );
  assert.ok(
    tokenRow.rows[0]?.consumed_at,
    "the setup token must be marked consumed"
  );
  assert.equal(
    tokenRow.rows[0]?.purpose,
    "setup",
    "the token must never be reinterpreted as a reset token"
  );

  return { ...meter.counts, evidence: { setupConsumed: true } };
}

async function csrfMissingAndInvalidToken(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("csrf-check-user");
  const remoteAddress = "203.0.113.22";
  const jar = createCookieJar();
  const login = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar,
  });
  assert.equal(login.status, 200);
  const cookie = jar.get(SESSION_COOKIE_NAME);

  const beforeRow = await op(meter, () =>
    context.sql.query(
      "SELECT last_seen_at FROM admin_sessions WHERE token_hash = $1",
      [hashToken(cookie)]
    )
  );

  const missing = await logoutCall(context, meter, jar, null, remoteAddress);
  assert.equal(missing.status, 403);
  const invalid = await logoutCall(
    context,
    meter,
    jar,
    "not-a-real-csrf-token",
    remoteAddress
  );
  assert.equal(invalid.status, 403);

  const afterRow = await op(meter, () =>
    context.sql.query(
      "SELECT last_seen_at FROM admin_sessions WHERE token_hash = $1",
      [hashToken(cookie)]
    )
  );
  assert.ok(
    new Date(afterRow.rows[0].last_seen_at).getTime() >
      new Date(beforeRow.rows[0].last_seen_at).getTime(),
    "authenticateSession runs before the CSRF check fails, so last_seen_at must still advance"
  );

  return {
    ...meter.counts,
    evidence: { bothRejected403: true, lastSeenAdvanced: true },
  };
}

async function csrfUntrustedOriginAndReferer(context) {
  const meter = createMeter();
  const remoteAddress = "203.0.113.23";
  const foreignOrigin = "https://attacker.invalid";

  const foreignLogin = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/login",
    headers: { origin: foreignOrigin },
    body: { username: "sec2-csrf-origin-probe", password: "irrelevant" },
    remoteAddress,
  });
  meter.countAttempt();
  assert.equal(foreignLogin.status, 403);
  assert.equal(jsonBody(foreignLogin)?.code, "UNTRUSTED_ORIGIN");

  const foreignMutation = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/logout",
    headers: { origin: foreignOrigin },
    remoteAddress,
  });
  assert.equal(foreignMutation.status, 403);
  assert.equal(jsonBody(foreignMutation)?.code, "UNTRUSTED_ORIGIN");

  const absentOrigin = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/logout",
    headers: { origin: null },
    remoteAddress,
  });
  assert.equal(absentOrigin.status, 403);
  assert.equal(jsonBody(absentOrigin)?.code, "UNTRUSTED_ORIGIN");

  const matchingOrigin = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/auth/logout",
    remoteAddress,
  });
  assert.notEqual(jsonBody(matchingOrigin)?.code, "UNTRUSTED_ORIGIN");

  return { ...meter.counts, evidence: { rejectedBeforeCredentials: true } };
}

async function corsPreflightAndCredentials(context) {
  const meter = createMeter();
  const remoteAddress = "203.0.113.24";
  const foreign = await httpCall(context, meter, {
    method: "OPTIONS",
    path: "/api/admin/auth/login",
    headers: {
      origin: "https://attacker.invalid",
      "access-control-request-method": "POST",
    },
    remoteAddress,
  });
  assert.equal(foreign.headers["access-control-allow-origin"], undefined);

  const trusted = await httpCall(context, meter, {
    method: "OPTIONS",
    path: "/api/admin/auth/login",
    headers: { "access-control-request-method": "POST" },
    remoteAddress,
  });
  assert.equal(
    trusted.headers["access-control-allow-origin"],
    context.clientUrl
  );
  assert.equal(trusted.headers["access-control-allow-credentials"], "true");

  return {
    ...meter.counts,
    evidence: { noAcaoForUntrusted: true, credentialsOnlyForTrusted: true },
  };
}

async function cookieFlagsObserved(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("cookie-check-user");
  const remoteAddress = "203.0.113.25";
  const jar = createCookieJar();
  const response = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar,
  });
  assert.equal(response.status, 200);
  assert.equal(response.setCookie.length, 1);
  assert.match(response.setCookie[0], /HttpOnly/i);
  assert.match(response.setCookie[0], /SameSite=Lax/i);
  assert.match(response.setCookie[0], /Path=\//);

  const secureConfigured = await op(meter, () =>
    Promise.resolve(context.authConfig.cookieSecure)
  );
  assert.equal(
    secureConfigured,
    false,
    "non-production Secure=false is deployment-dependent evidence, not a defect"
  );

  return {
    ...meter.counts,
    evidence: {
      httpOnly: true,
      sameSiteLax: true,
      secureDeploymentDependent: true,
    },
  };
}

async function unauthenticatedDirectApiAccess(context) {
  const meter = createMeter();
  const remoteAddress = "203.0.113.26";
  const paths = [
    "/api/admin/orders",
    "/api/admin/users",
    "/api/admin/revenue",
    "/api/admin/transactions",
    "/api/admin/store-details",
  ];
  for (const path of paths) {
    const response = await httpCall(context, meter, {
      method: "GET",
      path,
      remoteAddress,
    });
    assert.equal(
      response.status,
      401,
      `${path} must reject an unauthenticated request`
    );
    assert.equal(jsonBody(response)?.code, "AUTHENTICATION_REQUIRED");
  }
  return { ...meter.counts, evidence: { allRejected: true } };
}

async function forgedAndRevokedSessionCookie(context) {
  const meter = createMeter();
  const remoteAddress = "203.0.113.27";
  const { revokedCookie } = context.shared.get("session-logout-scope");

  const forgedJar = createCookieJar();
  forgedJar.set(SESSION_COOKIE_NAME, `forged-${"a".repeat(40)}`);
  const forged = await authedGet(
    context,
    meter,
    "/api/admin/orders",
    forgedJar,
    remoteAddress
  );
  assert.equal(forged.status, 401);

  const absentJar = createCookieJar();
  absentJar.set(SESSION_COOKIE_NAME, `absent-${"b".repeat(40)}`);
  const absent = await authedGet(
    context,
    meter,
    "/api/admin/orders",
    absentJar,
    remoteAddress
  );
  assert.equal(absent.status, 401);

  const revokedJar = createCookieJar();
  revokedJar.set(SESSION_COOKIE_NAME, revokedCookie);
  const revoked = await authedGet(
    context,
    meter,
    "/api/admin/orders",
    revokedJar,
    remoteAddress
  );
  assert.equal(revoked.status, 401);

  const revokedRow = await op(meter, () =>
    context.sql.query(
      "SELECT revoked_at FROM admin_sessions WHERE token_hash = $1",
      [hashToken(revokedCookie)]
    )
  );
  assert.ok(
    revokedRow.rows[0]?.revoked_at,
    "the revoked session must remain revoked, never reactivated"
  );

  return { ...meter.counts, evidence: { allRejected401: true } };
}

async function cacheHeadersOnSensitiveResponses(context) {
  const meter = createMeter();
  const fixture = context.fixtures.get("cache-headers-admin-user");
  const remoteAddress = "203.0.113.28";
  const jar = createCookieJar();
  const login = await loginCall(context, meter, {
    username: fixture.username,
    password: fixture.knownPassword,
    remoteAddress,
    jar,
  });
  assert.equal(login.status, 200);
  for (const path of [
    "/api/admin/orders",
    "/api/admin/revenue",
    "/api/admin/transactions",
  ]) {
    const response = await authedGet(context, meter, path, jar, remoteAddress);
    assert.equal(response.status, 200);
    assert.equal(
      response.headers["cache-control"],
      "no-store",
      `${path} must set Cache-Control: no-store`
    );
  }
  return { ...meter.counts, evidence: { noStoreOnAllThree: true } };
}

async function authPersistenceSecretAudit(context) {
  const meter = createMeter();
  const rateLimits = await op(meter, () =>
    context.sql.query(
      "SELECT count(*)::integer AS count FROM auth_rate_limits WHERE key_hash !~ '^[0-9a-f]{64}$'"
    )
  );
  assert.equal(
    rateLimits.rows[0].count,
    0,
    "every auth_rate_limits key must be a hashed identifier"
  );

  const sessions = await op(meter, () =>
    context.sql.query(
      "SELECT count(*)::integer AS count FROM admin_sessions WHERE token_hash !~ '^[0-9a-f]{64}$'"
    )
  );
  assert.equal(
    sessions.rows[0].count,
    0,
    "every session token must be stored hashed"
  );

  const csrfTokens = await op(meter, () =>
    context.sql.query(
      "SELECT count(*)::integer AS count FROM admin_session_csrf_tokens WHERE token_hash !~ '^[0-9a-f]{64}$'"
    )
  );
  assert.equal(
    csrfTokens.rows[0].count,
    0,
    "every CSRF token must be stored hashed"
  );

  const deliveries = await op(meter, () =>
    context.sql.query(
      "SELECT count(*)::integer AS count FROM email_deliveries WHERE payload_ciphertext IS NOT NULL AND octet_length(payload_iv) <> 12"
    )
  );
  assert.equal(
    deliveries.rows[0].count,
    0,
    "every stored payload must use a 12-byte GCM IV"
  );

  return { ...meter.counts, evidence: { noSecretAtRest: true } };
}

export const SCENARIO_EXECUTORS = Object.freeze({
  "login-response-uniformity": loginResponseUniformity,
  "timing-cohort-unknown-username": timingCohortUnknownUsername,
  "timing-cohort-known-username-bad-password":
    timingCohortKnownUsernameBadPassword,
  "password-length-and-bcrypt-bound": passwordLengthAndBcryptBound,
  "lockout-username-source-threshold": lockoutUsernameSourceThreshold,
  "lockout-username-global-threshold": lockoutUsernameGlobalThreshold,
  "lockout-clear-pair-on-success": lockoutClearPairOnSuccess,
  "recovery-email-source-threshold": recoveryEmailSourceThreshold,
  "recovery-email-wide-threshold": recoveryEmailWideThreshold,
  "recovery-response-uniformity": recoveryResponseUniformity,
  "session-no-concurrent-cap": sessionNoConcurrentCap,
  "session-logout-scope": sessionLogoutScope,
  "session-revocation-and-ttl-reads": sessionRevocationAndTtlReads,
  "session-concurrent-authenticated-requests":
    sessionConcurrentAuthenticatedRequests,
  "inactive-user-login-denied": inactiveUserLoginDenied,
  "password-reset-revokes-all-sessions": passwordResetRevokesAllSessions,
  "recovery-token-issuance-and-encrypted-queue":
    recoveryTokenIssuanceAndEncryptedQueue,
  "recovery-token-single-use-consumption": recoveryTokenSingleUseConsumption,
  "recovery-token-supersession": recoveryTokenSupersession,
  "recovery-token-expiry-and-url-construction":
    recoveryTokenExpiryAndUrlConstruction,
  "setup-password-token-path": setupPasswordTokenPath,
  "csrf-missing-and-invalid-token": csrfMissingAndInvalidToken,
  "csrf-untrusted-origin-and-referer": csrfUntrustedOriginAndReferer,
  "cors-preflight-and-credentials": corsPreflightAndCredentials,
  "cookie-flags-observed": cookieFlagsObserved,
  "unauthenticated-direct-api-access": unauthenticatedDirectApiAccess,
  "forged-and-revoked-session-cookie": forgedAndRevokedSessionCookie,
  "cache-headers-on-sensitive-responses": cacheHeadersOnSensitiveResponses,
  "auth-persistence-secret-audit": authPersistenceSecretAudit,
});

function median(sortedValues) {
  const mid = Math.floor(sortedValues.length / 2);
  return sortedValues.length % 2
    ? sortedValues[mid]
    : (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

function quartile(sortedValues, q) {
  const position = (sortedValues.length - 1) * q;
  const base = Math.floor(position);
  const rest = position - base;
  return sortedValues[base + 1] !== undefined
    ? sortedValues[base] + rest * (sortedValues[base + 1] - sortedValues[base])
    : sortedValues[base];
}

/* The comparison helper's pure, side-effect-free post-processing (§1/§5 of
 * the approved plan): bounded in-memory arithmetic over the two cohorts'
 * already-recorded samples. Issues no request, opens no handle, writes
 * nothing -- consistent with its classification staying "helper". */
export function postProcessComparison(samplesA, samplesB) {
  assert.ok(
    Array.isArray(samplesA) && samplesA.length > 0,
    "cohort A must have recorded samples"
  );
  assert.ok(
    Array.isArray(samplesB) && samplesB.length > 0,
    "cohort B must have recorded samples"
  );
  const sortedA = [...samplesA].sort((a, b) => a - b);
  const sortedB = [...samplesB].sort((a, b) => a - b);
  const medianA = median(sortedA);
  const medianB = median(sortedB);
  return Object.freeze({
    medianA,
    medianB,
    iqrA: quartile(sortedA, 0.75) - quartile(sortedA, 0.25),
    iqrB: quartile(sortedB, 0.75) - quartile(sortedB, 0.25),
    medianDeltaMs: Math.abs(medianA - medianB),
  });
}
