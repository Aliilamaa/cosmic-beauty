import { assertClientAddressResolver } from "../utils/clientAddress.js";

export function createTrackOrderController({
  trackOrderService,
  getClientAddress,
}) {
  assertClientAddressResolver(getClientAddress);

  return {
    async track(request, response, next) {
      // Set before dispatch so misses and throttled replies are uncacheable
      // too, not just successful lookups.
      response.set("Cache-Control", "no-store");
      try {
        response.json(
          await trackOrderService.trackOrder(
            request.body,
            getClientAddress(request)
          )
        );
      } catch (error) {
        next(error);
      }
    },
  };
}
