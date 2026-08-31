export function createTrackOrderController({ trackOrderService }) {
  return {
    async track(request, response, next) {
      // Set before dispatch so misses and throttled replies are uncacheable
      // too, not just successful lookups.
      response.set("Cache-Control", "no-store");
      try {
        response.json(
          await trackOrderService.trackOrder(
            request.body,
            request.ip || request.socket?.remoteAddress
          )
        );
      } catch (error) {
        next(error);
      }
    },
  };
}
