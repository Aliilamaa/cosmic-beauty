import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";
import { authorizeRoles } from "../middleware/authorizeRoles.js";
import { createAdminUserController } from "../controllers/adminUserController.js";
import { createAdminUserService } from "../services/adminUserService.js";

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

test("normal Staff creation does not require transactional email", async () => {
  const queries = [];
  const service = createAdminUserService({
    pool: {
      async connect() {
        return {
          async query(sql, parameters) {
            queries.push({ sql, parameters });
            return { rows: [], rowCount: 1 };
          },
          release() {},
        };
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  const result = await service.createUser({
    name: "Synthetic Staff",
    username: "synthetic.staff",
    email: "staff@example.test",
    role: "staff",
    actorUserId: "actor-user",
    password: "ValidPassword123",
    confirmPassword: "ValidPassword123",
  });
  assert.equal(result.message, "Staff account created.");
  assert.equal(
    queries.some(({ sql }) => sql.includes("admin_password_tokens")),
    false
  );
});

test("normal user creation is Staff-only and rejects Admin role requests", async () => {
  let connected = false;
  const service = createAdminUserService({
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
    service.createUser({ role: "admin" }),
    (error) => error.status === 403 && error.code === "ADMIN_ROLE_RESERVED"
  );
  await assert.rejects(
    service.changeRole({ role: "staff" }),
    (error) => error.status === 409 && error.code === "USER_ROLE_IMMUTABLE"
  );
  assert.equal(connected, false);
});

test("user creation stores canonical username and retains email", async () => {
  const queries = [];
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
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  const result = await service.createUser({
    name: "Synthetic Staff",
    username: " Team.Member ",
    email: " STAFF@Example.Test ",
    role: "staff",
    actorUserId: "actor-user",
    password: "ValidPassword123",
    confirmPassword: "ValidPassword123",
  });
  const insert = queries.find(({ sql }) =>
    sql.includes("INSERT INTO admin_users")
  );
  assert.equal(insert.parameters[2], "team.member");
  assert.equal(insert.parameters[3], "staff@example.test");
  assert.equal(result.user.username, "team.member");
  assert.equal(result.user.email, "staff@example.test");
  assert.equal(result.setupUrl, undefined);
  assert.equal(result.message, "Staff account created.");
  assert.equal(result.user.isActive, true);
  assert.ok(result.user.passwordSetAt);
  assert.equal(
    await bcrypt.compare("ValidPassword123", insert.parameters[4]),
    true
  );
  assert.equal(JSON.stringify(result).includes("ValidPassword123"), false);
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
      userId: "target-user",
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
    userId: "target-user",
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
      userId: "target-user",
      username: " New.Name ",
      currentUsername: " Old.Name ",
      actorUserId: "actor-user",
    }),
    row
  );
  const update = queries.find(({ sql }) =>
    sql.includes("UPDATE admin_users SET username")
  );
  assert.deepEqual(update.parameters, ["new.name", "target-user", "old.name"]);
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
      userId: "target-user",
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
      userId: "target-user",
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
    id: "recovered-user",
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
      if (sql.includes("SELECT role FROM admin_users")) {
        return { rows: [{ role: "admin" }], rowCount: 1 };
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
      userId: "recovered-user",
      isActive: true,
      actorUserId: null,
    }),
    recoveredUser
  );
  const update = queries.find(({ sql }) =>
    sql.includes("UPDATE admin_users SET is_active")
  );
  assert.match(update.sql, /ELSE \$2::uuid END/);
  assert.deepEqual(update.parameters, [true, null, "recovered-user"]);
  const audit = queries.find(({ sql }) =>
    sql.includes("INSERT INTO audit_events")
  );
  assert.equal(audit.parameters[1], null);
  assert.equal(audit.parameters[2], "admin_user.reactivated");
});

test("normal APIs cannot deactivate the Admin account", async () => {
  const client = {
    async query(sql) {
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rowCount: 0 };
      if (sql.includes("SELECT role FROM admin_users"))
        return { rows: [{ role: "admin" }], rowCount: 1 };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  await assert.rejects(
    service.setActive({
      userId: "admin-user",
      isActive: false,
      actorUserId: "admin-user",
    }),
    (error) => error.code === "ADMIN_ACCOUNT_PROTECTED"
  );
});

test("setting a pending Staff password activates safely and invalidates setup state", async () => {
  const queries = [];
  const updatedUser = {
    id: "pending-staff",
    name: "Pending Staff",
    username: "pending.staff",
    email: "pending@example.test",
    role: "staff",
    is_active: true,
    password_set_at: new Date(),
  };
  const client = {
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0 };
      if (sql.includes("SELECT id, role, password_hash"))
        return {
          rows: [{ id: "pending-staff", role: "staff", password_hash: null }],
          rowCount: 1,
        };
      if (sql.includes("UPDATE admin_password_tokens"))
        return { rows: [{ id: "token-id" }], rowCount: 1 };
      if (sql.includes("UPDATE admin_users"))
        return { rows: [updatedUser], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  const result = await service.setPendingStaffPassword({
    userId: "pending-staff",
    password: "ValidPassword123",
    confirmPassword: "ValidPassword123",
    actorUserId: "admin-user",
  });
  assert.equal(result.user, updatedUser);
  const update = queries.find(({ sql }) =>
    sql.includes("SET password_hash=$1")
  );
  assert.equal(
    await bcrypt.compare("ValidPassword123", update.parameters[0]),
    true
  );
  assert.match(update.sql, /is_active=true/);
  assert.ok(queries.some(({ sql }) => sql.includes("payload_ciphertext=NULL")));
  assert.ok(queries.some(({ sql }) => sql.includes("password_set_by_admin")));
  assert.equal(JSON.stringify(queries).includes("ValidPassword123"), false);
});

test("pending password rejects mismatch before database access", async () => {
  let connected = false;
  const service = createAdminUserService({
    pool: {
      async connect() {
        connected = true;
        throw new Error("must not connect");
      },
    },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  await assert.rejects(
    service.setPendingStaffPassword({
      userId: "pending-staff",
      password: "ValidPassword123",
      confirmPassword: "DifferentPass123",
      actorUserId: "admin-user",
    }),
    (error) => error.code === "PASSWORD_CONFIRMATION_MISMATCH"
  );
  assert.equal(connected, false);
});

test("pending password cannot overwrite a concurrently configured account", async () => {
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rowCount: 0 };
      if (sql.includes("SELECT id, role, password_hash"))
        return {
          rows: [{ id: "staff-user", role: "staff", password_hash: "set" }],
          rowCount: 1,
        };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const service = createAdminUserService({
    pool: { connect: async () => client },
    clientUrl: "http://localhost:5173",
    authConfig: { passwordTokenTtlMilliseconds: 60_000, bcryptCost: 4 },
  });
  await assert.rejects(
    service.setPendingStaffPassword({
      userId: "staff-user",
      password: "ValidPassword123",
      confirmPassword: "ValidPassword123",
      actorUserId: "admin-user",
    }),
    (error) => error.code === "PASSWORD_ALREADY_SET"
  );
  assert.equal(
    queries.some((sql) => sql.includes("UPDATE admin_users")),
    false
  );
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
