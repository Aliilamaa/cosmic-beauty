import { AppError } from "../utils/appError.js";

export function createAuthenticateAdmin({ authService, cookieName }) {
  return async function authenticateAdmin(request, _response, next) {
    try {
      const session = await authService.authenticateSession(
        request.cookies[cookieName],
        {
          passive:
            request.get("X-Session-Activity") === "passive" ||
            // Browser image loads cannot attach our custom header. An image
            // changed by a background refetch must not keep a session alive.
            (["GET", "HEAD"].includes(request.method) &&
              request.get("Sec-Fetch-Dest") === "image"),
        }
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
