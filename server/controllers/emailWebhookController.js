import { AppError } from "../utils/appError.js";

export function createEmailWebhookController({
  emailProvider,
  emailDeliveryService,
}) {
  return {
    async receive(request, response, next) {
      try {
        if (!Buffer.isBuffer(request.body)) {
          throw new AppError(400, "Invalid webhook", "INVALID_WEBHOOK");
        }
        const eventId = request.get("svix-id");
        const timestamp = request.get("svix-timestamp");
        const signature = request.get("svix-signature");
        if (!eventId || !timestamp || !signature) {
          throw new AppError(400, "Invalid webhook", "INVALID_WEBHOOK");
        }
        let event;
        try {
          event = emailProvider.verifyWebhook({
            payload: request.body.toString("utf8"),
            eventId,
            timestamp,
            signature,
          });
        } catch {
          throw new AppError(400, "Invalid webhook", "INVALID_WEBHOOK");
        }
        const result = await emailDeliveryService.recordWebhook({
          eventId,
          event,
        });
        if (!result.accepted && result.reason === "unmatched") {
          throw new AppError(
            503,
            "Webhook delivery is temporarily unavailable",
            "WEBHOOK_RETRY"
          );
        }
        response.status(200).json({ received: true });
      } catch (error) {
        next(error);
      }
    },
  };
}
