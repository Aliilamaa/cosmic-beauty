export function createStorefrontController({
  storefrontService,
  cartService,
  imageService,
  brandImageService = null,
  categoryImageService = null,
  contentService = null,
}) {
  // Footers on every storefront page need the published policy slugs. Pages
  // that fetch their own payload get them from that same response rather than
  // making a second request.
  const publishedSlugs = () =>
    contentService
      ? contentService.getPublishedPolicySlugs()
      : Promise.resolve([]);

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
        const [products, publishedPolicySlugs] = await Promise.all([
          storefrontService.getProducts(request.query),
          publishedSlugs(),
        ]);
        response
          .set("Cache-Control", "no-store")
          .json({ ...products, publishedPolicySlugs });
      } catch (error) {
        next(error);
      }
    },
    async product(request, response, next) {
      try {
        const [product, publishedPolicySlugs] = await Promise.all([
          storefrontService.getProduct(request.params.slug),
          publishedSlugs(),
        ]);
        response
          .set("Cache-Control", "no-store")
          .json({ ...product, publishedPolicySlugs });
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
        const [checkout, publishedPolicySlugs] = await Promise.all([
          cartService.validateCheckout(request.body),
          publishedSlugs(),
        ]);
        response
          .set("Cache-Control", "no-store")
          .json({ ...checkout, publishedPolicySlugs });
      } catch (error) {
        next(error);
      }
    },
    /* Brand logos are streamed rather than served from a static directory,
       exactly like product and content images: the storage root is not
       web-exposed, and the id in the path is looked up to a generated
       storage key, so no client-supplied string ever reaches the
       filesystem. The service scopes the lookup to ACTIVE brands, so an
       archived brand's logo 404s while its file is retained on disk. */
    async brandImage(request, response, next) {
      try {
        const body = await brandImageService.readPublicImage(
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
    async categoryImage(request, response, next) {
      try {
        const body = await categoryImageService.readPublicImage(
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
    async image(request, response, next) {
      try {
        const body = await imageService.readPublicImage(
          request.params.imageId,
          request.params.rendition
        );
        response
          .type("image/webp")
          .set(
            "Cross-Origin-Resource-Policy",
            request.params.rendition === "thumbnail"
              ? "cross-origin"
              : "same-site"
          )
          .set("Cache-Control", "public, max-age=300")
          .send(body);
      } catch (error) {
        next(error);
      }
    },
  };
}
