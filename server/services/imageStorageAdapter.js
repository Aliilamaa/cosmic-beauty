const REQUIRED_METHODS = ["initialize", "put", "read", "delete", "exists"];
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ImageStorageError extends Error {
  constructor(operation, { notFound = false } = {}) {
    super(
      notFound
        ? "Catalog image was not found in storage"
        : "Catalog image storage operation failed"
    );
    this.name = "ImageStorageError";
    this.code = notFound
      ? "IMAGE_STORAGE_NOT_FOUND"
      : `IMAGE_STORAGE_${operation.toUpperCase()}_FAILED`;
  }
}

export function assertImageStorageAdapter(adapter) {
  if (
    !adapter ||
    REQUIRED_METHODS.some((method) => typeof adapter[method] !== "function")
  ) {
    throw new TypeError("A valid image storage adapter is required");
  }
  return adapter;
}

export function createStorageKey(imageId, rendition) {
  if (!UUID.test(imageId) || !["main", "thumbnail"].includes(rendition)) {
    throw new TypeError("Invalid image storage key input");
  }
  return `${imageId}/${rendition}.webp`;
}
