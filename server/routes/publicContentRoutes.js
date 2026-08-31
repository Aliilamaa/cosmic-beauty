import { Router } from "express";
import { createPublicContentController } from "../controllers/publicContentController.js";

export function createPublicContentRoutes({
  contentService,
  contentImageService,
}) {
  const router = Router();
  const controller = createPublicContentController({
    contentService,
    contentImageService,
  });
  router.get("/about", controller.about);
  router.get("/policies/:slug", controller.policy);
  router.get("/images/:imageId/:rendition", controller.image);
  return router;
}
