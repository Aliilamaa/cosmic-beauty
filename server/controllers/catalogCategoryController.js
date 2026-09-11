import { removeCategoryImageUploadTemporaryFile } from "../utils/imageProcessing.js";

async function discardTemporaryUpload(file) {
  try {
    await removeCategoryImageUploadTemporaryFile(file);
  } catch {
    console.error("Category image temporary upload cleanup failed");
  }
}

export function createCatalogCategoryController({
  service,
  categoryImageService = null,
}) {
  return {
    list: async (_q, r, n) => {
      try {
        r.json({ categories: await service.listCategories() });
      } catch (e) {
        n(e);
      }
    },
    create: async (q, r, n) => {
      try {
        r.status(201).json({
          category: await service.createCategory(q.body, q.adminUser.id),
        });
      } catch (e) {
        n(e);
      }
    },
    update: async (q, r, n) => {
      try {
        r.json({
          category: await service.updateCategory(
            q.params.id,
            q.body,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    reorder: async (q, r, n) => {
      try {
        r.json(await service.reorderCategories(q.body, q.adminUser.id));
      } catch (e) {
        n(e);
      }
    },
    archive: async (q, r, n) => {
      try {
        r.json({
          category: await service.setCategoryActive(
            q.params.id,
            false,
            q.body,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    reactivate: async (q, r, n) => {
      try {
        r.json({
          category: await service.setCategoryActive(
            q.params.id,
            true,
            q.body,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    uploadImage: async (q, r, n) => {
      try {
        const category = await categoryImageService.replace(
          q.params.id,
          q.file,
          q.body,
          q.adminUser.id
        );
        await discardTemporaryUpload(q.file);
        r.status(201).json({ category });
      } catch (e) {
        await discardTemporaryUpload(q.file);
        n(e);
      }
    },
    removeImage: async (q, r, n) => {
      try {
        r.json({
          category: await categoryImageService.remove(
            q.params.id,
            q.body?.expectedVersion,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    readImage: async (q, r, n) => {
      try {
        const body = await categoryImageService.readAdminImage(
          q.params.imageId,
          q.params.rendition
        );
        r.type("image/webp")
          .set("Cross-Origin-Resource-Policy", "same-site")
          .set("Cache-Control", "private, max-age=300")
          .send(body);
      } catch (e) {
        n(e);
      }
    },
    delete: async (q, r, n) => {
      try {
        await service.deleteCategory(q.params.id, q.body, q.adminUser.id);
        r.status(204).end();
      } catch (e) {
        n(e);
      }
    },
  };
}
