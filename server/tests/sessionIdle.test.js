import assert from "node:assert/strict";
import test from "node:test";
import { createAuthService } from "../services/authService.js";
import { createAuthenticateAdmin } from "../middleware/authenticateAdmin.js";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { hashToken } from "../utils/authTokens.js";

const NOW = Date.parse("2026-09-21T12:00:00Z");
const IDLE = 30 * 60_000;

function fixture() {
  const state = {
    lastSeen: NOW - 1000,
    expires: NOW + IDLE,
    revoked: false,
    active: true,
    exists: true,
    role: "admin",
  };
  const calls = [];
  const pool = {
    async query(sql, parameters) {
      calls.push(sql);
      // Check the production SQL's exact strict boundary and every existing
      // guard before modelling its result; no database is opened by this test.
      assert.match(
        sql,
        /session\.last_seen_at > now\(\) - interval '30 minutes'/
      );
      assert.match(sql, /session\.expires_at > now\(\)/);
      assert.match(sql, /session\.revoked_at IS NULL/);
      assert.match(sql, /admin_user\.is_active/);
      assert.match(sql, /session\.user_id = admin_user\.id/);
      assert.match(sql, /admin_user\.role/);
      assert.equal(
        parameters[0],
        sql.includes("session.token_hash = $1")
          ? hashToken("token")
          : "session-id"
      );
      const valid =
        state.exists &&
        state.active &&
        !state.revoked &&
        state.expires > NOW &&
        state.lastSeen > NOW - IDLE;
      if (!valid) return { rowCount: 0, rows: [] };
      if (sql.startsWith("UPDATE")) state.lastSeen = NOW;
      return {
        rowCount: 1,
        rows: [
          {
            session_id: "session-id",
            expires_at: new Date(state.expires),
            id: "user-id",
            role: state.role,
          },
        ],
      };
    },
  };
  const service = createAuthService({
    pool,
    authConfig: {},
    rateLimitService: null,
  });
  return { state, calls, service };
}

for (const mode of ["active", "passive", "websocket"]) {
  test(`idle timeout exact boundary: ${mode}`, async () => {
    for (const age of [IDLE - 1, IDLE, IDLE + 1]) {
      const { state, service, calls } = fixture();
      state.lastSeen = NOW - age;
      const result =
        mode === "websocket"
          ? await service.validateSession("session-id")
          : await service.authenticateSession("token", {
              passive: mode === "passive",
            });
      assert.equal(Boolean(result), age < IDLE);
      assert.equal(
        state.lastSeen,
        mode === "active" && age < IDLE ? NOW : NOW - age
      );
      if (mode !== "active")
        assert.doesNotMatch(calls[0], /UPDATE|SET last_seen_at/);
    }
  });
}

test("idle timeout HTTP activity marker preserves authentication and role revalidation", async () => {
  const { state, service, calls } = fixture();
  const authenticate = createAuthenticateAdmin({
    authService: service,
    cookieName: "session",
  });
  const request = (marker, destination) => ({
    method: "GET",
    cookies: { session: "token" },
    get: (name) => (name === "X-Session-Activity" ? marker : destination),
  });
  const run = (req) => new Promise((resolve) => authenticate(req, {}, resolve));

  const active = request(undefined);
  assert.equal(await run(active), undefined);
  assert.equal(state.lastSeen, NOW);
  state.lastSeen = NOW - 1000;
  state.role = "staff";
  const passive = request("passive");
  assert.equal(await run(passive), undefined);
  assert.equal(state.lastSeen, NOW - 1000);
  assert.equal(passive.adminUser.role, "staff");
  assert.doesNotMatch(calls.at(-1), /UPDATE/);
  assert.equal(await run(request(undefined, "image")), undefined);
  assert.equal(state.lastSeen, NOW - 1000);
  const mutation = request(undefined, "image");
  mutation.method = "POST";
  assert.equal(await run(mutation), undefined);
  assert.equal(state.lastSeen, NOW);
  state.lastSeen = NOW - 1000;
  assert.equal(
    await new Promise((resolve) =>
      authorizeRoles("admin")(passive, {}, resolve)
    ).then((error) => error.status),
    403
  );
  assert.equal(
    await new Promise((resolve) =>
      authorizeRoles("admin", "staff")(passive, {}, resolve)
    ),
    undefined
  );

  for (const [key, value] of [
    ["exists", false],
    ["active", false],
    ["revoked", true],
    ["expires", NOW],
    ["lastSeen", NOW - IDLE],
  ]) {
    const before = state[key];
    state[key] = value;
    const denied = request("passive");
    assert.equal((await run(denied)).status, 401);
    assert.equal(denied.adminUser, undefined);
    state[key] = before;
  }
  const missing = request("passive");
  missing.cookies = {};
  assert.equal((await run(missing)).status, 401);
});
