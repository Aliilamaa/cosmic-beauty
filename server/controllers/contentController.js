import { removeContentImageUploadTemporaryFile } from "../utils/imageProcessing.js";

export function createContentController({
  contentService,
  contentImageService,
}) {
  return {
    async getHomepage(_request, response, next) {
      try {
        response.json({ homepage: await contentService.getHomepage() });
      } catch (error) {
        next(error);
      }
    },
    async saveHomepage(request, response, next) {
      try {
        response.json({
          homepage: await contentService.saveHomepage(
            request.body,
            request.adminUser.id
          ),
        });
      } catch (error) {
        next(error);
      }
    },
    async getAbout(_request, response, next) {
      try {
        response.json({ about: await contentService.getAbout() });
      } catch (error) {
        next(error);
      }
    },
    async saveAbout(request, response, next) {
      try {
        response.json({
          about: await contentService.saveAbout(
            request.body,
            request.adminUser.id
          ),
        });
      } catch (error) {
        next(error);
      }
    },
    async listPolicies(_request, response, next) {
      try {
        response.json({ policies: await contentService.listPolicies() });
      } catch (error) {
        next(error);
      }
    },
    async getPolicy(request, response, next) {
      try {
        response.json(await contentService.getPolicy(request.params.slug));
      } catch (error) {
        next(error);
      }
    },
    async getPolicyVersion(request, response, next) {
      try {
        response.json({
          policy: await contentService.getPolicyVersion(
            request.params.slug,
            Number(request.params.version)
          ),
        });
      } catch (error) {
        next(error);
      }
    },
    async publishPolicy(request, response, next) {
      try {
        const policy = await contentService.publishPolicy(
          request.params.slug,
          request.body,
          request.adminUser.id
        );
        response.status(201).json({ policy });
      } catch (error) {
        next(error);
      }
    },
    async uploadImage(request, response, next) {
      try {
        const result = await contentImageService.replace(
          request.params.target,
          request.file,
          request.body,
          request.adminUser.id
        );
        await removeContentImageUploadTemporaryFile(request.file);
        response.status(201).json(result);
      } catch (error) {
        try {
          await removeContentImageUploadTemporaryFile(request.file);
        } catch (cleanupError) {
          return next(cleanupError);
        }
        next(error);
      }
    },
    async removeImage(request, response, next) {
      try {
        response.json(
          await contentImageService.remove(
            request.params.target,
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
