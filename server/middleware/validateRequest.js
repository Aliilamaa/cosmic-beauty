import { AppError } from "../utils/appError.js";

export function requireJson(request, _response, next) {
  if (!request.is("application/json")) {
    return next(
      new AppError(
        415,
        "Content-Type must be application/json",
        "UNSUPPORTED_MEDIA_TYPE"
      )
    );
  }
  return next();
}
