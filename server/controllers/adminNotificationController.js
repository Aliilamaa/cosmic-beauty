export function createAdminNotificationController({
  adminNotificationService,
}) {
  // The recipient always comes from the authenticated session, never from the
  // request, so a caller cannot read or mutate another account's rows.
  const recipient = (request) => request.adminUser.id;

  return {
    async list(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(
            await adminNotificationService.listNotifications(
              recipient(request),
              request.query
            )
          );
      } catch (error) {
        next(error);
      }
    },
    async markRead(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(
            await adminNotificationService.markRead(
              recipient(request),
              request.params.id
            )
          );
      } catch (error) {
        next(error);
      }
    },
    async markAllRead(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await adminNotificationService.markAllRead(recipient(request)));
      } catch (error) {
        next(error);
      }
    },
    async markUnread(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(
            await adminNotificationService.markUnread(
              recipient(request),
              request.params.id
            )
          );
      } catch (error) {
        next(error);
      }
    },
    async dismiss(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(
            await adminNotificationService.dismiss(
              recipient(request),
              request.params.id
            )
          );
      } catch (error) {
        next(error);
      }
    },
  };
}
