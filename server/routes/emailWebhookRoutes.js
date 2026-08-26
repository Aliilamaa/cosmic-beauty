import { Router, raw } from "express";
import { createEmailWebhookController } from "../controllers/emailWebhookController.js";

const WEBHOOK_BODY_LIMIT = "100kb";

export function createEmailWebhookRoutes({
  emailProvider,
  emailDeliveryService,
}) {
  const router = Router();
  const controller = createEmailWebhookController({
    emailProvider,
    emailDeliveryService,
  });
  router.post(
    "/",
    raw({ type: "application/json", limit: WEBHOOK_BODY_LIMIT }),
    controller.receive
  );
  return router;
}
