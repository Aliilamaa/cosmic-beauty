const REQUIRED_METHODS = ["initialize", "put", "read", "delete", "exists"];
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/* The one logical-key rule, shared by every adapter so a second copy cannot
   drift from this one or from the storage_key CHECK constraints the image
   tables carry. A logical key is always bare -- `<uuid>/<rendition>.webp` --
   because that is what the database stores; any namespace an adapter needs is
   the adapter's own business and is added after validation. */
export const STORAGE_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(main|thumbnail)\.webp$/i;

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

/* Every adapter calls this before it touches a disk or a network, so a
   malformed key is rejected at the boundary rather than resolved into a path
   or a request. The newline guard is not redundant: an unanchored-by-newline
   `$` also matches before a trailing "\n", so `<uuid>/main.webp\n` would
   otherwise satisfy the pattern. */
export function assertStorageKey(key) {
  if (typeof key !== "string" || /[\r\n]/.test(key) || !STORAGE_KEY.test(key)) {
    throw new TypeError("Invalid image storage key");
  }
  return key;
}

export function createStorageKey(imageId, rendition) {
  if (!UUID.test(imageId) || !["main", "thumbnail"].includes(rendition)) {
    throw new TypeError("Invalid image storage key input");
  }
  return `${imageId}/${rendition}.webp`;
}
