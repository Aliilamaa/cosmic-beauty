export function createCatalogBrandController({ service }) {
  return {
    list: async (q, r, n) => {
      try {
        r.json({ brands: await service.listBrands(q.query) });
      } catch (e) {
        n(e);
      }
    },
    create: async (q, r, n) => {
      try {
        r.status(201).json({
          brand: await service.createBrand(q.body, q.adminUser.id),
        });
      } catch (e) {
        n(e);
      }
    },
    update: async (q, r, n) => {
      try {
        r.json({
          brand: await service.updateBrand(q.params.id, q.body, q.adminUser.id),
        });
      } catch (e) {
        n(e);
      }
    },
    archive: async (q, r, n) => {
      try {
        r.json({
          brand: await service.setBrandActive(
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
          brand: await service.setBrandActive(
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
        await service.deleteBrand(q.params.id, q.body, q.adminUser.id);
        r.status(204).end();
      } catch (e) {
        n(e);
      }
    },
  };
}
