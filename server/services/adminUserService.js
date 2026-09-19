import bcrypt from "bcryptjs";
import { recordAudit } from "./auditService.js";
import { AppError } from "../utils/appError.js";
import { createId, createOpaqueToken, hashToken } from "../utils/authTokens.js";
import {
  normalizeEmail,
  validateEmail,
  validateName,
  validatePassword,
  validateRole,
  validateUsername,
} from "../utils/validation.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// A malformed id must never reach a uuid-typed SQL parameter: PostgreSQL's
// 22P02 type-cast error isn't translated by withTransaction's catch block, so
// it would otherwise surface as a raw 500 instead of a clean 404.
function assertValidUserId(userId) {
  if (typeof userId !== "string" || !UUID_PATTERN.test(userId))
    throw new AppError(404, "User not found", "USER_NOT_FOUND");
}

export function createAdminUserService({
  pool,
  clientUrl,
  authConfig,
  emailDeliveryService = null,
  passwordRecoveryRateLimitService = null,
}) {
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
    const tokenId = createId();
    const expiresAt = new Date(
      Date.now() + authConfig.passwordTokenTtlMilliseconds
    );
    const invalidated = await client.query(
      `UPDATE admin_password_tokens SET invalidated_at = now()
       WHERE user_id = $1 AND purpose = $2
         AND consumed_at IS NULL AND invalidated_at IS NULL
       RETURNING id`,
      [userId, purpose]
    );
    if (invalidated.rows.length > 0) {
      await client.query(
        `UPDATE email_deliveries
         SET state='failed',terminal_at=now(),updated_at=now(),
             payload_ciphertext=NULL,payload_iv=NULL,payload_auth_tag=NULL,
             last_error_category='superseded',
             last_error_code='password_token_replaced'
         WHERE password_token_id=ANY($1::uuid[])
           AND state IN ('pending','retry_wait')`,
        [invalidated.rows.map(({ id }) => id)]
      );
    }
    await client.query(
      `INSERT INTO admin_password_tokens
        (id, user_id, purpose, token_hash, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tokenId, userId, purpose, hashToken(token), actorUserId, expiresAt]
    );
    return {
      id: tokenId,
      url: linkFor(purpose, token),
    };
  }

  function requireEmailDelivery() {
    if (!emailDeliveryService) {
      throw new AppError(
        503,
        "Transactional email is temporarily unavailable",
        "EMAIL_UNAVAILABLE"
      );
    }
  }

  async function issuePasswordEmail(client, { user, purpose, actorUserId }) {
    const passwordToken = await insertPasswordToken(
      client,
      user.id,
      purpose,
      actorUserId
    );
    requireEmailDelivery();
    await emailDeliveryService.enqueue(client, {
      messageType:
        purpose === "setup" ? "admin_account_setup" : "admin_password_reset",
      recipientEmail: user.email,
      templateData: {
        recipientName: user.name,
        actionUrl: passwordToken.url,
      },
      deduplicationKey: `admin-password-${purpose}/${passwordToken.id}`,
      adminUserId: user.id,
      passwordTokenId: passwordToken.id,
    });
    return { emailQueued: true };
  }

  async function listUsers() {
    const result = await pool.query(
      `SELECT admin_user.id, admin_user.name, admin_user.username,
              admin_user.email, admin_user.role, admin_user.is_active,
              admin_user.password_set_at, admin_user.created_at,
              admin_user.updated_at,
              latest_email.message_type AS latest_password_email_type,
              latest_email.public_status AS latest_password_email_status,
              latest_email.updated_at AS latest_password_email_updated_at
       FROM admin_users AS admin_user
       LEFT JOIN LATERAL (
         SELECT delivery.message_type,
                CASE delivery.state
                  WHEN 'pending' THEN 'queued'
                  WHEN 'processing' THEN 'sending'
                  WHEN 'retry_wait' THEN 'retrying'
                  WHEN 'accepted' THEN 'accepted'
                  WHEN 'delivered' THEN 'delivered'
                  ELSE 'failed'
                END AS public_status,
                delivery.updated_at
         FROM email_deliveries AS delivery
         WHERE delivery.admin_user_id = admin_user.id
           AND delivery.message_type = 'admin_password_reset'
         ORDER BY delivery.created_at DESC, delivery.id DESC
         LIMIT 1
       ) AS latest_email ON true
       ORDER BY admin_user.created_at, admin_user.username`
    );
    return result.rows;
  }

  async function createUserRecord({
    name,
    username,
    email,
    role,
    actorUserId,
    bootstrap = false,
  }) {
    const user = {
      id: createId(),
      name: validateName(name),
      username: validateUsername(username),
      email: validateEmail(email),
      role: validateRole(role),
    };
    requireEmailDelivery();
    return withTransaction(async (client) => {
      if (bootstrap) {
        await client.query("SELECT pg_advisory_xact_lock($1)", [2026082201]);
        const existing = await client.query(
          "SELECT EXISTS(SELECT 1 FROM admin_users) value"
        );
        if (existing.rows[0].value)
          throw new AppError(
            409,
            "Bootstrap is only available before the first Admin account exists",
            "BOOTSTRAP_UNAVAILABLE"
          );
      }
      await client.query(
        `INSERT INTO admin_users (id, name, username, email, role, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [user.id, user.name, user.username, user.email, user.role, actorUserId]
      );
      await issuePasswordEmail(client, {
        user,
        purpose: "setup",
        actorUserId,
      });
      await recordAudit(client, {
        actorUserId,
        action: "admin_user.created",
        targetType: "admin_user",
        targetId: user.id,
        metadata: { role: user.role },
      });
      return {
        user: { ...user, isActive: true, passwordSetAt: null },
        message: "Account created and setup email queued.",
      };
    });
  }

  async function createUser(input) {
    if (input?.role !== undefined && input.role !== "staff")
      throw new AppError(
        403,
        "Additional Admin accounts cannot be created. Create a Staff account instead.",
        "ADMIN_ROLE_RESERVED"
      );
    const password = validatePassword(input.password);
    if (password !== input.confirmPassword) {
      throw new AppError(
        422,
        "Password and confirmation must match",
        "PASSWORD_CONFIRMATION_MISMATCH"
      );
    }
    const user = {
      id: createId(),
      name: validateName(input.name),
      username: validateUsername(input.username),
      email: validateEmail(input.email),
      role: "staff",
    };
    const passwordHash = await bcrypt.hash(password, authConfig.bcryptCost);
    return withTransaction(async (client) => {
      await client.query(
        `INSERT INTO admin_users
          (id, name, username, email, role, password_hash, password_set_at, created_by)
         VALUES ($1, $2, $3, $4, 'staff', $5, now(), $6)`,
        [
          user.id,
          user.name,
          user.username,
          user.email,
          passwordHash,
          input.actorUserId,
        ]
      );
      await recordAudit(client, {
        actorUserId: input.actorUserId,
        action: "admin_user.created",
        targetType: "admin_user",
        targetId: user.id,
        metadata: { role: "staff", passwordProvisioning: "direct" },
      });
      return {
        user: { ...user, isActive: true, passwordSetAt: new Date() },
        message: "Staff account created.",
      };
    });
  }

  async function createBootstrapUser(input) {
    if (input?.role !== "admin")
      throw new AppError(
        422,
        "Bootstrap must create an Admin",
        "VALIDATION_ERROR"
      );
    return createUserRecord({ ...input, bootstrap: true });
  }

  async function changeUsername({
    userId,
    username,
    currentUsername,
    actorUserId,
  }) {
    assertValidUserId(userId);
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

  async function changeName({ userId, name, actorUserId }) {
    assertValidUserId(userId);
    const nextName = validateName(name);
    return withTransaction(async (client) => {
      const result = await client.query(
        `UPDATE admin_users SET name = $1, updated_at = now()
         WHERE id = $2
         RETURNING id, name, username, email, role, is_active, password_set_at`,
        [nextName, userId]
      );
      if (result.rowCount !== 1) {
        throw new AppError(404, "User not found", "USER_NOT_FOUND");
      }
      await recordAudit(client, {
        actorUserId,
        action: "admin_user.name_changed",
        targetType: "admin_user",
        targetId: userId,
        metadata: { name: nextName },
      });
      return result.rows[0];
    });
  }

  // Display Name is a separate column from Username (and from the login
  // credential), so changing one never touches the other -- the same
  // separation changeUsername already relies on.
  async function changeEmail({ userId, email, currentPassword, actorUserId }) {
    assertValidUserId(userId);
    const nextEmail = validateEmail(email);
    const isSelf = actorUserId === userId;
    return withTransaction(async (client) => {
      if (isSelf) {
        // Reuses authService.changePassword's own verification: an
        // authenticated session already implies a working password_hash,
        // so this only ever rejects a wrong current password.
        const authResult = await client.query(
          "SELECT password_hash FROM admin_users WHERE id = $1 AND is_active",
          [userId]
        );
        if (
          authResult.rowCount !== 1 ||
          !(await bcrypt.compare(
            currentPassword || "",
            authResult.rows[0].password_hash
          ))
        ) {
          throw new AppError(
            401,
            "Current password is incorrect",
            "INVALID_CURRENT_PASSWORD"
          );
        }
      }
      const result = await client.query(
        `UPDATE admin_users SET email = $1, updated_at = now()
         WHERE id = $2
         RETURNING id, name, username, email, role, is_active, password_set_at`,
        [nextEmail, userId]
      );
      if (result.rowCount !== 1) {
        throw new AppError(404, "User not found", "USER_NOT_FOUND");
      }
      await recordAudit(client, {
        actorUserId,
        action: "admin_user.email_changed",
        targetType: "admin_user",
        targetId: userId,
        metadata: { email: nextEmail },
      });
      return result.rows[0];
    });
  }

  async function changeRole({ role }) {
    validateRole(role);
    throw new AppError(
      409,
      "Admin and Staff roles cannot be changed.",
      "USER_ROLE_IMMUTABLE"
    );
  }

  async function setActive({ userId, isActive, actorUserId }) {
    assertValidUserId(userId);
    return withTransaction(async (client) => {
      const target = await client.query(
        "SELECT role FROM admin_users WHERE id = $1 FOR UPDATE",
        [userId]
      );
      if (target.rowCount !== 1)
        throw new AppError(404, "User not found", "NOT_FOUND");
      if (
        target.rows[0].role === "admin" &&
        !(actorUserId === null && isActive)
      ) {
        throw new AppError(
          409,
          "The Admin account cannot be deactivated or changed.",
          "ADMIN_ACCOUNT_PROTECTED"
        );
      }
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

  async function setPendingStaffPassword({
    userId,
    password,
    confirmPassword,
    actorUserId,
  }) {
    assertValidUserId(userId);
    const validatedPassword = validatePassword(password);
    if (validatedPassword !== confirmPassword) {
      throw new AppError(
        422,
        "Password and confirmation must match",
        "PASSWORD_CONFIRMATION_MISMATCH"
      );
    }
    const passwordHash = await bcrypt.hash(
      validatedPassword,
      authConfig.bcryptCost
    );
    return withTransaction(async (client) => {
      const target = await client.query(
        `SELECT id, role, password_hash FROM admin_users
         WHERE id = $1 FOR UPDATE`,
        [userId]
      );
      if (target.rowCount !== 1)
        throw new AppError(404, "User not found", "NOT_FOUND");
      if (target.rows[0].role !== "staff") {
        throw new AppError(
          409,
          "A password can only be set for a pending Staff account.",
          "ADMIN_ACCOUNT_PROTECTED"
        );
      }
      if (target.rows[0].password_hash) {
        throw new AppError(
          409,
          "This Staff account already has a password.",
          "PASSWORD_ALREADY_SET"
        );
      }
      const invalidated = await client.query(
        `UPDATE admin_password_tokens SET invalidated_at = now()
         WHERE user_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL
         RETURNING id`,
        [userId]
      );
      if (invalidated.rows.length > 0) {
        await client.query(
          `UPDATE email_deliveries
           SET state='failed',terminal_at=now(),updated_at=now(),
               payload_ciphertext=NULL,payload_iv=NULL,payload_auth_tag=NULL,
               last_error_category='superseded',
               last_error_code='password_set_by_admin'
           WHERE password_token_id=ANY($1::uuid[])
             AND state IN ('pending','retry_wait')`,
          [invalidated.rows.map(({ id }) => id)]
        );
      }
      const updated = await client.query(
        `UPDATE admin_users
         SET password_hash=$1,password_set_at=now(),is_active=true,
             deactivated_at=NULL,deactivated_by=NULL,updated_at=now()
         WHERE id=$2
         RETURNING id,name,username,email,role,is_active,password_set_at`,
        [passwordHash, userId]
      );
      await client.query(
        `UPDATE admin_sessions SET revoked_at=now(),revoked_reason='password_set_by_admin'
         WHERE user_id=$1 AND revoked_at IS NULL`,
        [userId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "admin_user.password_set_by_admin",
        targetType: "admin_user",
        targetId: userId,
      });
      return {
        user: updated.rows[0],
        message: "Staff password set and account activated.",
      };
    });
  }

  async function generatePasswordLink({ userId, purpose, actorUserId }) {
    assertValidUserId(userId);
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
      const passwordToken = await insertPasswordToken(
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
      return { url: passwordToken.url };
    });
  }

  async function sendPasswordEmail({ userId, purpose, actorUserId }) {
    assertValidUserId(userId);
    requireEmailDelivery();
    if (!["setup", "reset"].includes(purpose)) {
      throw new AppError(
        422,
        "Password-email purpose is invalid",
        "VALIDATION_ERROR"
      );
    }
    return withTransaction(async (client) => {
      const userResult = await client.query(
        `SELECT id,name,email,password_hash FROM admin_users
         WHERE id=$1 AND is_active FOR UPDATE`,
        [userId]
      );
      if (userResult.rowCount !== 1) {
        throw new AppError(404, "User not found", "NOT_FOUND");
      }
      const user = userResult.rows[0];
      if (purpose === "setup" && user.password_hash) {
        throw new AppError(
          409,
          "Password setup is already complete",
          "SETUP_COMPLETE"
        );
      }
      if (purpose === "reset") {
        await client.query(
          `UPDATE admin_sessions SET revoked_at=now(),revoked_reason='reset_requested'
           WHERE user_id=$1 AND revoked_at IS NULL`,
          [userId]
        );
      }
      await issuePasswordEmail(client, { user, purpose, actorUserId });
      await recordAudit(client, {
        actorUserId,
        action: `admin_user.${purpose}_link_generated`,
        targetType: "admin_user",
        targetId: userId,
      });
      return {
        message:
          purpose === "setup"
            ? "Password setup email queued."
            : "Password reset email queued.",
      };
    });
  }

  async function requestPasswordReset({ email, sourceAddress }) {
    requireEmailDelivery();
    if (!passwordRecoveryRateLimitService) {
      throw new Error("Password recovery rate limiting is unavailable");
    }
    const normalizedEmail = normalizeEmail(email);
    let lookupEmail;
    try {
      lookupEmail = validateEmail(normalizedEmail);
    } catch {
      lookupEmail = "invalid-password-recovery@example.invalid";
    }
    await passwordRecoveryRateLimitService.assertAllowed(
      lookupEmail,
      sourceAddress
    );
    await passwordRecoveryRateLimitService.recordAttempt(
      lookupEmail,
      sourceAddress
    );
    try {
      await withTransaction(async (client) => {
        const userResult = await client.query(
          `SELECT id,name,email,password_hash FROM admin_users
           WHERE email=$1 AND is_active FOR UPDATE`,
          [lookupEmail]
        );
        if (userResult.rowCount !== 1 || !userResult.rows[0].password_hash) {
          return;
        }
        const user = userResult.rows[0];
        await issuePasswordEmail(client, {
          user,
          purpose: "reset",
          actorUserId: null,
        });
        await recordAudit(client, {
          action: "auth.password_reset_requested",
          targetType: "admin_user",
          targetId: user.id,
        });
      });
    } catch {
      console.error("Password reset request could not be queued");
    }
  }

  return {
    changeEmail,
    changeName,
    changeRole,
    changeUsername,
    createBootstrapUser,
    createUser,
    generatePasswordLink,
    listUsers,
    requestPasswordReset,
    sendPasswordEmail,
    setPendingStaffPassword,
    setActive,
  };
}
