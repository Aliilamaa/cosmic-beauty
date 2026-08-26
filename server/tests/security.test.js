import assert from "node:assert/strict";
import test from "node:test";
import { createRequireTrustedOrigin } from "../middleware/requireTrustedOrigin.js";
import { startMaintenanceService } from "../services/maintenanceService.js";
import {
  createOpaqueToken,
  hashToken,
  hmacIdentifier,
} from "../utils/authTokens.js";

test("opaque tokens are random and only stable after hashing", () => {
  const first = createOpaqueToken();
  const second = createOpaqueToken();
  assert.notEqual(first, second);
  assert.equal(hashToken(first).length, 64);
  assert.equal(hmacIdentifier("identifier", "x".repeat(32)).length, 64);
});

test("trusted-origin middleware rejects missing and foreign origins", () => {
  const middleware = createRequireTrustedOrigin("http://localhost:5173");
  for (const origin of [undefined, "https://untrusted.example"]) {
    let received;
    middleware({ get: () => origin }, {}, (error) => {
      received = error;
    });
    assert.equal(received.status, 403);
  }
  let allowed;
  middleware({ get: () => "http://localhost:5173" }, {}, (error) => {
    allowed = error;
  });
  assert.equal(allowed, undefined);
});

test("maintenance cleanup rolls back and releases its client after a query failure", async () => {
  const queries = [];
  let released = false;
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql === "BEGIN") return { rows: [] };
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ acquired: true }] };
      }
      if (sql.includes("WITH doomed"))
        throw new Error("simulated cleanup failure");
      if (sql === "ROLLBACK") return { rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {
      released = true;
    },
  };
  const originalError = console.error;
  console.error = () => {};
  const stop = startMaintenanceService({
    pool: { connect: async () => client },
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(released, true);
    assert.equal(queries.at(-1), "ROLLBACK");
    assert.equal(
      queries.some((sql) => sql.includes("pg_advisory_unlock")),
      false
    );
  } finally {
    stop();
    console.error = originalError;
  }
});

test("password-token cleanup preserves rows referenced by retained email metadata", async () => {
  const queries = [];
  let released = false;
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql === "BEGIN" || sql === "COMMIT") return { rows: [] };
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ acquired: true }] };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {
      released = true;
    },
  };
  const stop = startMaintenanceService({
    pool: { connect: async () => client },
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const passwordCleanup = queries.find((sql) =>
      sql.includes("SELECT id FROM admin_password_tokens")
    );
    assert.match(passwordCleanup, /NOT EXISTS/);
    assert.match(passwordCleanup, /email_deliveries/);
    assert.equal(released, true);
  } finally {
    stop();
  }
});
