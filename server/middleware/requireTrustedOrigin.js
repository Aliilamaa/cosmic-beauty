import { AppError } from "../utils/appError.js";

export function createRequireTrustedOrigin(clientUrl) {
  return function requireTrustedOrigin(request, _response, next) {
    if (request.get("Origin") !== clientUrl) {
      return next(new AppError(403, "Forbidden", "UNTRUSTED_ORIGIN"));
    }
    return next();
  };
}
