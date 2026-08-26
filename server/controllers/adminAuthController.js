const SESSION_COOKIE_NAME = "cb_admin_session";

export function createAdminAuthController({ authService, authConfig }) {
  function cookieOptions(expires) {
    return {
      httpOnly: true,
      secure: authConfig.cookieSecure,
      sameSite: authConfig.cookieSameSite,
      path: "/",
      expires,
    };
  }

  return {
    async login(request, response, next) {
      try {
        const result = await authService.login({
          username: request.body.username,
          password: request.body.password,
          sourceAddress: request.socket.remoteAddress,
        });
        response.cookie(
          SESSION_COOKIE_NAME,
          result.sessionToken,
          cookieOptions(result.expiresAt)
        );
        response.set("Cache-Control", "no-store").status(200).json({
          user: result.user,
          csrfToken: result.csrfToken,
        });
      } catch (error) {
        next(error);
      }
    },

    async session(request, response, next) {
      try {
        const csrfToken = await authService.refreshCsrf(request.adminSession);
        response.set("Cache-Control", "no-store").status(200).json({
          user: request.adminUser,
          csrfToken,
        });
      } catch (error) {
        next(error);
      }
    },

    async logout(request, response, next) {
      try {
        await authService.logout(request.adminSession, request.adminUser.id);
        response.clearCookie(SESSION_COOKIE_NAME, cookieOptions(new Date(0)));
        response.status(204).end();
      } catch (error) {
        next(error);
      }
    },

    async setupPassword(request, response, next) {
      try {
        await authService.consumePasswordToken({
          token: request.body.token,
          password: request.body.password,
          purpose: "setup",
        });
        response.status(204).end();
      } catch (error) {
        next(error);
      }
    },

    async resetPassword(request, response, next) {
      try {
        await authService.consumePasswordToken({
          token: request.body.token,
          password: request.body.password,
          purpose: "reset",
        });
        response.status(204).end();
      } catch (error) {
        next(error);
      }
    },

    async changePassword(request, response, next) {
      try {
        await authService.changePassword({
          userId: request.adminUser.id,
          currentPassword: request.body.currentPassword,
          newPassword: request.body.newPassword,
        });
        response.clearCookie(SESSION_COOKIE_NAME, cookieOptions(new Date(0)));
        response.status(204).end();
      } catch (error) {
        next(error);
      }
    },
  };
}

export { SESSION_COOKIE_NAME };
