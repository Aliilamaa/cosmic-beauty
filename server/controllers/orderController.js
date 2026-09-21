import { assertClientAddressResolver } from "../utils/clientAddress.js";

export function createPublicOrderController({
  orderService,
  getClientAddress,
}) {
  assertClientAddressResolver(getClientAddress);

  return {
    async create(request, response, next) {
      try {
        const result = await orderService.placeOrder(
          request.body,
          request.get("Idempotency-Key"),
          getClientAddress(request)
        );
        response
          .status(result.replayed ? 200 : 201)
          .set("Cache-Control", "no-store")
          .json(result);
      } catch (error) {
        next(error);
      }
    },
  };
}

export function createAdminOrderController({ orderService }) {
  return {
    async list(request, response, next) {
      try {
        response.json(await orderService.listOrders(request.query));
      } catch (error) {
        next(error);
      }
    },
    async detail(request, response, next) {
      try {
        response.json(await orderService.getOrder(request.params.id));
      } catch (error) {
        next(error);
      }
    },
    async status(request, response, next) {
      try {
        response.json(
          await orderService.updateStatus(
            request.params.id,
            request.body,
            request.adminUser.id
          )
        );
      } catch (error) {
        next(error);
      }
    },
    async payment(request, response, next) {
      try {
        response.json(
          await orderService.updatePayment(
            request.params.id,
            request.body,
            request.adminUser.id
          )
        );
      } catch (error) {
        next(error);
      }
    },
    async returnedStock(request, response, next) {
      try {
        response.json(
          await orderService.confirmReturnedStock(
            request.params.id,
            request.body,
            request.adminUser.id
          )
        );
      } catch (error) {
        next(error);
      }
    },
    async refund(request, response, next) {
      try {
        response.json(
          await orderService.refundOrder(
            request.params.id,
            request.body,
            request.adminUser.id
          )
        );
      } catch (error) {
        next(error);
      }
    },
  };
}
