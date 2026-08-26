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
const TEMPORARY_UPLOAD_NAME =
  /^cosmic-product-image-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.upload$/i;
const TRANSIENT_CLEANUP_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const CLEANUP_ATTEMPTS = 3;
const CLEANUP_RETRY_DELAY_MS = 25;

function invalidImage() {
  return new AppError(
    422,
    "Upload a valid JPEG, PNG, or WebP image",
    "INVALID_PRODUCT_IMAGE"
  );
}

function resolveTemporaryUploadPath(input, errorFactory) {
  if (typeof input !== "string" || input.length === 0) throw errorFactory();
  const temporaryRoot = path.resolve(os.tmpdir()),
    candidate = path.resolve(input),
    relative = path.relative(temporaryRoot, candidate);
  if (
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    !TEMPORARY_UPLOAD_NAME.test(path.basename(candidate))
  ) {
    throw errorFactory();
  }
  return candidate;
}

function uploadLimitError() {
  return new AppError(
    422,
    "Product images must be no larger than 3 MB",
    "PRODUCT_IMAGE_UPLOAD_LIMIT"
  );
}

async function boundedImageInput(input) {
  if (Buffer.isBuffer(input)) {
    if (input.byteLength === 0 || input.byteLength > IMAGE_LIMITS.incomingBytes)
      throw uploadLimitError();
    return input;
  }
  const candidate = resolveTemporaryUploadPath(input, invalidImage);
  let handle;
  let contents;
  let operationError = null;
  try {
    handle = await open(candidate, "r");
    const details = await handle.stat();
    if (!details.isFile() || details.size === 0) throw uploadLimitError();
    if (details.size > IMAGE_LIMITS.incomingBytes) throw uploadLimitError();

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
      throw uploadLimitError();
    contents = boundedContents.subarray(0, bytesRead);
  } catch (error) {
    operationError = error instanceof AppError ? error : invalidImage();
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        operationError ||= invalidImage();
      }
    }
  }
  if (operationError) throw operationError;
  return contents;
}

async function readMetadata(input, declaredMimeType) {
  const expectedFormat = declaredMimeType
    ? MIME_FORMATS.get(declaredMimeType.toLowerCase())
    : null;
  if (declaredMimeType && !expectedFormat) throw invalidImage();
  const metadata = await sharp(input, {
    failOn: "error",
    limitInputPixels: DECODED_PIXEL_LIMIT,
  }).metadata();
  if (
    !ALLOWED_FORMATS.has(metadata.format) ||
    !metadata.width ||
    !metadata.height
  ) {
    throw invalidImage();
  }
  if (expectedFormat && expectedFormat !== metadata.format) {
    throw new AppError(
      422,
      "The uploaded file type does not match its image content",
      "PRODUCT_IMAGE_TYPE_MISMATCH"
    );
  }
  return metadata;
}

async function encodeWithinLimit(input, metadata, { maxDimension, maxBytes }) {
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
  throw new AppError(
    422,
    "The processed image cannot meet the required size limit",
    "PRODUCT_IMAGE_TOO_LARGE"
  );
}

export async function processProductImage(
  input,
  { declaredMimeType = null } = {}
) {
  const contents = await boundedImageInput(input);
  try {
    const metadata = await readMetadata(contents, declaredMimeType);
    const main = await encodeWithinLimit(contents, metadata, {
        maxDimension: IMAGE_LIMITS.mainDimension,
        maxBytes: IMAGE_LIMITS.mainBytes,
      }),
      thumbnail = await encodeWithinLimit(contents, metadata, {
        maxDimension: IMAGE_LIMITS.thumbnailDimension,
        maxBytes: IMAGE_LIMITS.thumbnailBytes,
      });
    return { main, thumbnail };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      422,
      "Upload a valid JPEG, PNG, or WebP image",
      "INVALID_PRODUCT_IMAGE"
    );
  }
}

function cleanupFailure(cause) {
  const error = new AppError(
    500,
    "Temporary image cleanup failed",
    "PRODUCT_IMAGE_TEMP_CLEANUP_FAILED"
  );
  if (cause) {
    Object.defineProperty(error, "cause", {
      value: cause,
      configurable: true,
    });
  }
  return error;
}

export async function removeImageUploadTemporaryFile(
  file,
  { remove = rm, pause = wait } = {}
) {
  if (!file?.path) return;
  const candidate = resolveTemporaryUploadPath(file.path, cleanupFailure);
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
        throw cleanupFailure(error);
      }
      await pause(CLEANUP_RETRY_DELAY_MS);
    }
  }
}
