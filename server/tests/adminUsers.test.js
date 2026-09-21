import assert from "node:assert/strict";
import test from "node:test";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { createAdminUserController } from "../controllers/adminUserController.js";
import { createAdminUserService } from "../services/adminUserService.js";
import express from "express";
import { createAdminUserRoutes } from "../routes/adminUserRoutes.js";
import { errorHandler } from "../middleware/errorHandler.js";

test("Admin-only middleware accepts Admin and rejects Staff", () => {
  const middleware = authorizeRoles("admin");
  let adminError;
  middleware({ adminUser: { role: "admin" } }, {}, (error) => {
    adminError = error;
  });
  assert.equal(adminError, undefined);
  let staffError;
  middleware({ adminUser: { role: "staff" } }, {}, (error) => {
    staffError = error;
  });
  assert.equal(staffError.status, 403);
});

test("user creation validates username before opening a transaction", async () => {
  let connected = false;
  const service = createAdminUserService({
    pool: {
      async connect() {
        connected = true;
        throw new Error("The database must not be reached");
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  await assert.rejects(
    service.createUser({
      name: "Synthetic Staff",
      username: "admin",
      email: "staff@example.test",
      role: "staff",
      actorUserId: "actor",
      password: "ValidPassword123",
      confirmPassword: "ValidPassword123",
    }),
    (error) => error.status === 422 && error.code === "VALIDATION_ERROR"
  );
  assert.equal(connected, false);
});

/* Inverted from the old direct-password model. Creation now depends on the
   setup email, and that is the point: an account must never exist that
   nobody can claim. The refusal lands before any transaction opens. */
test("user creation refuses before the database when transactional email is off", async () => {
  let connected = false;
  const service = createAdminUserService({
    pool: {
      async connect() {
        connected = true;
        throw new Error("The database must not be reached");
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  await assert.rejects(
    service.createUser({
      name: "Synthetic Staff",
      username: "synthetic.staff",
      email: "staff@example.test",
      role: "staff",
      actorUserId: "actor-user",
    }),
    (error) => error.status === 503 && error.code === "EMAIL_UNAVAILABLE"
  );
  assert.equal(connected, false);
});

test("an Admin account can now be created, and the role is validated", async () => {
  const created = [];
  const service = () =>
    createAdminUserService({
      pool: {
        async connect() {
          return {
            async query(sql, parameters) {
              if (sql.includes("INSERT INTO admin_users"))
                created.push(parameters[4]);
              return { rows: [], rowCount: 1 };
            },
            release() {},
          };
        },
      },
      clientUrl: "http://localhost:5173",
      authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
      emailDeliveryService: { enqueue: async () => ({}) },
    });

  for (const role of ["admin", "staff"]) {
    await service().createUser({
      name: "Synthetic Person",
      username: `synthetic.${role}`,
      email: `${role}@example.test`,
      role,
      actorUserId: "actor-user",
    });
  }
  assert.deepEqual(created, ["admin", "staff"]);

  // Anything outside the two roles is refused before a connection is opened.
  let connected = false;
  const strict = createAdminUserService({
    pool: {
      async connect() {
        connected = true;
        throw new Error("must not connect");
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  await assert.rejects(
    strict.createUser({
      name: "Synthetic Person",
      username: "synthetic.person",
      email: "person@example.test",
      role: "superuser",
      actorUserId: "actor",
    }),
    (error) => error.status === 422 && error.code === "VALIDATION_ERROR"
  );
  assert.equal(connected, false);
});

test("user creation stores canonical username, retains email, and sets no password", async () => {
  const queries = [];
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
    emailDeliveryService: { enqueue: async () => ({}) },
  });
  const result = await service.createUser({
    name: "Synthetic Staff",
    username: " Team.Member ",
    email: " STAFF@Example.Test ",
    role: "staff",
    actorUserId: "actor-user",
  });
  const insert = queries.find(({ sql }) =>
    sql.includes("INSERT INTO admin_users")
  );
  assert.equal(insert.parameters[2], "team.member");
  assert.equal(insert.parameters[3], "staff@example.test");
  assert.equal(result.user.username, "team.member");
  assert.equal(result.user.email, "staff@example.test");

  // No password column is written at all, and the account starts pending.
  assert.equal(insert.sql.includes("password_hash"), false);
  assert.equal(result.user.passwordSetAt, null);
  assert.equal(result.user.isActive, true);

  // A setup token is issued instead, and its URL is never returned to the
  // caller -- it only ever reaches the owner's inbox.
  assert.equal(
    queries.some(({ sql }) => sql.includes("admin_password_tokens")),
    true
  );
  assert.equal(result.setupUrl, undefined);
  assert.equal(JSON.stringify(result).includes("http"), false);
  assert.equal(result.message, "Account created and setup email queued.");
});

test("bootstrap refuses before database access when transactional email is disabled", async () => {
  let connected = false;
  const service = createAdminUserService({
    pool: {
      async connect() {
        connected = true;
        throw new Error("Database access was not expected");
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  await assert.rejects(
    service.createBootstrapUser({
      name: "Initial Admin",
      username: "initial.admin",
      email: "initial@example.test",
      role: "admin",
      actorUserId: null,
    }),
    (error) => error.code === "EMAIL_UNAVAILABLE"
  );
  assert.equal(connected, false);
});

test("bootstrap atomically queues setup email without exposing a URL", async () => {
  const queries = [];
  let queued;
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql.includes("SELECT EXISTS(SELECT 1 FROM admin_users)"))
        return { rows: [{ value: false }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
    emailDeliveryService: {
      async enqueue(_client, input) {
        queued = input;
        return { created: true };
      },
    },
  });
  const result = await service.createBootstrapUser({
    name: "Initial Admin",
    username: "initial.admin",
    email: "initial@example.test",
    role: "admin",
    actorUserId: null,
  });
  assert.equal(result.setupUrl, undefined);
  assert.equal(result.message, "Account created and setup email queued.");
  assert.equal(queued.messageType, "admin_account_setup");
  assert.deepEqual(
    queries
      .filter(({ sql }) => ["BEGIN", "COMMIT"].includes(sql))
      .map(({ sql }) => sql),
    ["BEGIN", "COMMIT"]
  );
  assert.equal(
    queries.some(({ sql }) => sql.includes("INSERT INTO admin_users")),
    true
  );
  assert.equal(
    queries.some(({ sql }) =>
      sql.includes("INSERT INTO admin_password_tokens")
    ),
    true
  );
  assert.equal(
    queries.some(({ sql }) => sql.includes("INSERT INTO audit_events")),
    true
  );
});

test("Admin-triggered reset queues email and revokes sessions in one transaction", async () => {
  const queries = [];
  let queued;
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("SELECT id,name,email,password_hash")) {
        return {
          rows: [
            {
              id: "target-user",
              name: "Synthetic Staff",
              email: "staff@example.test",
              password_hash: "existing-hash",
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
    emailDeliveryService: {
      async enqueue(_client, input) {
        queued = input;
      },
    },
  });

  assert.deepEqual(
    await service.sendPasswordEmail({
      userId: "11111111-1111-4111-8111-111111111111",
      purpose: "reset",
      actorUserId: "actor-user",
    }),
    { message: "Password reset email queued." }
  );
  assert.ok(
    queries.some(({ sql }) => sql.includes("revoked_reason='reset_requested'"))
  );
  assert.equal(queued.messageType, "admin_password_reset");
  assert.equal(queued.recipientEmail, "staff@example.test");
  assert.match(queued.templateData.actionUrl, /\/admin\/reset-password#token=/);
  assert.ok(
    queries.some(({ sql }) => sql.includes("INSERT INTO audit_events"))
  );
});

test("a replacement password token terminally suppresses its pending email", async () => {
  const queries = [];
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("SELECT id,name,email,password_hash")) {
        return {
          rows: [
            {
              id: "target-user",
              name: "Synthetic Staff",
              email: "staff@example.test",
              password_hash: null,
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("UPDATE admin_password_tokens SET invalidated_at")) {
        return { rows: [{ id: "replaced-token" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
    emailDeliveryService: { enqueue: async () => {} },
  });
  await service.sendPasswordEmail({
    userId: "11111111-1111-4111-8111-111111111111",
    purpose: "setup",
    actorUserId: "actor-user",
  });
  const suppression = queries.find(({ sql }) =>
    sql.includes("last_error_category='superseded'")
  );
  assert.deepEqual(suppression.parameters, [["replaced-token"]]);
  assert.match(suppression.sql, /state IN \('pending','retry_wait'\)/);
  assert.match(suppression.sql, /payload_ciphertext=NULL/);
});

test("normal Admin reset-email responses never contain a URL", async () => {
  let responseBody;
  const controller = createAdminUserController({
    adminUserService: {
      async sendPasswordEmail() {
        return { message: "Password reset email queued." };
      },
    },
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
  });
  await controller.resetLink(
    {
      params: { id: "target-user" },
      adminUser: { id: "actor-user" },
    },
    {
      status(value) {
        assert.equal(value, 200);
        return this;
      },
      json(value) {
        responseBody = value;
      },
    },
    (error) => {
      throw error;
    }
  );
  assert.deepEqual(responseBody, { message: "Password reset email queued." });
  assert.equal(JSON.stringify(responseBody).includes("http"), false);
});

test("user listing selects one deterministic sanitized password-email status", async () => {
  let listingSql;
  const service = createAdminUserService({
    pool: {
      async query(sql) {
        listingSql = sql;
        return { rows: [], rowCount: 0 };
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  await service.listUsers();
  assert.match(listingSql, /LEFT JOIN LATERAL/);
  assert.match(
    listingSql,
    /ORDER BY delivery\.created_at DESC, delivery\.id DESC/
  );
  assert.match(listingSql, /LIMIT 1/);
  assert.match(listingSql, /WHEN 'retry_wait' THEN 'retrying'/);
  assert.match(listingSql, /ELSE 'failed'/);
  assert.match(listingSql, /message_type = 'admin_password_reset'/);

  let responseBody;
  const controller = createAdminUserController({
    adminUserService: {
      async listUsers() {
        return [
          {
            id: "user-id",
            name: "Synthetic User",
            username: "synthetic.user",
            email: "synthetic@example.test",
            role: "staff",
            is_active: true,
            password_set_at: null,
            created_at: "2026-08-26T00:00:00.000Z",
            updated_at: "2026-08-26T00:00:00.000Z",
            latest_password_email_type: "admin_password_reset",
            latest_password_email_status: "retrying",
            latest_password_email_updated_at: "2026-08-26T01:00:00.000Z",
            provider_message_id: "must-not-leak",
            last_error_code: "must-not-leak",
          },
        ];
      },
    },
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
  });
  await controller.list(
    {},
    {
      status() {
        return this;
      },
      json(value) {
        responseBody = value;
      },
    },
    (error) => {
      throw error;
    }
  );
  assert.deepEqual(responseBody.users[0].latestPasswordEmail, {
    purpose: "reset",
    status: "retrying",
    updatedAt: "2026-08-26T01:00:00.000Z",
  });
  assert.equal(JSON.stringify(responseBody).includes("must-not-leak"), false);
});

test("user listing returns a nullable password-email status", async () => {
  let responseBody;
  const controller = createAdminUserController({
    adminUserService: {
      async listUsers() {
        return [{ id: "user-id", name: "Synthetic User" }];
      },
    },
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
  });
  await controller.list(
    {},
    {
      status() {
        return this;
      },
      json(value) {
        responseBody = value;
      },
    },
    (error) => {
      throw error;
    }
  );
  assert.equal(responseBody.users[0].latestPasswordEmail, null);
});

test("username change is optimistic, audited, and revokes sessions", async () => {
  const queries = [];
  let released = false;
  const row = {
    id: "target-user",
    name: "Synthetic Staff",
    username: "new.name",
    email: "staff@example.test",
    role: "staff",
    is_active: true,
    password_set_at: new Date(),
  };
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("UPDATE admin_users SET username")) {
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes("UPDATE admin_sessions")) return { rowCount: 2 };
      if (sql.includes("INSERT INTO audit_events")) return { rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {
      released = true;
    },
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });

  assert.equal(
    await service.changeUsername({
      userId: "11111111-1111-4111-8111-111111111111",
      username: " New.Name ",
      currentUsername: " Old.Name ",
      actorUserId: "actor-user",
    }),
    row
  );
  const update = queries.find(({ sql }) =>
    sql.includes("UPDATE admin_users SET username")
  );
  assert.deepEqual(update.parameters, [
    "new.name",
    "11111111-1111-4111-8111-111111111111",
    "old.name",
  ]);
  assert.ok(
    queries.some(({ sql }) =>
      sql.includes("revoked_reason = 'username_changed'")
    )
  );
  const audit = queries.find(({ sql }) =>
    sql.includes("INSERT INTO audit_events")
  );
  assert.deepEqual(audit.parameters.at(-1), {
    previousUsername: "old.name",
    username: "new.name",
  });
  assert.equal(released, true);
});

test("stale username changes return a controlled conflict", async () => {
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rowCount: 0 };
      if (sql.includes("UPDATE admin_users SET username")) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  await assert.rejects(
    service.changeUsername({
      userId: "11111111-1111-4111-8111-111111111111",
      username: "new.name",
      currentUsername: "old.name",
      actorUserId: "actor-user",
    }),
    (error) => error.status === 409 && error.code === "USER_CONFLICT"
  );
  assert.equal(
    queries.some((sql) => sql.includes("UPDATE admin_sessions")),
    false
  );
});

test("username uniqueness receives its own controlled conflict", async () => {
  const client = {
    async query(sql) {
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rowCount: 0 };
      if (sql.includes("UPDATE admin_users SET username")) {
        const error = new Error("duplicate");
        error.code = "23505";
        error.constraint = "admin_users_username_key";
        throw error;
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  await assert.rejects(
    service.changeUsername({
      userId: "11111111-1111-4111-8111-111111111111",
      username: "taken.name",
      currentUsername: "old.name",
      actorUserId: "actor-user",
    }),
    (error) => error.status === 409 && error.code === "USERNAME_CONFLICT"
  );
});

test("emergency reactivation types a null actor as UUID", async () => {
  const queries = [];
  const recoveredUser = {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Recovered Admin",
    username: "recovered.admin",
    email: "recovered@example.test",
    role: "admin",
    is_active: true,
    password_set_at: null,
  };
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("FROM admin_users WHERE id = $1 FOR UPDATE")) {
        return { rows: [{ role: "admin", is_active: false }], rowCount: 1 };
      }
      if (sql.includes("UPDATE admin_users SET is_active")) {
        return { rows: [recoveredUser], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO audit_events")) return { rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });

  assert.equal(
    await service.setActive({
      userId: "22222222-2222-4222-8222-222222222222",
      isActive: true,
      actorUserId: null,
    }),
    recoveredUser
  );
  const update = queries.find(({ sql }) =>
    sql.includes("UPDATE admin_users SET is_active")
  );
  assert.match(update.sql, /ELSE \$2::uuid END/);
  assert.deepEqual(update.parameters, [
    true,
    null,
    "22222222-2222-4222-8222-222222222222",
  ]);
  const audit = queries.find(({ sql }) =>
    sql.includes("INSERT INTO audit_events")
  );
  assert.equal(audit.parameters[1], null);
  assert.equal(audit.parameters[2], "admin_user.reactivated");
});

/* The final-Admin rule, at the service boundary. The database trigger from
   migration 001 is the real guarantee; this is what turns it into a 409 the
   UI can explain instead of a raised plpgsql exception. */
function finalAdminPool({ otherActiveAdmins = 0, target }) {
  const queries = [];
  return {
    queries,
    connect: async () => ({
      async query(sql, parameters) {
        queries.push({ sql, parameters });
        if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql))
          return { rowCount: 0, rows: [] };
        if (sql.includes("FROM admin_users WHERE id = $1 FOR UPDATE"))
          return { rows: [target], rowCount: 1 };
        if (sql.includes("AND is_active LIMIT 1"))
          return {
            rows: Array.from({ length: otherActiveAdmins }, () => ({
              value: 1,
            })),
            rowCount: otherActiveAdmins,
          };
        return { rows: [target], rowCount: 1 };
      },
      release() {},
    }),
  };
}

const userService = (pool) =>
  createAdminUserService({
    pool,
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });

const TARGET_ID = "33333333-3333-4333-8333-333333333333";

test("the last active Admin cannot be deactivated or demoted", async () => {
  for (const call of [
    (service) =>
      service.setActive({
        userId: TARGET_ID,
        isActive: false,
        actorUserId: "admin-user",
      }),
    (service) =>
      service.changeRole({
        userId: TARGET_ID,
        role: "staff",
        actorUserId: "admin-user",
      }),
  ]) {
    const pool = finalAdminPool({
      otherActiveAdmins: 0,
      target: { id: TARGET_ID, role: "admin", is_active: true },
    });
    await assert.rejects(
      call(userService(pool)),
      (error) => error.status === 409 && error.code === "FINAL_ADMIN_PROTECTED"
    );
    // The advisory lock is taken before the count, so two concurrent
    // demotions serialise here exactly as the trigger makes them serialise.
    assert.equal(
      pool.queries.some(({ sql }) => sql.includes("pg_advisory_xact_lock")),
      true
    );
    assert.equal(
      pool.queries.some(({ sql }) => sql.includes("UPDATE admin_users SET")),
      false
    );
    assert.equal(pool.queries.at(-1).sql, "ROLLBACK");
  }
});

test("an Admin can be deactivated or demoted while another active Admin remains", async () => {
  const deactivate = finalAdminPool({
    otherActiveAdmins: 1,
    target: { id: TARGET_ID, role: "admin", is_active: true },
  });
  await userService(deactivate).setActive({
    userId: TARGET_ID,
    isActive: false,
    actorUserId: "admin-user",
  });
  assert.equal(deactivate.queries.at(-1).sql, "COMMIT");

  const demote = finalAdminPool({
    otherActiveAdmins: 1,
    target: { id: TARGET_ID, role: "admin", is_active: true },
  });
  await userService(demote).changeRole({
    userId: TARGET_ID,
    role: "staff",
    actorUserId: "admin-user",
  });
  const update = demote.queries.find(({ sql }) =>
    sql.includes("UPDATE admin_users SET role")
  );
  assert.equal(update.parameters[0], "staff");
  // Sessions are NOT revoked: validateSession re-reads role per request, so
  // the demotion already binds on the target's next action.
  assert.equal(
    demote.queries.some(({ sql }) => sql.includes("admin_sessions")),
    false
  );
  assert.equal(demote.queries.at(-1).sql, "COMMIT");
});

test("promoting Staff to Admin needs no final-Admin check and is audited", async () => {
  const pool = finalAdminPool({
    otherActiveAdmins: 0,
    target: { id: TARGET_ID, role: "staff", is_active: true },
  });
  await userService(pool).changeRole({
    userId: TARGET_ID,
    role: "admin",
    actorUserId: "admin-user",
  });
  assert.equal(
    pool.queries.some(({ sql }) => sql.includes("pg_advisory_xact_lock")),
    false
  );
  const audit = pool.queries.find(({ sql }) =>
    sql.includes("INSERT INTO audit_events")
  );
  assert.equal(audit.parameters[2], "admin_user.role_changed");
  assert.deepEqual(audit.parameters[5], { from: "staff", to: "admin" });
});

test("an Admin cannot change or deactivate their own account", async () => {
  const roleChange = finalAdminPool({
    otherActiveAdmins: 5,
    target: { id: TARGET_ID, role: "admin", is_active: true },
  });
  await assert.rejects(
    userService(roleChange).changeRole({
      userId: TARGET_ID,
      role: "staff",
      actorUserId: TARGET_ID,
    }),
    (error) =>
      error.status === 409 && error.code === "ROLE_SELF_CHANGE_FORBIDDEN"
  );
  // Refused before a connection is even opened.
  assert.deepEqual(roleChange.queries, []);

  const deactivate = finalAdminPool({
    otherActiveAdmins: 5,
    target: { id: TARGET_ID, role: "admin", is_active: true },
  });
  await assert.rejects(
    userService(deactivate).setActive({
      userId: TARGET_ID,
      isActive: false,
      actorUserId: TARGET_ID,
    }),
    (error) =>
      error.status === 409 && error.code === "SELF_DEACTIVATION_FORBIDDEN"
  );
  assert.equal(
    deactivate.queries.some(({ sql }) =>
      sql.includes("UPDATE admin_users SET")
    ),
    false
  );
});

test("a redundant role change is refused rather than silently rewritten", async () => {
  const pool = finalAdminPool({
    otherActiveAdmins: 2,
    target: { id: TARGET_ID, role: "staff", is_active: true },
  });
  await assert.rejects(
    userService(pool).changeRole({
      userId: TARGET_ID,
      role: "staff",
      actorUserId: "admin-user",
    }),
    (error) => error.status === 409 && error.code === "USER_ROLE_UNCHANGED"
  );
  assert.equal(
    pool.queries.some(({ sql }) => sql.includes("UPDATE admin_users SET")),
    false
  );
});

test("role changes validate the role and the user id before any transaction", async () => {
  let connected = false;
  const service = userService({
    async connect() {
      connected = true;
      throw new Error("must not connect");
    },
  });
  await assert.rejects(
    service.changeRole({
      userId: TARGET_ID,
      role: "superuser",
      actorUserId: "actor",
    }),
    (error) => error.status === 422 && error.code === "VALIDATION_ERROR"
  );
  await assert.rejects(
    service.changeRole({
      userId: "not-a-uuid",
      role: "admin",
      actorUserId: "actor",
    }),
    (error) => error.status === 404
  );
  assert.equal(connected, false);
});

test("self username change clears the session cookie", async () => {
  const cleared = [];
  let responseBody;
  const controller = createAdminUserController({
    adminUserService: {
      async changeUsername() {
        return {
          id: "same-user",
          name: "Admin",
          username: "new.name",
          email: "admin@example.test",
          role: "admin",
          is_active: true,
        };
      },
    },
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
  });
  const response = {
    clearCookie(...args) {
      cleared.push(args);
    },
    status(status) {
      assert.equal(status, 200);
      return this;
    },
    json(body) {
      responseBody = body;
    },
  };
  await controller.changeUsername(
    {
      params: { id: "same-user" },
      body: { username: "new.name", currentUsername: "old.name" },
      adminUser: { id: "same-user" },
    },
    response,
    (error) => {
      throw error;
    }
  );
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0][0], "cb_admin_session");
  assert.equal(responseBody.requiresReauthentication, true);
  assert.equal(responseBody.user.username, "new.name");
});

// F-2: none of the seven admin_users mutators validated userId's shape
// before binding it into a uuid-typed SQL parameter. A malformed id (not a
// valid UUID string) reached PostgreSQL as a bad type-cast (22P02), which
// withTransaction's catch block does not translate to an AppError, so it
// surfaced as a raw 500 instead of a controlled 404. Each must now reject it
// before opening any transaction at all.
test("a malformed userId is rejected with a controlled 404 before any transaction opens", async () => {
  const service = createAdminUserService({
    pool: {
      async connect() {
        throw new Error("must not connect");
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  const malformed = "not-a-uuid";
  const attempts = [
    () =>
      service.changeUsername({
        userId: malformed,
        username: "new.name",
        currentUsername: "old.name",
        actorUserId: "actor",
      }),
    () =>
      service.changeName({
        userId: malformed,
        name: "New Name",
        actorUserId: "actor",
      }),
    () =>
      service.changeEmail({
        userId: malformed,
        email: "new@example.test",
        currentPassword: "irrelevant",
        actorUserId: "someone-else",
      }),
    () =>
      service.setActive({
        userId: malformed,
        isActive: true,
        actorUserId: "actor",
      }),
    () =>
      service.generatePasswordLink({
        userId: malformed,
        purpose: "reset",
        actorUserId: "actor",
      }),
    () =>
      service.sendPasswordEmail({
        userId: malformed,
        purpose: "reset",
        actorUserId: "actor",
      }),
  ];
  for (const attempt of attempts) {
    await assert.rejects(
      attempt(),
      (error) => error.status === 404 && error.code === "USER_NOT_FOUND"
    );
  }
});

test("changeName updates a valid user", async () => {
  const row = {
    id: "66666666-6666-4666-8666-666666666666",
    name: "New Name",
    username: "user",
    email: "user@example.test",
    role: "staff",
    is_active: true,
    password_set_at: new Date(),
  };
  const client = {
    async query(sql) {
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("UPDATE admin_users SET name"))
        return { rows: [row], rowCount: 1 };
      if (sql.includes("INSERT INTO audit_events")) return { rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  assert.equal(
    await service.changeName({
      userId: "66666666-6666-4666-8666-666666666666",
      name: "New Name",
      actorUserId: "actor",
    }),
    row
  );
});

test("changeEmail updates another user without requiring a current password", async () => {
  const row = {
    id: "77777777-7777-4777-8777-777777777777",
    name: "Staff",
    username: "user",
    email: "new@example.test",
    role: "staff",
    is_active: true,
    password_set_at: new Date(),
  };
  const client = {
    async query(sql) {
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("UPDATE admin_users SET email"))
        return { rows: [row], rowCount: 1 };
      if (sql.includes("INSERT INTO audit_events")) return { rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  assert.equal(
    await service.changeEmail({
      userId: "77777777-7777-4777-8777-777777777777",
      email: "new@example.test",
      actorUserId: "actor",
    }),
    row
  );
});

test("generatePasswordLink returns a url for a valid active user", async () => {
  const client = {
    async query(sql) {
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("SELECT id, password_hash"))
        return {
          rows: [{ id: "88888888-8888-4888-8888-888888888888" }],
          rowCount: 1,
        };
      if (sql.includes("UPDATE admin_password_tokens"))
        return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO admin_password_tokens"))
        return { rowCount: 1 };
      if (sql.includes("INSERT INTO audit_events")) return { rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  const result = await service.generatePasswordLink({
    userId: "88888888-8888-4888-8888-888888888888",
    purpose: "reset",
    actorUserId: "actor",
  });
  assert.match(result.url, /\/admin\/reset-password#token=/);
});

/* RBAC is enforced by the router, not by each handler, so it is asserted
   against the real route table: every Users endpoint must sit behind the
   Admin-only guard, and Staff must never reach one. */
test("every Users route is Admin-only, including create and role change", async () => {
  const seen = [];
  const attempted = [];
  const router = createAdminUserRoutes({
    adminUserService: {
      listUsers: async () => [],
      createUser: async () => {
        attempted.push("create");
        return { user: {}, message: "" };
      },
      changeRole: async () => {
        attempted.push("role");
        return {};
      },
    },
    authenticateAdmin: (request, _response, next) => {
      request.adminUser = { id: "actor", role: request.get("X-Role") };
      next();
    },
    csrfProtection: (_request, _response, next) => next(),
    requireTrustedOrigin: (_request, _response, next) => next(),
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
  });
  for (const layer of router.stack) {
    if (layer.route)
      seen.push(
        `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`
      );
  }
  // The create and role endpoints the UI needs actually exist.
  assert.ok(seen.includes("POST /"));
  assert.ok(seen.includes("PATCH /:id/role"));

  const app = express();
  app.use(express.json());
  app.use("/api/admin/users", router);
  app.use(errorHandler);
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/admin/users`;
    const calls = [
      ["POST", base, { name: "n", username: "u", email: "e", role: "admin" }],
      ["PATCH", `${base}/${TARGET_ID}/role`, { role: "admin" }],
      ["GET", base, null],
    ];
    for (const [method, url, body] of calls) {
      const staff = await fetch(url, {
        method,
        headers: { "X-Role": "staff", "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(staff.status, 403, `${method} ${url} must refuse Staff`);
    }
    // Staff never reached the service at all -- the guard is the router's.
    assert.deepEqual(attempted, []);

    // The same calls are accepted for an Admin.
    const adminCreate = await fetch(base, {
      method: "POST",
      headers: { "X-Role": "admin", "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "n",
        username: "u",
        email: "e",
        role: "admin",
      }),
    });
    assert.equal(adminCreate.status, 201);
    assert.deepEqual(attempted, ["create"]);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
});

/* The role the Admin picked must actually reach the service. A create that
   silently downgraded every account to Staff would satisfy every other test
   here while quietly making the feature a no-op. */
test("the requested role is forwarded from the request body to the service", async () => {
  const received = [];
  const controller = createAdminUserController({
    adminUserService: {
      createUser: async (input) => {
        received.push(input);
        return { user: { id: "new" }, message: "Account created." };
      },
    },
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
  });
  for (const role of ["admin", "staff"]) {
    await controller.create(
      {
        body: { name: "N", username: "u", email: "e@example.test", role },
        adminUser: { id: "actor-user" },
      },
      { status: () => ({ json: () => {} }) },
      (error) => {
        throw error;
      }
    );
  }
  assert.deepEqual(
    received.map(({ role }) => role),
    ["admin", "staff"]
  );
  assert.equal(received[0].actorUserId, "actor-user");
  // No password is ever forwarded, whatever the client sends.
  assert.equal(
    received.some((input) => "password" in input),
    false
  );
});
