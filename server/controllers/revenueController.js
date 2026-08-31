export function createRevenueController({ revenueService }) {
  return {
    async monthly(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await revenueService.getMonthlyRevenue(request.query));
      } catch (error) {
        next(error);
      }
    },
  };
}
