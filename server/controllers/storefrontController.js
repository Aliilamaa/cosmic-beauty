export function createStorefrontController({
  storefrontService,
  cartService,
  imageService,
  contentService = null,
}) {
  return {
    async landing(_request, response, next) {
      try {
        const [landing, managedContent] = await Promise.all([
          storefrontService.getLanding(),
          contentService
            ? contentService.getPublicLandingContent()
            : Promise.resolve({ homepage: null, publishedPolicySlugs: [] }),
        ]);
        response
          .set("Cache-Control", "no-store")
          .json({ ...landing, ...managedContent });
      } catch (error) {
        next(error);
      }
    },
    async products(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await storefrontService.getProducts(request.query));
      } catch (error) {
        next(error);
      }
    },
    async product(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await storefrontService.getProduct(request.params.slug));
      } catch (error) {
        next(error);
      }
    },
    async cart(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await cartService.validateCart(request.body));
      } catch (error) {
        next(error);
      }
    },
    async checkout(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await cartService.validateCheckout(request.body));
      } catch (error) {
        next(error);
      }
    },
    async image(request, response, next) {
      try {
        const body = await imageService.readPublicImage(
          request.params.imageId,
          request.params.rendition
        );
        response
          .type("image/webp")
          .set("Cross-Origin-Resource-Policy", "same-site")
          .set("Cache-Control", "public, max-age=300")
          .send(body);
      } catch (error) {
        next(error);
      }
    },
  };
}
