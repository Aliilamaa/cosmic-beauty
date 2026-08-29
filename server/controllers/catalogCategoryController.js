export function createCatalogCategoryController({ service }) {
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
