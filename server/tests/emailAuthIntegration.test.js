import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../app.js";
import {
  createAdminAuthController,
  PASSWORD_RESET_REQUEST_MESSAGE,
} from "../controllers/adminAuthController.js";
import { createAdminUserService } from "../services/adminUserService.js";
import { createGetClientAddress } from "../utils/clientAddress.js";

function responseRecorder() {
  return {
    statusCode: null,
    body: null,
    status(value) {
      this.statusCode = value;
      return this;
    },
    json(value) {
      this.body = value;
    },
  };
}

function recoveryService({ matched, enqueueError = null }) {
  const queries = [];
  const limiterCalls = [];
  const queued = [];
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT id,name,email,password_hash")) {
        return matched
          ? {
              rows: [
                {
                  id: "matched-user",
                  name: "Matched User",
                  email: "matched@example.test",
                  password_hash: "existing-hash",
                },
              ],
              rowCount: 1,
            }
          : { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
    passwordRecoveryRateLimitService: {
      async assertAllowed(...input) {
        limiterCalls.push(["allowed", ...input]);
      },
      async recordAttempt(...input) {
        limiterCalls.push(["attempt", ...input]);
      },
    },
    emailDeliveryService: {
      async enqueue(_client, input) {
        if (enqueueError) throw enqueueError;
        queued.push(input);
      },
    },
  });
  return { service, queries, limiterCalls, queued };
}

test("forgot-password always returns the same generic accepted response", async () => {
  for (const matched of [true, false]) {
    const fixture = recoveryService({ matched });
    const controller = createAdminAuthController({
      authService: {},
      adminUserService: fixture.service,
      authConfig: { cookieSecure: false, cookieSameSite: "lax" },
      getClientAddress: createGetClientAddress({ trustProxyMode: "none" }),
    });
    const response = responseRecorder();
    await controller.forgotPassword(
      {
        body: { email: " MATCHED@EXAMPLE.TEST " },
        socket: { remoteAddress: "203.0.113.7" },
      },
      response,
      (error) => {
        throw error;
      }
    );
    assert.equal(response.statusCode, 202);
    assert.deepEqual(response.body, {
      message: PASSWORD_RESET_REQUEST_MESSAGE,
    });
    assert.deepEqual(fixture.limiterCalls, [
      ["allowed", "matched@example.test", "203.0.113.7"],
      ["attempt", "matched@example.test", "203.0.113.7"],
    ]);
    assert.equal(fixture.queued.length, matched ? 1 : 0);
  }
});

test("forgot-password hides throttling and disabled delivery behind the generic response", async () => {
  const originalConsoleError = console.error;
  const logged = [];
  console.error = (...values) => logged.push(values);
  try {
    for (const code of ["PASSWORD_RESET_THROTTLED", "EMAIL_UNAVAILABLE"]) {
      const controller = createAdminAuthController({
        authService: {},
        adminUserService: {
          async requestPasswordReset() {
            const error = new Error("private internal state");
            error.code = code;
            throw error;
          },
        },
        authConfig: { cookieSecure: false, cookieSameSite: "lax" },
        getClientAddress: createGetClientAddress({ trustProxyMode: "none" }),
      });
      const response = responseRecorder();
      let forwarded;
      await controller.forgotPassword(
        {
          body: { email: "synthetic@example.test" },
          socket: { remoteAddress: "203.0.113.7" },
        },
        response,
        (error) => {
          forwarded = error;
        }
      );
      assert.equal(forwarded, undefined);
      assert.equal(response.statusCode, 202);
      assert.deepEqual(response.body, {
        message: PASSWORD_RESET_REQUEST_MESSAGE,
      });
    }
    assert.deepEqual(logged, [
      ["Password reset request was not accepted"],
      ["Password reset request was not accepted"],
    ]);
  } finally {
    console.error = originalConsoleError;
  }
});

test("matching recovery queues an encrypted-outbox contract without revoking sessions", async () => {
  const fixture = recoveryService({ matched: true });
  await fixture.service.requestPasswordReset({
    email: "matched@example.test",
    sourceAddress: "test-source",
  });
  assert.equal(fixture.queued.length, 1);
  assert.equal(fixture.queued[0].messageType, "admin_password_reset");
  assert.equal(fixture.queued[0].recipientEmail, "matched@example.test");
  assert.match(
    fixture.queued[0].templateData.actionUrl,
    /\/admin\/reset-password#token=/
  );
  assert.equal(fixture.queued[0].adminUserId, "matched-user");
  assert.equal(
    fixture.queries.some(({ sql }) => sql.includes("UPDATE admin_sessions")),
    false
  );
  assert.ok(
    fixture.queries.some(
      ({ sql, parameters }) =>
        sql.includes("INSERT INTO audit_events") &&
        parameters.includes("auth.password_reset_requested")
    )
  );
});

test("forgot-password hides eligible-account queue failures", async () => {
  const originalConsoleError = console.error;
  const logged = [];
  console.error = (...values) => logged.push(values);
  try {
    const fixture = recoveryService({
      matched: true,
      enqueueError: new Error("synthetic outbox failure"),
    });
    await fixture.service.requestPasswordReset({
      email: "matched@example.test",
      sourceAddress: "test-source",
    });
    assert.ok(fixture.queries.some(({ sql }) => sql === "ROLLBACK"));
    assert.equal(
      fixture.queries.some(({ sql }) => sql.includes("UPDATE admin_sessions")),
      false
    );
    assert.deepEqual(logged, [["Password reset request could not be queued"]]);
  } finally {
    console.error = originalConsoleError;
  }
});

test("invalid forgot-password identifiers use a generic limiter and lookup key", async () => {
  const fixture = recoveryService({ matched: false });
  await fixture.service.requestPasswordReset({
    email: "not an email",
    sourceAddress: "test-source",
  });
  assert.deepEqual(fixture.limiterCalls, [
    ["allowed", "invalid-password-recovery@example.invalid", "test-source"],
    ["attempt", "invalid-password-recovery@example.invalid", "test-source"],
  ]);
  const lookup = fixture.queries.find(({ sql }) =>
    sql.includes("WHERE email=$1")
  );
  assert.deepEqual(lookup.parameters, [
    "invalid-password-recovery@example.invalid",
  ]);
});

test("forgot-password requires trusted JSON before its generic accepted response", async () => {
  let poolQueries = 0;
  const client = {
    async query(sql) {
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("SELECT id,name,email,password_hash")) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected transaction query: ${sql}`);
    },
    release() {},
  };
  const pool = {
    async query(sql) {
      poolQueries += 1;
      if (sql.includes("SELECT blocked_until")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO auth_rate_limits")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return client;
    },
  };
  const app = createApp({
    clientUrl: "http://localhost:5173",
    pool,
    authConfig: {
      bcryptCost: 4,
      cookieSameSite: "lax",
      cookieSecure: false,
      passwordTokenTtlMilliseconds: 60_000,
      rateLimitHmacKey: "x".repeat(32),
      sessionTtlMilliseconds: 60_000,
    },
    imageStorage: {
      initialize: async () => {},
      put: async () => {},
      read: async () => Buffer.alloc(0),
      delete: async () => {},
      exists: async () => false,
    },
    emailProvider: { verifyWebhook() {} },
    emailDeliveryService: { enqueue: async () => {} },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const foreign = await fetch(`${baseUrl}/api/admin/auth/forgot-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://foreign.example",
      },
      body: JSON.stringify({ email: "person@example.test" }),
    });
    assert.equal(foreign.status, 403);
    assert.equal(poolQueries, 0);

    const invalidType = await fetch(
      `${baseUrl}/api/admin/auth/forgot-password`,
      {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          Origin: "http://localhost:5173",
        },
        body: "person@example.test",
      }
    );
    assert.equal(invalidType.status, 415);
    assert.equal(poolQueries, 0);

    const accepted = await fetch(`${baseUrl}/api/admin/auth/forgot-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:5173",
      },
      body: JSON.stringify({ email: "person@example.test" }),
    });
    assert.equal(accepted.status, 202);
    assert.deepEqual(await accepted.json(), {
      message: PASSWORD_RESET_REQUEST_MESSAGE,
    });
    assert.equal(poolQueries, 3);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
