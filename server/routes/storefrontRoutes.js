import express, { Router } from "express";
import { createStorefrontController } from "../controllers/storefrontController.js";
import { createTrackOrderController } from "../controllers/trackOrderController.js";

export function createStorefrontRoutes({
  storefrontService,
  cartService,
  imageService,
  brandImageService = null,
  categoryImageService = null,
  trackOrderService,
  contentService = null,
  getClientAddress,
}) {
  const router = Router();
  const controller = createStorefrontController({
    storefrontService,
    cartService,
    imageService,
    brandImageService,
    categoryImageService,
    contentService,
  });
  const trackOrder = createTrackOrderController({
    trackOrderService,
    getClientAddress,
  });
  router.get("/landing", controller.landing);
  router.get("/products", controller.products);
  router.get("/products/:slug", controller.product);
  router.post(
    "/cart/validate",
    express.json({ limit: "32kb" }),
    controller.cart
  );
  router.post(
    "/checkout/validate",
    express.json({ limit: "32kb" }),
    controller.checkout
  );
  router.post(
    "/track-order",
    (_request, response, next) => {
      response.set("Cache-Control", "no-store");
      next();
    },
    express.json({ limit: "8kb" }),
    trackOrder.track
  );
  router.get("/images/:imageId/:rendition", controller.image);
  if (brandImageService)
    router.get("/brands/images/:imageId/:rendition", controller.brandImage);
  if (categoryImageService)
    router.get("/categories/images/:imageId/:rendition", controller.categoryImage);
  return router;
}
