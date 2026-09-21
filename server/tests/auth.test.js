import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";
import {
  getPasswordMetrics,
  normalizeEmail,
  normalizeUsername,
  validatePassword,
  validateUsername,
} from "../utils/validation.js";
import { createAuthService } from "../services/authService.js";
import {
  createLoginRateLimitService,
  createPasswordRecoveryRateLimitService,
} from "../services/loginRateLimitService.js";

test("realtime session authentication enforces active, unrevoked, unexpired sessions", async () => {
  const calls = [];
  const row = {
    session_id: "11111111-1111-4111-8111-111111111111",
    expires_at: new Date("2026-09-10T12:00:00.000Z"),
    id: "22222222-2222-4222-8222-222222222222",
    name: "Realtime Admin",
    username: "realtime.admin",
    email: "admin@example.test",
    role: "admin",
  };
  const pool = {
    async query(sql, parameters) {
      calls.push({ sql, parameters });
      return { rows: [row], rowCount: 1 };
    },
  };
  const service = createAuthService({
    pool,
    authConfig: { bcryptCost: 4 },
    rateLimitService: null,
  });

  assert.equal(await service.authenticateSession(null), null);
  assert.equal(calls.length, 0);
  const authenticated = await service.authenticateSession("private-token");
  assert.equal(authenticated.sessionId, row.session_id);
  assert.equal(authenticated.user.id, row.id);
  assert.equal(authenticated.user.role, "admin");
  assert.match(calls[0].sql, /session\.revoked_at IS NULL/);
  assert.match(calls[0].sql, /session\.expires_at > now\(\)/);
  assert.match(calls[0].sql, /admin_user\.is_active/);
  assert.match(calls[0].sql, /SET last_seen_at = now\(\)/);
  assert.match(calls[0].parameters[0], /^[0-9a-f]{64}$/);
  assert.notEqual(calls[0].parameters[0], "private-token");

  const validated = await service.validateSession(row.session_id);
  assert.equal(validated.sessionId, row.session_id);
  assert.equal(calls[1].parameters[0], row.session_id);
  assert.match(calls[1].sql, /session\.revoked_at IS NULL/);
  assert.match(calls[1].sql, /session\.expires_at > now\(\)/);
  assert.match(calls[1].sql, /admin_user\.is_active/);
  assert.match(
    calls[1].sql,
    /session\.last_seen_at > now\(\) - interval '30 minutes'/
  );
  assert.doesNotMatch(calls[1].sql, /UPDATE|SET last_seen_at/);

  pool.query = async () => ({ rows: [], rowCount: 0 });
  assert.equal(await service.authenticateSession("expired-or-revoked"), null);
  assert.equal(await service.validateSession(row.session_id), null);
});

test("password validation accepts 72 ASCII bytes and rejects 73", () => {
  assert.equal(validatePassword("a".repeat(72)), "a".repeat(72));
  assert.throws(() => validatePassword("a".repeat(73)), /72 UTF-8 bytes/);
});

test("password validation measures Unicode graphemes and exact UTF-8 bytes", () => {
  const password = "é".repeat(12);
  assert.deepEqual(getPasswordMetrics(password), {
    graphemeCount: 12,
    byteLength: 24,
  });
  assert.equal(validatePassword(password), password);
  assert.throws(() => validatePassword("😀".repeat(19)), /72 UTF-8 bytes/);
});

test("password validation does not trim or normalize", () => {
  const combining = "e\u0301".repeat(12);
  assert.equal(getPasswordMetrics(combining).graphemeCount, 12);
  assert.equal(validatePassword(combining), combining);
  assert.notEqual(combining, combining.normalize("NFC"));
});

test("email normalization trims and lowercases only email identifiers", () => {
  assert.equal(normalizeEmail("  ADMIN@Example.COM "), "admin@example.com");
});

test("username normalization and validation enforce the approved contract", () => {
  assert.equal(normalizeUsername("  Team.Member-2  "), "team.member-2");
  for (const username of ["ali", "staff.01", "beauty_team", "manager-2"]) {
    assert.equal(validateUsername(username), username);
  }
  for (const username of [
    "ab",
    "_staff",
    "staff-",
    "staff..one",
    "téam",
    "a".repeat(33),
    "admin",
    "cosmic_beauty",
  ]) {
    assert.throws(() => validateUsername(username), /Username|reserved/);
  }
});

test("login normalizes usernames and does not query by email", async () => {
  const calls = [];
  const rateCalls = [];
  const pool = {
    async query(sql, parameters) {
      calls.push({ sql, parameters });
      if (sql.includes("FROM admin_users")) return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO audit_events")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const service = createAuthService({
    pool,
    authConfig: { bcryptCost: 4 },
    rateLimitService: {
      async assertAllowed(...args) {
        rateCalls.push(["allowed", ...args]);
      },
      async recordFailure(...args) {
        rateCalls.push(["failure", ...args]);
      },
      async clearPair() {
        throw new Error("A failed login must not clear its limiter");
      },
    },
  });

  await assert.rejects(
    service.login({
      username: "  Team.Member  ",
      password: "incorrect passphrase",
      sourceAddress: "test-source",
    }),
    (error) =>
      error.status === 401 &&
      error.code === "INVALID_CREDENTIALS" &&
      error.message === "Unable to sign in with those credentials"
  );

  assert.match(calls[0].sql, /WHERE username = \$1/);
  assert.doesNotMatch(calls[0].sql, /WHERE email/);
  assert.deepEqual(calls[0].parameters, ["team.member"]);
  assert.deepEqual(rateCalls, [
    ["allowed", "team.member", "test-source"],
    ["failure", "team.member", "test-source"],
  ]);
});

test("successful username login preserves sessions and returns username and email", async () => {
  const password = "valid test passphrase";
  const passwordHash = await bcrypt.hash(password, 4);
  const transactionQueries = [];
  let released = false;
  const client = {
    async query(sql) {
      transactionQueries.push(sql);
      return { rows: [], rowCount: 1 };
    },
    release() {
      released = true;
    },
  };
  const rateCalls = [];
  const service = createAuthService({
    pool: {
      async query(sql, parameters) {
        assert.match(sql, /FROM admin_users WHERE username = \$1/);
        assert.deepEqual(parameters, ["team.member"]);
        return {
          rows: [
            {
              id: "user-id",
              name: "Team Member",
              username: "team.member",
              email: "team@example.test",
              role: "staff",
              password_hash: passwordHash,
              is_active: true,
            },
          ],
          rowCount: 1,
        };
      },
      connect: async () => client,
    },
    authConfig: { bcryptCost: 4, sessionTtlMilliseconds: 60_000 },
    rateLimitService: {
      async assertAllowed(...args) {
        rateCalls.push(["allowed", ...args]);
      },
      async recordFailure() {
        throw new Error("A successful login must not record a failure");
      },
      async clearPair(...args) {
        rateCalls.push(["clear", ...args]);
      },
    },
  });

  const result = await service.login({
    username: " TEAM.MEMBER ",
    password,
    sourceAddress: "test-source",
  });
  assert.deepEqual(result.user, {
    id: "user-id",
    name: "Team Member",
    username: "team.member",
    email: "team@example.test",
    role: "staff",
  });
  assert.equal(typeof result.sessionToken, "string");
  assert.equal(typeof result.csrfToken, "string");
  assert.ok(transactionQueries.includes("BEGIN"));
  assert.ok(transactionQueries.includes("COMMIT"));
  assert.equal(released, true);
  assert.deepEqual(rateCalls, [
    ["allowed", "team.member", "test-source"],
    ["clear", "team.member", "test-source"],
  ]);
});

test("an email-shaped login identifier receives the generic failure", async () => {
  const service = createAuthService({
    pool: {
      async query(sql) {
        if (sql.includes("FROM admin_users")) return { rows: [], rowCount: 0 };
        if (sql.includes("INSERT INTO audit_events")) {
          return { rows: [], rowCount: 1 };
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
    },
    authConfig: { bcryptCost: 4 },
    rateLimitService: {
      assertAllowed: async () => {},
      recordFailure: async () => {},
      clearPair: async () => {},
    },
  });
  await assert.rejects(
    service.login({
      username: "person@example.test",
      password: "incorrect passphrase",
      sourceAddress: "test-source",
    }),
    (error) => error.status === 401 && error.code === "INVALID_CREDENTIALS"
  );
});

test("login throttling uses username scopes and approved limits", async () => {
  const queries = [];
  const service = createLoginRateLimitService({
    pool: {
      async query(sql, parameters) {
        queries.push({ sql, parameters });
        return { rows: [], rowCount: 0 };
      },
    },
    hmacKey: "x".repeat(32),
  });
  await service.assertAllowed("team.member", "test-source");
  await service.recordFailure("team.member", "test-source");
  await service.clearPair("team.member", "test-source");

  const inserts = queries.filter(({ sql }) =>
    sql.includes("INSERT INTO auth_rate_limits")
  );
  assert.equal(inserts.length, 2);
  assert.deepEqual(
    inserts.map(({ parameters }) => parameters.slice(1)),
    [
      ["username", 15, 10],
      ["username_source", 15, 5],
    ]
  );
  assert.match(queries.at(-1).sql, /DELETE FROM auth_rate_limits/);
  assert.equal(queries.at(-1).parameters[0], inserts[1].parameters[0]);
});

test("password recovery throttling uses retained email scopes and approved limits", async () => {
  const queries = [];
  const service = createPasswordRecoveryRateLimitService({
    pool: {
      async query(sql, parameters) {
        queries.push({ sql, parameters });
        return { rows: [], rowCount: 0 };
      },
    },
    hmacKey: "x".repeat(32),
  });
  await service.assertAllowed("person@example.test", "test-source");
  await service.recordAttempt("person@example.test", "test-source");

  const inserts = queries.filter(({ sql }) =>
    sql.includes("INSERT INTO auth_rate_limits")
  );
  assert.deepEqual(
    inserts.map(({ parameters }) => parameters.slice(1)),
    [
      ["email", 30, 5],
      ["email_source", 30, 3],
    ]
  );
  assert.equal(
    inserts.some(({ parameters }) =>
      parameters.some((value) => value === "person@example.test")
    ),
    false
  );
});

test("self-service reset revokes sessions only after successful token consumption", async () => {
  const invalidQueries = [];
  const invalidClient = {
    async query(sql) {
      invalidQueries.push(sql);
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rowCount: 0 };
      if (sql.includes("FROM admin_password_tokens")) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected invalid-token query: ${sql}`);
    },
    release() {},
  };
  const invalidService = createAuthService({
    pool: { connect: async () => invalidClient },
    authConfig: { bcryptCost: 4 },
    rateLimitService: {},
  });
  await assert.rejects(
    invalidService.consumePasswordToken({
      token: "invalid-token",
      password: "valid reset passphrase",
      purpose: "reset",
    }),
    (error) => error.code === "INVALID_TOKEN"
  );
  assert.equal(
    invalidQueries.some((sql) => sql.includes("UPDATE admin_sessions")),
    false
  );

  const successfulQueries = [];
  const successfulClient = {
    async query(sql) {
      successfulQueries.push(sql);
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("FROM admin_password_tokens")) {
        return {
          rows: [{ id: "password-token", user_id: "target-user" }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const successfulService = createAuthService({
    pool: { connect: async () => successfulClient },
    authConfig: { bcryptCost: 4 },
    rateLimitService: {},
  });
  await successfulService.consumePasswordToken({
    token: "valid-token",
    password: "valid reset passphrase",
    purpose: "reset",
  });
  const consumedIndex = successfulQueries.findIndex((sql) =>
    sql.includes("SET consumed_at")
  );
  const revokedIndex = successfulQueries.findIndex((sql) =>
    sql.includes("UPDATE admin_sessions")
  );
  assert.ok(consumedIndex >= 0);
  assert.ok(revokedIndex > consumedIndex);
});
