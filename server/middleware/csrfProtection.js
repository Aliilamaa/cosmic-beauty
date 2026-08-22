import { AppError } from "../utils/appError.js";

export function createCsrfProtection({ authService }) {
  return async function csrfProtection(request, _response, next) {
    try {
      const valid = await authService.verifyCsrf(
        request.adminSession.sessionId,
        request.get("X-CSRF-Token")
      );
      if (!valid) throw new AppError(403, "Forbidden", "INVALID_CSRF_TOKEN");
      next();
    } catch (error) {
      next(error);
    }
  };
}
