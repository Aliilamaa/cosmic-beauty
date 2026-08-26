const CLIENT_ERROR_MESSAGES = new Map([
  [400, "Invalid request body"],
  [413, "Request body is too large"],
  [415, "Unsupported media type"],
]);

export function errorHandler(error, _request, response, next) {
  if (response.headersSent) {
    return next(error);
  }

  const statusCode = Number.isInteger(error.status) ? error.status : 500;
  const exposeAppError =
    error.name === "AppError" && error.expose && statusCode < 500;
  const message = exposeAppError
    ? error.message
    : CLIENT_ERROR_MESSAGES.get(statusCode) || "Internal server error";

  if (statusCode >= 500) {
    console.error("Unhandled API error", { statusCode });
  }

  return response.status(statusCode).json({
    status: "error",
    message,
    ...(exposeAppError ? { code: error.code } : {}),
    ...(exposeAppError && error.details ? { details: error.details } : {}),
  });
}
