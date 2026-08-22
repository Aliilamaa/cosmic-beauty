import { AppError } from "../utils/appError.js";

export function authorizeRoles(...allowedRoles) {
  return function authorize(request, _response, next) {
    if (!request.adminUser || !allowedRoles.includes(request.adminUser.role)) {
      return next(new AppError(403, "Forbidden", "FORBIDDEN"));
    }
    return next();
  };
}
