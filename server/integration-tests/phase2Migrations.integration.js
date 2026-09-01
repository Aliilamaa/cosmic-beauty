import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bcrypt from "bcryptjs";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createApp } from "../app.js";
import { createId, createOpaqueToken, hashToken } from "../utils/authTokens.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
const REQUIRED_ROLE = "cosmic_beauty_app";
if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE
) {
  throw new Error("Disposable database safety marker is missing or invalid");
}

const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const migrationsDirectory = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);
const migrationCount = (
  await readdir(migrationsDirectory, { withFileTypes: true })
).filter((entry) => entry.isFile() && /^\d+.*\.js$/i.test(entry.name)).length;
const pool = new pg.Pool(databaseUrl);

async function migrate(direction, count) {
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction,
    count,
    checkOrder: true,
    verbose: false,
  });
}

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.once("error", reject);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function sessionCookie(response) {
  return response.headers.get("set-cookie")?.split(";", 1)[0];
}

async function expectUsernameConstraintFailure(callback, constraintName) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assert.rejects(callback(client), constraintName);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

const imageStorage = Object.freeze({
  initialize: async () => {},
  put: async () => {},
  read: async () => Buffer.alloc(0),
  delete: async () => {},
  exists: async () => false,
});

test("Phase 2 migrations pass up, constraints, down, and up", async () => {
  try {
    const identity = await pool.query(
      "SELECT current_database() database_name, current_user role_name"
    );
    assert.equal(identity.rows[0].database_name, REQUIRED_DATABASE);
    assert.equal(identity.rows[0].role_name, REQUIRED_ROLE);
    assert.equal(process.env.CONFIRM_DISPOSABLE_DATABASE, REQUIRED_DATABASE);
    assert.equal(
      (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
        .rows[0].count,
      migrationCount,
      "every migration on disk is applied before the lifecycle runs"
    );
    await migrate("down", migrationCount);
    await migrate("up", 5);
    await pool.query(
      `INSERT INTO admin_users (id, name, email, role)
       VALUES ($1, 'Migration 006 Guard', 'migration-006-guard@example.test', 'admin')`,
      [createId()]
    );
    await assert.rejects(
      migrate("up", 1),
      /Migration 006 requires admin_users to be empty/
    );
    await migrate("down", 5);
    await migrate("up");
    const tables = await pool.query(
      `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      [
        [
          "admin_users",
          "admin_sessions",
          "admin_session_csrf_tokens",
          "admin_password_tokens",
          "auth_rate_limits",
          "audit_events",
          "store_details",
        ],
      ]
    );
    assert.equal(tables.rowCount, 7);
    const usernameConstraints = await pool.query(
      `SELECT conname FROM pg_constraint
       WHERE conrelid = 'admin_users'::regclass
         AND conname LIKE 'admin_users_username_%'
       ORDER BY conname`
    );
    assert.deepEqual(
      usernameConstraints.rows.map(({ conname }) => conname),
      [
        "admin_users_username_format_check",
        "admin_users_username_key",
        "admin_users_username_normalized_check",
        "admin_users_username_not_null",
        "admin_users_username_reserved_check",
      ]
    );

    await expectUsernameConstraintFailure(
      (client) =>
        client.query(
          `INSERT INTO admin_users (id, name, username, email, role)
           VALUES ($1, 'Uppercase Username', 'Upper.Name', 'uppercase@example.test', 'staff')`,
          [createId()]
        ),
      /admin_users_username_(format|normalized)_check/
    );
    await expectUsernameConstraintFailure(
      (client) =>
        client.query(
          `INSERT INTO admin_users (id, name, username, email, role)
           VALUES ($1, 'Malformed Username', 'bad..name', 'malformed@example.test', 'staff')`,
          [createId()]
        ),
      /admin_users_username_format_check/
    );
    await expectUsernameConstraintFailure(
      (client) =>
        client.query(
          `INSERT INTO admin_users (id, name, username, email, role)
           VALUES ($1, 'Reserved Username', 'admin', 'reserved@example.test', 'staff')`,
          [createId()]
        ),
      /admin_users_username_reserved_check/
    );
    await expectUsernameConstraintFailure(async (client) => {
      await client.query(
        `INSERT INTO admin_users (id, name, username, email, role)
         VALUES ($1, 'Unique Username One', 'unique.name', 'unique-one@example.test', 'staff')`,
        [createId()]
      );
      await client.query(
        `INSERT INTO admin_users (id, name, username, email, role)
         VALUES ($1, 'Unique Username Two', 'unique.name', 'unique-two@example.test', 'staff')`,
        [createId()]
      );
    }, /admin_users_username_key/);

    const firstAdmin = createId();
    const secondAdmin = createId();
    await pool.query(
      `INSERT INTO admin_users (id, name, username, email, role)
       VALUES ($1, 'First Admin', 'phase2_first_admin', 'first@example.test', 'admin'),
              ($2, 'Second Admin', 'phase2_second_admin', 'second@example.test', 'admin')`,
      [firstAdmin, secondAdmin]
    );
    const firstClient = await pool.connect();
    const secondClient = await pool.connect();
    try {
      await Promise.all([
        firstClient.query("BEGIN"),
        secondClient.query("BEGIN"),
      ]);
      const demotions = [
        firstClient
          .query("UPDATE admin_users SET role = 'staff' WHERE id = $1", [
            firstAdmin,
          ])
          .then(() => ({ client: firstClient, status: "fulfilled" }))
          .catch((error) => ({
            client: firstClient,
            status: "rejected",
            error,
          })),
        secondClient
          .query("UPDATE admin_users SET role = 'staff' WHERE id = $1", [
            secondAdmin,
          ])
          .then(() => ({ client: secondClient, status: "fulfilled" }))
          .catch((error) => ({
            client: secondClient,
            status: "rejected",
            error,
          })),
      ];
      const firstFinished = await Promise.race(demotions);
      await firstFinished.client.query(
        firstFinished.status === "fulfilled" ? "COMMIT" : "ROLLBACK"
      );
      const outcomes = await Promise.all(demotions);
      const other = outcomes.find(
        ({ client }) => client !== firstFinished.client
      );
      await other.client.query(
        other.status === "fulfilled" ? "COMMIT" : "ROLLBACK"
      );
      assert.equal(
        outcomes.filter(({ status }) => status === "fulfilled").length,
        1
      );
      assert.match(
        outcomes.find(({ status }) => status === "rejected").error.message,
        /final active Admin/
      );
    } finally {
      firstClient.release();
      secondClient.release();
    }
    const activeAdmins = await pool.query(
      "SELECT count(*)::integer AS count FROM admin_users WHERE role = 'admin' AND is_active"
    );
    assert.equal(activeAdmins.rows[0].count, 1);

    const password = "integration passphrase";
    const passwordHash = await bcrypt.hash(password, 12);
    await pool.query(
      `UPDATE admin_users SET password_hash = $1, password_set_at = now()
       WHERE id = ANY($2::uuid[])`,
      [passwordHash, [firstAdmin, secondAdmin]]
    );
    const fixtureUsers = await pool.query(
      `SELECT id, username, email, role FROM admin_users
       WHERE id = ANY($1::uuid[]) ORDER BY role`,
      [[firstAdmin, secondAdmin]]
    );
    const adminUser = fixtureUsers.rows.find(({ role }) => role === "admin");
    const staffUser = fixtureUsers.rows.find(({ role }) => role === "staff");
    const clientUrl = "http://localhost:5173";
    const app = createApp({
      clientUrl,
      pool,
      authConfig: {
        bcryptCost: 12,
        cookieSameSite: "lax",
        cookieSecure: false,
        passwordTokenTtlMilliseconds: 60 * 60 * 1000,
        rateLimitHmacKey: process.env.AUTH_RATE_LIMIT_HMAC_KEY,
        sessionTtlMilliseconds: 8 * 60 * 60 * 1000,
      },
      imageStorage,
    });
    const server = await listen(app);
    const apiUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      const login = async (username, suppliedPassword = password) =>
        fetch(`${apiUrl}/api/admin/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: clientUrl },
          body: JSON.stringify({ username, password: suppliedPassword }),
        });

      const adminLogin = await login(adminUser.username);
      assert.equal(adminLogin.status, 200);
      const adminBody = await adminLogin.json();
      const adminCookie = sessionCookie(adminLogin);
      const setCookie = adminLogin.headers.get("set-cookie");
      assert.ok(adminCookie?.startsWith("cb_admin_session="));
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Lax/i);
      assert.match(setCookie, /Path=\//i);
      assert.match(setCookie, /Expires=/i);
      assert.doesNotMatch(setCookie, /Domain=/i);
      assert.doesNotMatch(setCookie, /;\s*Secure/i);
      assert.equal(typeof adminBody.csrfToken, "string");

      const repeatedAdminLogin = await login(adminUser.username);
      assert.equal(repeatedAdminLogin.status, 200);
      const repeatedAdminBody = await repeatedAdminLogin.json();
      const repeatedAdminCookie = sessionCookie(repeatedAdminLogin);
      assert.notEqual(repeatedAdminCookie, adminCookie);
      assert.notEqual(repeatedAdminBody.csrfToken, adminBody.csrfToken);

      const session = await fetch(`${apiUrl}/api/admin/auth/session`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(session.status, 200);
      const sessionBody = await session.json();
      assert.equal(typeof sessionBody.csrfToken, "string");

      const adminUsers = await fetch(`${apiUrl}/api/admin/users`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(adminUsers.status, 200);

      const staffLogin = await login(staffUser.username);
      assert.equal(staffLogin.status, 200);
      const staffBody = await staffLogin.json();
      const staffCookie = sessionCookie(staffLogin);
      const staffUsers = await fetch(`${apiUrl}/api/admin/users`, {
        headers: { Cookie: staffCookie },
      });
      assert.equal(staffUsers.status, 403);

      const usernamePath = `${apiUrl}/api/admin/users/${staffUser.id}/username`;
      const renameBody = JSON.stringify({
        username: "phase2_renamed_staff",
        currentUsername: staffUser.username,
      });
      const unauthenticatedRename = await fetch(usernamePath, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: clientUrl },
        body: renameBody,
      });
      assert.equal(unauthenticatedRename.status, 401);
      const staffRename = await fetch(usernamePath, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: staffCookie,
          Origin: clientUrl,
          "X-CSRF-Token": staffBody.csrfToken,
        },
        body: renameBody,
      });
      assert.equal(staffRename.status, 403);
      const missingRenameOrigin = await fetch(usernamePath, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          "X-CSRF-Token": sessionBody.csrfToken,
        },
        body: renameBody,
      });
      assert.equal(missingRenameOrigin.status, 403);
      const foreignRenameOrigin = await fetch(usernamePath, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          Origin: "https://untrusted.example",
          "X-CSRF-Token": sessionBody.csrfToken,
        },
        body: renameBody,
      });
      assert.equal(foreignRenameOrigin.status, 403);
      const missingRenameCsrf = await fetch(usernamePath, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          Origin: clientUrl,
        },
        body: renameBody,
      });
      assert.equal(missingRenameCsrf.status, 403);

      const repeatedStaffLogin = await login(staffUser.username);
      assert.equal(repeatedStaffLogin.status, 200);
      const repeatedStaffCookie = sessionCookie(repeatedStaffLogin);
      const renameCandidates = ["phase2_staff_alpha", "phase2_staff_beta"];
      const concurrentRenames = await Promise.all(
        renameCandidates.map(async (username) => {
          const response = await fetch(usernamePath, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Cookie: adminCookie,
              Origin: clientUrl,
              "X-CSRF-Token": sessionBody.csrfToken,
            },
            body: JSON.stringify({
              username,
              currentUsername: staffUser.username,
            }),
          });
          return { response, body: await response.json() };
        })
      );
      assert.deepEqual(
        concurrentRenames.map(({ response }) => response.status).sort(),
        [200, 409]
      );
      const successfulRename = concurrentRenames.find(
        ({ response }) => response.status === 200
      );
      const staleRename = concurrentRenames.find(
        ({ response }) => response.status === 409
      );
      const persistedUsername = successfulRename.body.user.username;
      assert.equal(successfulRename.body.requiresReauthentication, false);
      assert.equal(successfulRename.body.user.role, "staff");
      assert.equal(staleRename.body.code, "USER_CONFLICT");
      assert.equal(renameCandidates.includes(persistedUsername), true);
      const persistedStaff = await pool.query(
        "SELECT username, role FROM admin_users WHERE id = $1",
        [staffUser.id]
      );
      assert.deepEqual(persistedStaff.rows[0], {
        username: persistedUsername,
        role: "staff",
      });
      const revokedStaffSessions = await pool.query(
        `SELECT count(*)::integer count
         FROM admin_sessions
         WHERE user_id = $1 AND revoked_reason = 'username_changed'`,
        [staffUser.id]
      );
      assert.equal(revokedStaffSessions.rows[0].count, 2);
      for (const cookie of [staffCookie, repeatedStaffCookie]) {
        const revokedSession = await fetch(`${apiUrl}/api/admin/auth/session`, {
          headers: { Cookie: cookie },
        });
        assert.equal(revokedSession.status, 401);
      }
      const laterStaleRename = await fetch(usernamePath, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          Origin: clientUrl,
          "X-CSRF-Token": sessionBody.csrfToken,
        },
        body: JSON.stringify({
          username: "phase2_stale_attempt",
          currentUsername: staffUser.username,
        }),
      });
      assert.equal(laterStaleRename.status, 409);
      assert.equal((await laterStaleRename.json()).code, "USER_CONFLICT");
      const renamedStaffLogin = await login(persistedUsername);
      assert.equal(renamedStaffLogin.status, 200);
      const renamedStaffCookie = sessionCookie(renamedStaffLogin);
      const renamedStaffUsers = await fetch(`${apiUrl}/api/admin/users`, {
        headers: { Cookie: renamedStaffCookie },
      });
      assert.equal(renamedStaffUsers.status, 403);

      const missingOrigin = await fetch(`${apiUrl}/api/admin/auth/logout`, {
        method: "POST",
        headers: { Cookie: adminCookie, "X-CSRF-Token": sessionBody.csrfToken },
      });
      assert.equal(missingOrigin.status, 403);
      const foreignOrigin = await fetch(`${apiUrl}/api/admin/auth/logout`, {
        method: "POST",
        headers: {
          Cookie: adminCookie,
          Origin: "https://untrusted.example",
          "X-CSRF-Token": sessionBody.csrfToken,
        },
      });
      assert.equal(foreignOrigin.status, 403);
      const missingCsrf = await fetch(`${apiUrl}/api/admin/auth/logout`, {
        method: "POST",
        headers: { Cookie: adminCookie, Origin: clientUrl },
      });
      assert.equal(missingCsrf.status, 403);
      const logout = await fetch(`${apiUrl}/api/admin/auth/logout`, {
        method: "POST",
        headers: {
          Cookie: adminCookie,
          Origin: clientUrl,
          "X-CSRF-Token": sessionBody.csrfToken,
        },
      });
      assert.equal(logout.status, 204);
      const loggedOutSession = await fetch(`${apiUrl}/api/admin/auth/session`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(loggedOutSession.status, 401);

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const failure = await login("phase2_unknown_user", "wrong passphrase");
        assert.equal(failure.status, 401);
      }
      const unaffectedAccount = await login(adminUser.username);
      assert.equal(unaffectedAccount.status, 200);

      await pool.query(
        `UPDATE admin_users SET is_active = false, deactivated_at = now()
         WHERE id = $1`,
        [staffUser.id]
      );
      const resetToken = createOpaqueToken();
      const resetTokenId = createId();
      await pool.query(
        `INSERT INTO admin_password_tokens
          (id, user_id, purpose, token_hash, expires_at)
         VALUES ($1, $2, 'reset', $3, now() + interval '1 hour')`,
        [resetTokenId, staffUser.id, hashToken(resetToken)]
      );
      const inactiveReset = await fetch(
        `${apiUrl}/api/admin/auth/reset-password`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: clientUrl },
          body: JSON.stringify({
            token: resetToken,
            password: "replacement passphrase",
          }),
        }
      );
      assert.equal(inactiveReset.status, 400);
      const preservedToken = await pool.query(
        `SELECT consumed_at FROM admin_password_tokens WHERE id = $1`,
        [resetTokenId]
      );
      assert.equal(preservedToken.rows[0].consumed_at, null);
    } finally {
      await close(server);
    }
    await assert.rejects(
      pool.query("DELETE FROM admin_users WHERE id = $1", [firstAdmin]),
      /cannot be deleted/
    );

    const auditId = createId();
    await pool.query(
      `INSERT INTO audit_events (id, action, target_type)
       VALUES ($1, 'integration.test', 'test')`,
      [auditId]
    );
    await assert.rejects(
      pool.query("UPDATE audit_events SET action = 'changed' WHERE id = $1", [
        auditId,
      ]),
      /immutable/
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO admin_password_tokens
          (id, user_id, purpose, token_hash, expires_at)
         VALUES ($1, $2, NULL, $3, now() + interval '1 hour')`,
        [createId(), secondAdmin, "a".repeat(64)]
      ),
      /null value/
    );

    await migrate("down", migrationCount);
    const removed = await pool.query(
      "SELECT to_regclass('public.admin_users') AS table_name"
    );
    assert.equal(removed.rows[0].table_name, null);
    await migrate("up");
    const restored = await pool.query(
      "SELECT to_regclass('public.store_details') AS table_name"
    );
    assert.equal(restored.rows[0].table_name, "store_details");
  } finally {
    await pool.end();
  }
});
