import { AppError } from "../utils/appError.js";

export function createAuthenticateAdmin({ authService, cookieName }) {
  return async function authenticateAdmin(request, _response, next) {
    try {
      const session = await authService.authenticateSession(
        request.cookies[cookieName]
      );
      if (!session) {
        throw new AppError(
          401,
          "Authentication required",
          "AUTHENTICATION_REQUIRED"
        );
      }
      request.adminSession = session;
      request.adminUser = session.user;
      next();
    } catch (error) {
      next(error);
    }
  };
}
