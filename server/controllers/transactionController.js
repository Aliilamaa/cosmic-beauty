export function createTransactionController({ transactionService }) {
  return {
    async list(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await transactionService.listTransactions(request.query));
      } catch (error) {
        next(error);
      }
    },
    async detail(request, response, next) {
      try {
        response
          .set("Cache-Control", "no-store")
          .json(await transactionService.getTransaction(request.params.id));
      } catch (error) {
        next(error);
      }
    },
  };
}
