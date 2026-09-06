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
  /* `expose` is what marks a message as written FOR the client, and only
     AppError -- which we construct by hand, never a pg error, a
     TypeError or an ImageStorageError -- ever carries it. Status was part
     of this test as well, which meant a deliberately authored 503 lost its
     own copy: an order refused because transactional email is down was
     reported to the customer as "Internal server error", which is neither
     true nor actionable. Anything thrown rather than authored still falls
     through to the generic message below, so nothing internal leaks. */
  const exposeAppError = error.name === "AppError" && error.expose;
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
