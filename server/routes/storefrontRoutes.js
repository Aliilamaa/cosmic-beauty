import express, { Router } from "express";
import { createStorefrontController } from "../controllers/storefrontController.js";

export function createStorefrontRoutes({
  storefrontService,
  cartService,
  imageService,
}) {
  const router = Router();
  const controller = createStorefrontController({
    storefrontService,
    cartService,
    imageService,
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
  router.get("/images/:imageId/:rendition", controller.image);
  return router;
}
