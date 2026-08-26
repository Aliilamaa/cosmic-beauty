import { recordAudit } from "./auditService.js";
import { AppError } from "../utils/appError.js";
import { createId, createOpaqueToken, hashToken } from "../utils/authTokens.js";
import {
  validateEmail,
  validateName,
  validateRole,
  validateUsername,
} from "../utils/validation.js";

export function createAdminUserService({ pool, clientUrl, authConfig }) {
  async function withTransaction(callback) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      if (
        error.code === "23505" &&
        error.constraint === "admin_users_username_key"
      ) {
        throw new AppError(
          409,
          "A user with that username already exists",
          "USERNAME_CONFLICT"
        );
      }
      if (
        error.code === "23505" &&
        error.constraint === "admin_users_email_key"
      ) {
        throw new AppError(
          409,
          "A user with that email already exists",
          "EMAIL_CONFLICT"
        );
      }
      if (
        error.code === "23514" &&
        error.message.includes("final active Admin")
      ) {
        throw new AppError(
          409,
          "The final active Admin must be retained",
          "FINAL_ADMIN"
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  function linkFor(purpose, token) {
    return `${clientUrl}/admin/${purpose === "setup" ? "setup-password" : "reset-password"}#token=${encodeURIComponent(token)}`;
  }

  async function insertPasswordToken(client, userId, purpose, actorUserId) {
    const token = createOpaqueToken();
    const expiresAt = new Date(
      Date.now() + authConfig.passwordTokenTtlMilliseconds
    );
    await client.query(
      `UPDATE admin_password_tokens SET invalidated_at = now()
       WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [userId, purpose]
    );
    await client.query(
      `INSERT INTO admin_password_tokens
        (id, user_id, purpose, token_hash, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [createId(), userId, purpose, hashToken(token), actorUserId, expiresAt]
    );
    return linkFor(purpose, token);
  }

  async function listUsers() {
    const result = await pool.query(
      `SELECT id, name, username, email, role, is_active, password_set_at, created_at, updated_at
       FROM admin_users ORDER BY created_at, username`
    );
    return result.rows;
  }

  async function createUser({ name, username, email, role, actorUserId }) {
    const user = {
      id: createId(),
      name: validateName(name),
      username: validateUsername(username),
      email: validateEmail(email),
      role: validateRole(role),
    };
    return withTransaction(async (client) => {
      await client.query(
        `INSERT INTO admin_users (id, name, username, email, role, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [user.id, user.name, user.username, user.email, user.role, actorUserId]
      );
      const setupUrl = await insertPasswordToken(
        client,
        user.id,
        "setup",
        actorUserId
      );
      await recordAudit(client, {
        actorUserId,
        action: "admin_user.created",
        targetType: "admin_user",
        targetId: user.id,
        metadata: { role: user.role },
      });
      return {
        user: { ...user, isActive: true, passwordSetAt: null },
        setupUrl,
      };
    });
  }

  async function changeUsername({
    userId,
    username,
    currentUsername,
    actorUserId,
  }) {
    const nextUsername = validateUsername(username);
    const expectedUsername = validateUsername(currentUsername);
    if (nextUsername === expectedUsername) {
      throw new AppError(
        422,
        "New username must be different from the current username",
        "VALIDATION_ERROR"
      );
    }
    return withTransaction(async (client) => {
      const result = await client.query(
        `UPDATE admin_users SET username = $1, updated_at = now()
         WHERE id = $2 AND username = $3
         RETURNING id, name, username, email, role, is_active, password_set_at`,
        [nextUsername, userId, expectedUsername]
      );
      if (result.rowCount !== 1) {
        throw new AppError(
          409,
          "The user changed. Reload and try again",
          "USER_CONFLICT"
        );
      }
      await client.query(
        `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'username_changed'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "admin_user.username_changed",
        targetType: "admin_user",
        targetId: userId,
        metadata: {
          previousUsername: expectedUsername,
          username: nextUsername,
        },
      });
      return result.rows[0];
    });
  }

  async function changeRole({ userId, role, actorUserId }) {
    const nextRole = validateRole(role);
    return withTransaction(async (client) => {
      const result = await client.query(
        `UPDATE admin_users SET role = $1, updated_at = now()
         WHERE id = $2 RETURNING id, name, username, email, role, is_active, password_set_at`,
        [nextRole, userId]
      );
      if (result.rowCount !== 1)
        throw new AppError(404, "User not found", "NOT_FOUND");
      await client.query(
        `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'role_changed'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "admin_user.role_changed",
        targetType: "admin_user",
        targetId: userId,
        metadata: { role: nextRole },
      });
      return result.rows[0];
    });
  }

  async function setActive({ userId, isActive, actorUserId }) {
    return withTransaction(async (client) => {
      const result = await client.query(
        `UPDATE admin_users SET is_active = $1,
           deactivated_at = CASE WHEN $1 THEN NULL ELSE now() END,
           deactivated_by = CASE WHEN $1 THEN NULL ELSE $2::uuid END,
           updated_at = now()
         WHERE id = $3 RETURNING id, name, username, email, role, is_active, password_set_at`,
        [isActive, actorUserId, userId]
      );
      if (result.rowCount !== 1)
        throw new AppError(404, "User not found", "NOT_FOUND");
      if (!isActive) {
        await client.query(
          `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'deactivated'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId]
        );
      }
      await recordAudit(client, {
        actorUserId,
        action: `admin_user.${isActive ? "reactivated" : "deactivated"}`,
        targetType: "admin_user",
        targetId: userId,
      });
      return result.rows[0];
    });
  }

  async function generatePasswordLink({ userId, purpose, actorUserId }) {
    if (!["setup", "reset"].includes(purpose)) {
      throw new AppError(
        422,
        "Password-link purpose is invalid",
        "VALIDATION_ERROR"
      );
    }
    return withTransaction(async (client) => {
      const userResult = await client.query(
        "SELECT id, password_hash FROM admin_users WHERE id = $1 AND is_active FOR UPDATE",
        [userId]
      );
      if (userResult.rowCount !== 1)
        throw new AppError(404, "User not found", "NOT_FOUND");
      if (purpose === "setup" && userResult.rows[0].password_hash) {
        throw new AppError(
          409,
          "Password setup is already complete",
          "SETUP_COMPLETE"
        );
      }
      if (purpose === "reset") {
        await client.query(
          `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'reset_requested'
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId]
        );
      }
      const url = await insertPasswordToken(
        client,
        userId,
        purpose,
        actorUserId
      );
      await recordAudit(client, {
        actorUserId,
        action: `admin_user.${purpose}_link_generated`,
        targetType: "admin_user",
        targetId: userId,
      });
      return { url };
    });
  }

  return {
    changeRole,
    changeUsername,
    createUser,
    generatePasswordLink,
    listUsers,
    setActive,
  };
}
