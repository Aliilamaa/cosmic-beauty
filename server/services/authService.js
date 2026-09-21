import bcrypt from "bcryptjs";
import { recordAudit } from "./auditService.js";
import { AppError } from "../utils/appError.js";
import { createId, createOpaqueToken, hashToken } from "../utils/authTokens.js";
import {
  getPasswordMetrics,
  normalizeUsername,
  validatePassword,
} from "../utils/validation.js";

const GENERIC_LOGIN_ERROR = "Unable to sign in with those credentials";
const DUMMY_PASSWORD = "cosmic-beauty-dummy-password";

export function createAuthService({ pool, authConfig, rateLimitService }) {
  let dummyHashPromise;

  function getDummyHash() {
    dummyHashPromise ??= bcrypt.hash(DUMMY_PASSWORD, authConfig.bcryptCost);
    return dummyHashPromise;
  }

  async function withTransaction(callback) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function issueCsrfToken(queryable, sessionId, expiresAt) {
    const csrfToken = createOpaqueToken();
    await queryable.query(
      `INSERT INTO admin_session_csrf_tokens
        (id, session_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [createId(), sessionId, hashToken(csrfToken), expiresAt]
    );
    await queryable.query(
      `DELETE FROM admin_session_csrf_tokens
       WHERE session_id = $1 AND id NOT IN (
         SELECT id FROM admin_session_csrf_tokens
         WHERE session_id = $1 ORDER BY created_at DESC LIMIT 5
       )`,
      [sessionId]
    );
    return csrfToken;
  }

  function publicUser(row) {
    return {
      id: row.id,
      name: row.name,
      username: row.username,
      email: row.email,
      role: row.role,
    };
  }

  async function login({
    username: submittedUsername,
    password,
    sourceAddress,
  }) {
    const username = normalizeUsername(submittedUsername);
    await rateLimitService.assertAllowed(username, sourceAddress);

    const result = await pool.query(
      `SELECT id, name, username, email, role, password_hash, is_active
       FROM admin_users WHERE username = $1`,
      [username]
    );
    const user = result.rows[0];
    const metrics = getPasswordMetrics(password);
    const usablePassword =
      typeof password === "string" &&
      metrics.byteLength <= 72 &&
      user?.password_hash;
    const passwordMatches = await bcrypt.compare(
      usablePassword ? password : DUMMY_PASSWORD,
      usablePassword ? user.password_hash : await getDummyHash()
    );

    if (!user || !user.is_active || !user.password_hash || !passwordMatches) {
      await rateLimitService.recordFailure(username, sourceAddress);
      await recordAudit(pool, {
        action: "auth.login_failed",
        targetType: "admin_user",
        targetId: user?.id || null,
      });
      throw new AppError(401, GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
    }

    const sessionToken = createOpaqueToken();
    const sessionId = createId();
    const expiresAt = new Date(Date.now() + authConfig.sessionTtlMilliseconds);
    const csrfToken = await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO admin_sessions (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [sessionId, user.id, hashToken(sessionToken), expiresAt]
      );
      const token = await issueCsrfToken(client, sessionId, expiresAt);
      // Security history is unchanged: successful and failed logins are still
      // recorded as immutable audit events. Only the in-app bell notification
      // was withdrawn -- the bell is for operational events such as new Orders.
      await recordAudit(client, {
        actorUserId: user.id,
        action: "auth.login_succeeded",
        targetType: "admin_session",
        targetId: sessionId,
      });
      return token;
    });
    await rateLimitService.clearPair(username, sourceAddress);
    return {
      user: publicUser(user),
      sessionId,
      sessionToken,
      csrfToken,
      expiresAt,
    };
  }

  async function authenticateSession(sessionToken, { passive = false } = {}) {
    if (!sessionToken) return null;
    const result = await pool.query(
      passive
        ? `SELECT session.id AS session_id, session.expires_at,
                  admin_user.id, admin_user.name, admin_user.username,
                  admin_user.email, admin_user.role
           FROM admin_sessions AS session
           JOIN admin_users AS admin_user ON session.user_id = admin_user.id
           WHERE session.token_hash = $1
             AND session.revoked_at IS NULL
             AND session.expires_at > now()
             AND session.last_seen_at > now() - interval '30 minutes'
             AND admin_user.is_active`
        : `UPDATE admin_sessions AS session SET last_seen_at = now()
       FROM admin_users AS admin_user
       WHERE session.token_hash = $1
         AND session.user_id = admin_user.id
         AND session.revoked_at IS NULL
         AND session.expires_at > now()
         AND session.last_seen_at > now() - interval '30 minutes'
         AND admin_user.is_active
       RETURNING session.id AS session_id, session.expires_at,
         admin_user.id, admin_user.name, admin_user.username,
         admin_user.email, admin_user.role`,
      [hashToken(sessionToken)]
    );
    if (result.rowCount === 0) return null;
    return sessionView(result.rows[0]);
  }

  function sessionView(row) {
    return {
      sessionId: row.session_id,
      expiresAt: row.expires_at,
      user: publicUser(row),
    };
  }

  // WebSocket heartbeats use the already-authenticated internal session id,
  // never a browser-supplied id. Rechecking makes logout, password changes,
  // account deactivation and role changes authoritative for long-lived
  // connections just as they are for the next REST request.
  async function validateSession(sessionId) {
    if (!sessionId) return null;
    const result = await pool.query(
      `SELECT session.id AS session_id, session.expires_at,
              admin_user.id, admin_user.name, admin_user.username,
              admin_user.email, admin_user.role
       FROM admin_sessions AS session
       JOIN admin_users AS admin_user ON session.user_id = admin_user.id
       WHERE session.id = $1
         AND session.revoked_at IS NULL
         AND session.expires_at > now()
         AND session.last_seen_at > now() - interval '30 minutes'
         AND admin_user.is_active`,
      [sessionId]
    );
    return result.rowCount ? sessionView(result.rows[0]) : null;
  }

  async function refreshCsrf(session) {
    return issueCsrfToken(pool, session.sessionId, session.expiresAt);
  }

  async function verifyCsrf(sessionId, csrfToken) {
    if (!csrfToken) return false;
    const result = await pool.query(
      `SELECT 1 FROM admin_session_csrf_tokens
       WHERE session_id = $1 AND token_hash = $2 AND expires_at > now()`,
      [sessionId, hashToken(csrfToken)]
    );
    return result.rowCount === 1;
  }

  async function logout(session, actorUserId) {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'logout'
         WHERE id = $1 AND revoked_at IS NULL`,
        [session.sessionId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "auth.logout",
        targetType: "admin_session",
        targetId: session.sessionId,
      });
    });
  }

  async function consumePasswordToken({ token, password, purpose }) {
    validatePassword(password);
    const passwordHash = await bcrypt.hash(password, authConfig.bcryptCost);
    await withTransaction(async (client) => {
      const result = await client.query(
        `SELECT id, user_id FROM admin_password_tokens
         WHERE token_hash = $1 AND purpose = $2 AND consumed_at IS NULL
           AND invalidated_at IS NULL AND expires_at > now()
         FOR UPDATE`,
        [hashToken(token || ""), purpose]
      );
      if (result.rowCount !== 1) {
        throw new AppError(
          400,
          "Password link is invalid or expired",
          "INVALID_TOKEN"
        );
      }
      const passwordToken = result.rows[0];
      const userUpdate = await client.query(
        `UPDATE admin_users SET password_hash = $1, password_set_at = now(), updated_at = now()
         WHERE id = $2 AND is_active`,
        [passwordHash, passwordToken.user_id]
      );
      if (userUpdate.rowCount !== 1) {
        throw new AppError(
          400,
          "Password link is invalid or expired",
          "INVALID_TOKEN"
        );
      }
      await client.query(
        "UPDATE admin_password_tokens SET consumed_at = now() WHERE id = $1",
        [passwordToken.id]
      );
      await client.query(
        `UPDATE admin_password_tokens SET invalidated_at = now()
         WHERE user_id = $1 AND id <> $2 AND consumed_at IS NULL AND invalidated_at IS NULL`,
        [passwordToken.user_id, passwordToken.id]
      );
      await client.query(
        `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'password_changed'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [passwordToken.user_id]
      );
      await recordAudit(client, {
        actorUserId: passwordToken.user_id,
        action: `auth.password_${purpose}_completed`,
        targetType: "admin_user",
        targetId: passwordToken.user_id,
      });
    });
  }

  async function changePassword({ userId, currentPassword, newPassword }) {
    validatePassword(newPassword);
    const result = await pool.query(
      "SELECT password_hash FROM admin_users WHERE id = $1 AND is_active",
      [userId]
    );
    if (
      result.rowCount !== 1 ||
      !(await bcrypt.compare(
        currentPassword || "",
        result.rows[0].password_hash
      ))
    ) {
      throw new AppError(401, GENERIC_LOGIN_ERROR, "INVALID_CREDENTIALS");
    }
    const passwordHash = await bcrypt.hash(newPassword, authConfig.bcryptCost);
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE admin_users SET password_hash = $1, password_set_at = now(), updated_at = now()
         WHERE id = $2`,
        [passwordHash, userId]
      );
      await client.query(
        `UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'password_changed'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId]
      );
      await recordAudit(client, {
        actorUserId: userId,
        action: "auth.password_changed",
        targetType: "admin_user",
        targetId: userId,
      });
    });
  }

  return {
    authenticateSession,
    changePassword,
    consumePasswordToken,
    login,
    logout,
    refreshCsrf,
    validateSession,
    verifyCsrf,
  };
}
