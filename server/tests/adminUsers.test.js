import assert from "node:assert/strict";
import test from "node:test";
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
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
  });
  await assert.rejects(
    service.createUser({
      name: "Synthetic Staff",
      username: "admin",
      email: "staff@example.test",
      role: "staff",
      actorUserId: "actor",
    }),
    (error) => error.status === 422 && error.code === "VALIDATION_ERROR"
  );
  assert.equal(connected, false);
});

test("user creation stores canonical username and retains email", async () => {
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
    authConfig: { passwordTokenTtlMilliseconds: 60_000 },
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
  assert.match(result.setupUrl, /\/admin\/setup-password#token=/);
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
