export function createStoreDetailsController({ storeDetailsService }) {
  return {
    async get(_request, response, next) {
      try {
        response.status(200).json(await storeDetailsService.getDetails());
      } catch (error) {
        next(error);
      }
    },
    async save(request, response, next) {
      try {
        const details = await storeDetailsService.saveDetails(
          request.body,
          request.adminUser.id
        );
        response.status(200).json({ configured: true, details });
      } catch (error) {
        next(error);
      }
    },
  };
}
