export function createAdminOverviewController({ adminOverviewService }) {
  return {
    async overview(request, response, next) {
      try {
        // The role comes from the authenticated session, never from the
        // request, so the projection cannot be influenced by the caller.
        response
          .set("Cache-Control", "no-store")
          .json(await adminOverviewService.getOverview(request.adminUser.role));
      } catch (error) {
        next(error);
      }
    },
  };
}
