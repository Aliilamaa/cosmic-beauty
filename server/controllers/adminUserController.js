import { SESSION_COOKIE_NAME } from "./adminAuthController.js";

function publicUser(row) {
  const messageType = row.latest_password_email_type;
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    email: row.email,
    role: row.role,
    isActive: row.is_active ?? row.isActive,
    passwordSetAt: row.password_set_at ?? row.passwordSetAt,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    latestPasswordEmail: messageType
      ? {
          purpose: messageType === "admin_account_setup" ? "setup" : "reset",
          status: row.latest_password_email_status,
          updatedAt: row.latest_password_email_updated_at,
        }
      : null,
  };
}

export function createAdminUserController({ adminUserService, authConfig }) {
  function clearSessionCookie(response) {
    response.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: authConfig.cookieSecure,
      sameSite: authConfig.cookieSameSite,
      path: "/",
    });
  }

  return {
    async list(_request, response, next) {
      try {
        const users = await adminUserService.listUsers();
        response.status(200).json({ users: users.map(publicUser) });
      } catch (error) {
        next(error);
      }
    },
    async changeUsername(request, response, next) {
      try {
        const user = await adminUserService.changeUsername({
          userId: request.params.id,
          username: request.body.username,
          currentUsername: request.body.currentUsername,
          actorUserId: request.adminUser.id,
        });
        const requiresReauthentication = request.adminUser.id === user.id;
        if (requiresReauthentication) clearSessionCookie(response);
        response.status(200).json({
          user: publicUser(user),
          requiresReauthentication,
        });
      } catch (error) {
        next(error);
      }
    },
    async changeName(request, response, next) {
      try {
        const user = await adminUserService.changeName({
          userId: request.params.id,
          name: request.body.name,
          actorUserId: request.adminUser.id,
        });
        response.status(200).json({ user: publicUser(user) });
      } catch (error) {
        next(error);
      }
    },
    async changeEmail(request, response, next) {
      try {
        const user = await adminUserService.changeEmail({
          userId: request.params.id,
          email: request.body.email,
          currentPassword: request.body.currentPassword,
          actorUserId: request.adminUser.id,
        });
        response.status(200).json({ user: publicUser(user) });
      } catch (error) {
        next(error);
      }
    },
    async create(request, response, next) {
      try {
        const result = await adminUserService.createUser({
          ...request.body,
          actorUserId: request.adminUser.id,
        });
        response.status(201).json({
          user: publicUser(result.user),
          message: result.message,
        });
      } catch (error) {
        next(error);
      }
    },
    async changeRole(request, response, next) {
      try {
        const user = await adminUserService.changeRole({
          userId: request.params.id,
          role: request.body.role,
          actorUserId: request.adminUser.id,
        });
        response.status(200).json({ user: publicUser(user) });
      } catch (error) {
        next(error);
      }
    },
    async setPassword(request, response, next) {
      try {
        const result = await adminUserService.setPendingStaffPassword({
          userId: request.params.id,
          password: request.body.password,
          confirmPassword: request.body.confirmPassword,
          actorUserId: request.adminUser.id,
        });
        response.status(200).json({
          user: publicUser(result.user),
          message: result.message,
        });
      } catch (error) {
        next(error);
      }
    },
    async deactivate(request, response, next) {
      try {
        const user = await adminUserService.setActive({
          userId: request.params.id,
          isActive: false,
          actorUserId: request.adminUser.id,
        });
        response.status(200).json({ user: publicUser(user) });
      } catch (error) {
        next(error);
      }
    },
    async reactivate(request, response, next) {
      try {
        const user = await adminUserService.setActive({
          userId: request.params.id,
          isActive: true,
          actorUserId: request.adminUser.id,
        });
        response.status(200).json({ user: publicUser(user) });
      } catch (error) {
        next(error);
      }
    },
    async resetLink(request, response, next) {
      try {
        const result = await adminUserService.sendPasswordEmail({
          userId: request.params.id,
          purpose: "reset",
          actorUserId: request.adminUser.id,
        });
        response.status(200).json({ message: result.message });
      } catch (error) {
        next(error);
      }
    },
  };
}
