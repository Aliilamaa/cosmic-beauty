/**
 * Limits and validation shared by every path that accepts a product image.
 *
 * These lived inside ProductImageManager, which was fine while it was the
 * only uploader. New Product now stages files before the product exists, and
 * that queue has to enforce the same cap and the same file rules -- a second
 * copy of "6" or "3 MB" would drift the moment one of them changed.
 */

/** Active gallery images a product may hold. Staged files count toward it. */
export const MAX_IMAGES = 6;

/** Largest source file accepted before processing. */
export const MAX_SOURCE_BYTES = 3 * 1024 * 1024;

export const ACCEPTED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** The reason this file cannot be accepted, or "" when it is fine. */
export function sourceFileError(file, label = "Image") {
  if (!ACCEPTED_IMAGE_TYPES.has(file?.type))
    return `${label} must be a JPEG, PNG, or WebP image.`;
  if (file.size > MAX_SOURCE_BYTES)
    return `${label} must be no larger than 3 MB.`;
  return "";
}
