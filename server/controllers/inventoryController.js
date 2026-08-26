export function createInventoryController({ service }) {
  return {
    list: async (q, r, n) => {
      try {
        r.json(await service.listInventory(q.query));
      } catch (e) {
        n(e);
      }
    },
    history: async (q, r, n) => {
      try {
        r.json(await service.listHistory(q.params.variantId, q.query));
      } catch (e) {
        n(e);
      }
    },
    adjust: async (q, r, n) => {
      try {
        r.json(
          await service.adjustInventory(
            q.params.variantId,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    updateLowStockThreshold: async (q, r, n) => {
      try {
        r.json(
          await service.updateLowStockThreshold(
            q.params.variantId,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
  };
}
