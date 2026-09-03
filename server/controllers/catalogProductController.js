export function createCatalogProductController({
  productService,
  imageService,
  recommendationService,
}) {
  return {
    list: async (q, r, n) => {
      try {
        r.json(await productService.listProducts(q.query));
      } catch (e) {
        n(e);
      }
    },
    get: async (q, r, n) => {
      try {
        r.json({ product: await productService.getProduct(q.params.id) });
      } catch (e) {
        n(e);
      }
    },
    activationIssues: async (q, r, n) => {
      try {
        r.json(await productService.getActivationIssues(q.params.id));
      } catch (e) {
        n(e);
      }
    },
    create: async (q, r, n) => {
      try {
        r.status(201).json({
          product: await productService.createProduct(q.body, q.adminUser.id),
        });
      } catch (e) {
        n(e);
      }
    },
    update: async (q, r, n) => {
      try {
        r.json({
          product: await productService.updateProduct(
            q.params.id,
            q.body,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    quickFacts: async (q, r, n) => {
      try {
        r.json(
          await productService.replaceQuickFacts(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    configuration: async (q, r, n) => {
      try {
        r.json(
          await productService.replaceConfiguration(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    createVariant: async (q, r, n) => {
      try {
        r.status(201).json(
          await productService.createVariant(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    updateVariant: async (q, r, n) => {
      try {
        r.json(
          await productService.updateVariant(
            q.params.id,
            q.params.variantId,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    updateVariantSku: async (q, r, n) => {
      try {
        r.json(
          await productService.updateVariantSku(
            q.params.id,
            q.params.variantId,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    convertSellableMode: async (q, r, n) => {
      try {
        r.json(
          await productService.convertSellableMode(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    deleteOptionType: async (q, r, n) => {
      try {
        r.json(
          await productService.deleteOptionType(
            q.params.id,
            q.params.optionTypeId,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    deleteOptionValue: async (q, r, n) => {
      try {
        r.json(
          await productService.deleteOptionValue(
            q.params.id,
            q.params.optionTypeId,
            q.params.optionValueId,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    setVariantActive: async (q, r, n) => {
      try {
        r.json(
          await productService.setVariantActive(
            q.params.id,
            q.params.variantId,
            q.params.action === "reactivate",
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    deleteVariant: async (q, r, n) => {
      try {
        r.json(
          await productService.deleteVariant(
            q.params.id,
            q.params.variantId,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    removeAllVariants: async (q, r, n) => {
      try {
        r.json(
          await productService.removeAllVariants(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    deleteProduct: async (q, r, n) => {
      try {
        r.json(
          await productService.deleteProduct(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    completeLook: async (q, r, n) => {
      try {
        r.json(
          await productService.replaceCompleteLook(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    searchSetComponents: async (q, r, n) => {
      try {
        r.json(
          await productService.searchSetComponentSkus(q.params.id, q.query)
        );
      } catch (e) {
        n(e);
      }
    },
    setConfiguration: async (q, r, n) => {
      try {
        r.json(
          await productService.replaceSetConfiguration(
            q.params.id,
            q.body,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    transition: async (q, r, n) => {
      try {
        r.json({
          product:
            q.params.action === "activate"
              ? await productService.activateProduct(
                  q.params.id,
                  q.body,
                  q.adminUser.id
                )
              : await productService.transitionProduct(
                  q.params.id,
                  q.params.action,
                  q.body.version,
                  q.adminUser.id
                ),
        });
      } catch (e) {
        n(e);
      }
    },
    similar: async (q, r, n) => {
      try {
        r.json({
          products: await recommendationService.getSimilarProducts(q.params.id),
        });
      } catch (e) {
        n(e);
      }
    },
    addImage: async (q, r, n) => {
      try {
        const result = await imageService.addImage(
          q.params.id,
          {
            file: q.file,
            altText: q.body.altText,
            expectedVersion: q.body.expectedVersion,
          },
          q.adminUser.id
        );
        r.status(201).json(result);
      } catch (e) {
        n(e);
      }
    },
    replaceImage: async (q, r, n) => {
      try {
        const result = await imageService.replaceImage(
          q.params.id,
          q.params.imageId,
          {
            file: q.file,
            altText: q.body.altText,
            expectedVersion: q.body.expectedVersion,
          },
          q.adminUser.id
        );
        r.json(result);
      } catch (e) {
        n(e);
      }
    },
    reorderImages: async (q, r, n) => {
      try {
        r.json(
          await imageService.reorderImages(
            q.params.id,
            q.body.imageIds,
            q.body.expectedVersion,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    archiveImage: async (q, r, n) => {
      try {
        r.json(
          await imageService.archiveImage(
            q.params.id,
            q.params.imageId,
            q.body.expectedVersion,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    restoreImage: async (q, r, n) => {
      try {
        r.json(
          await imageService.restoreImage(
            q.params.id,
            q.params.imageId,
            q.body.expectedVersion,
            q.adminUser.id
          )
        );
      } catch (e) {
        n(e);
      }
    },
    readImage: async (q, r, n) => {
      try {
        const body = await imageService.readImage(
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
  };
}
