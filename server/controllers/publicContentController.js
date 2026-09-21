export function createPublicContentController({
  contentService,
  contentImageService,
}) {
  return {
    async about(_request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json({ about: await contentService.getPublicAbout() });
      } catch (error) {
        next(error);
      }
    },
    async policy(request, response, next) {
      try {
        response.set("Cache-Control", "no-store").json({
          policy: await contentService.getPublicPolicy(
            request.params.slug,
            request.query.version
          ),
        });
      } catch (error) {
        next(error);
      }
    },
    async image(request, response, next) {
      try {
        const body = await contentImageService.readPublicImage(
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
