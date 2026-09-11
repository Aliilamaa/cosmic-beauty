import sharp from "sharp";
import { open, rm } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import os from "node:os";
import path from "node:path";
import { AppError } from "./appError.js";

export const IMAGE_LIMITS = Object.freeze({
  incomingBytes: 3 * 1024 * 1024,
  mainBytes: 500 * 1024,
  thumbnailBytes: 100 * 1024,
  mainDimension: 1600,
  thumbnailDimension: 480,
});

const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp"]);
const MIME_FORMATS = new Map([
  ["image/jpeg", "jpeg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);
const QUALITY_STEPS = [80, 74, 68, 62, 56, 50, 44, 40];
const DECODED_PIXEL_LIMIT = 40_000_000;
const TEMPORARY_UPLOAD_NAMES = Object.freeze({
  product:
    /^cosmic-product-image-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.upload$/i,
  content:
    /^cosmic-content-image-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.upload$/i,
  brand:
    /^cosmic-brand-logo-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.upload$/i,
  category:
    /^cosmic-category-image-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.upload$/i,
});
const TRANSIENT_CLEANUP_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const CLEANUP_ATTEMPTS = 3;
const CLEANUP_RETRY_DELAY_MS = 25;

/* One row per upload profile. This was a `content ? … : …` ternary in every
   field, which does not extend to a third caller; the strings below are the
   existing ones moved, not reworded, so no client-visible code changes. */
const PROFILE_ERRORS = Object.freeze({
  product: {
    noun: "Product images",
    invalid: "INVALID_PRODUCT_IMAGE",
    limit: "PRODUCT_IMAGE_UPLOAD_LIMIT",
    mismatch: "PRODUCT_IMAGE_TYPE_MISMATCH",
    output: "PRODUCT_IMAGE_TOO_LARGE",
    cleanup: "PRODUCT_IMAGE_TEMP_CLEANUP_FAILED",
  },
  content: {
    noun: "Content images",
    invalid: "INVALID_CONTENT_IMAGE",
    limit: "CONTENT_IMAGE_UPLOAD_LIMIT",
    mismatch: "CONTENT_IMAGE_TYPE_MISMATCH",
    output: "CONTENT_IMAGE_TOO_LARGE",
    cleanup: "CONTENT_IMAGE_TEMP_CLEANUP_FAILED",
  },
  brand: {
    noun: "Brand logos",
    invalid: "INVALID_BRAND_LOGO",
    limit: "BRAND_LOGO_UPLOAD_LIMIT",
    mismatch: "BRAND_LOGO_TYPE_MISMATCH",
    output: "BRAND_LOGO_TOO_LARGE",
    cleanup: "BRAND_LOGO_TEMP_CLEANUP_FAILED",
  },
  category: {
    noun: "Category images",
    invalid: "INVALID_CATEGORY_IMAGE",
    limit: "CATEGORY_IMAGE_UPLOAD_LIMIT",
    mismatch: "CATEGORY_IMAGE_TYPE_MISMATCH",
    output: "CATEGORY_IMAGE_TOO_LARGE",
    cleanup: "CATEGORY_IMAGE_TEMP_CLEANUP_FAILED",
  },
});

function imageError(profile, kind = "invalid") {
  const codes = PROFILE_ERRORS[profile];
  const messages = {
    invalid: "Upload a valid JPEG, PNG, or WebP image",
    limit: `${codes.noun} must be no larger than 3 MB`,
    mismatch: "The uploaded file type does not match its image content",
    output: "The processed image cannot meet the required size limit",
    cleanup: "Temporary image cleanup failed",
  };
  return new AppError(
    kind === "cleanup" ? 500 : 422,
    messages[kind],
    codes[kind]
  );
}

function resolveTemporaryUploadPath(input, errorFactory, profile) {
  if (typeof input !== "string" || input.length === 0) throw errorFactory();
  const temporaryRoot = path.resolve(os.tmpdir()),
    candidate = path.resolve(input),
    relative = path.relative(temporaryRoot, candidate);
  if (
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !TEMPORARY_UPLOAD_NAMES[profile].test(path.basename(candidate))
  ) {
    throw errorFactory();
  }
  return candidate;
}

async function boundedImageInput(input, profile) {
  if (Buffer.isBuffer(input)) {
    if (input.byteLength === 0 || input.byteLength > IMAGE_LIMITS.incomingBytes)
      throw imageError(profile, "limit");
    return input;
  }
  const candidate = resolveTemporaryUploadPath(
    input,
    () => imageError(profile),
    profile
  );
  let handle;
  let contents;
  let operationError = null;
  try {
    handle = await open(candidate, "r");
    const details = await handle.stat();
    if (!details.isFile() || details.size === 0)
      throw imageError(profile, "limit");
    if (details.size > IMAGE_LIMITS.incomingBytes)
      throw imageError(profile, "limit");

    const boundedContents = Buffer.allocUnsafe(IMAGE_LIMITS.incomingBytes + 1);
    let bytesRead = 0;
    while (bytesRead < boundedContents.byteLength) {
      const result = await handle.read(
        boundedContents,
        bytesRead,
        boundedContents.byteLength - bytesRead,
        bytesRead
      );
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    if (bytesRead === 0 || bytesRead > IMAGE_LIMITS.incomingBytes)
      throw imageError(profile, "limit");
    contents = boundedContents.subarray(0, bytesRead);
  } catch (error) {
    operationError = error instanceof AppError ? error : imageError(profile);
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        operationError ||= imageError(profile);
      }
    }
  }
  if (operationError) throw operationError;
  return contents;
}

async function readMetadata(input, declaredMimeType, profile) {
  const expectedFormat = declaredMimeType
    ? MIME_FORMATS.get(declaredMimeType.toLowerCase())
    : null;
  if (declaredMimeType && !expectedFormat) throw imageError(profile);
  const metadata = await sharp(input, {
    failOn: "error",
    limitInputPixels: DECODED_PIXEL_LIMIT,
  }).metadata();
  if (
    !ALLOWED_FORMATS.has(metadata.format) ||
    !metadata.width ||
    !metadata.height
  ) {
    throw imageError(profile);
  }
  if (expectedFormat && expectedFormat !== metadata.format) {
    throw imageError(profile, "mismatch");
  }
  return metadata;
}

async function encodeWithinLimit(
  input,
  metadata,
  { maxDimension, maxBytes, profile }
) {
  let dimension = Math.min(
    maxDimension,
    Math.max(metadata.width, metadata.height)
  );
  while (dimension >= 1) {
    for (const quality of QUALITY_STEPS) {
      const output = await sharp(input, {
        failOn: "error",
        limitInputPixels: DECODED_PIXEL_LIMIT,
      })
        .rotate()
        .resize({
          width: dimension,
          height: dimension,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality, effort: 5 })
        .toBuffer({ resolveWithObject: true });
      if (output.data.byteLength <= maxBytes) {
        return {
          buffer: output.data,
          width: output.info.width,
          height: output.info.height,
          byteSize: output.data.byteLength,
        };
      }
    }
    if (dimension === 1) break;
    dimension = Math.max(1, Math.floor(dimension * 0.85));
  }
  throw imageError(profile, "output");
}

async function processImage(input, { declaredMimeType = null, profile }) {
  const contents = await boundedImageInput(input, profile);
  try {
    const metadata = await readMetadata(contents, declaredMimeType, profile);
    const main = await encodeWithinLimit(contents, metadata, {
        maxDimension: IMAGE_LIMITS.mainDimension,
        maxBytes: IMAGE_LIMITS.mainBytes,
        profile,
      }),
      thumbnail = await encodeWithinLimit(contents, metadata, {
        maxDimension: IMAGE_LIMITS.thumbnailDimension,
        maxBytes: IMAGE_LIMITS.thumbnailBytes,
        profile,
      });
    return { main, thumbnail };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw imageError(profile);
  }
}

export function processProductImage(input, { declaredMimeType = null } = {}) {
  return processImage(input, { declaredMimeType, profile: "product" });
}

export function processContentImage(input, { declaredMimeType = null } = {}) {
  return processImage(input, { declaredMimeType, profile: "content" });
}

/* Brand logos run the identical pipeline -- magic-byte format detection, the
   decode-pixel ceiling, EXIF rotation baked in, re-encode to WebP at the same
   1600/480 and 500KB/100KB budgets. Only the error codes differ. */
export function processBrandLogo(input, { declaredMimeType = null } = {}) {
  return processImage(input, { declaredMimeType, profile: "brand" });
}

export function processCategoryImage(input, { declaredMimeType = null } = {}) {
  return processImage(input, { declaredMimeType, profile: "category" });
}

function cleanupFailure(profile, cause) {
  const error = imageError(profile, "cleanup");
  if (cause) {
    Object.defineProperty(error, "cause", {
      value: cause,
      configurable: true,
    });
  }
  return error;
}

async function removeTemporaryFile(
  file,
  { remove = rm, pause = wait, profile }
) {
  if (!file?.path) return;
  const candidate = resolveTemporaryUploadPath(
    file.path,
    () => cleanupFailure(profile),
    profile
  );
  for (let attempt = 1; attempt <= CLEANUP_ATTEMPTS; attempt += 1) {
    try {
      await remove(candidate, { force: true });
      return;
    } catch (error) {
      if (error?.code === "ENOENT") return;
      if (
        !TRANSIENT_CLEANUP_CODES.has(error?.code) ||
        attempt === CLEANUP_ATTEMPTS
      ) {
        throw cleanupFailure(profile, error);
      }
      await pause(CLEANUP_RETRY_DELAY_MS);
    }
  }
}

export function removeImageUploadTemporaryFile(file, options = {}) {
  return removeTemporaryFile(file, { ...options, profile: "product" });
}

export function removeContentImageUploadTemporaryFile(file, options = {}) {
  return removeTemporaryFile(file, { ...options, profile: "content" });
}

export function removeBrandLogoUploadTemporaryFile(file, options = {}) {
  return removeTemporaryFile(file, { ...options, profile: "brand" });
}

export function removeCategoryImageUploadTemporaryFile(file, options = {}) {
  return removeTemporaryFile(file, { ...options, profile: "category" });
}
