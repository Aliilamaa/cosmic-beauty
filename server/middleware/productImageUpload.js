import multer from "multer";
import { randomUUID } from "node:crypto";
import os from "node:os";
import { AppError } from "../utils/appError.js";
import {
  IMAGE_LIMITS,
  removeImageUploadTemporaryFile,
} from "../utils/imageProcessing.js";

const upload = multer({
  storage: multer.diskStorage({
    destination: (_request, _file, callback) => callback(null, os.tmpdir()),
    filename: (_request, _file, callback) =>
      callback(null, `cosmic-product-image-${randomUUID()}.upload`),
  }),
  // multer's fileSize is the largest accepted size; it adds the +1 busboy needs.
  limits: { fileSize: IMAGE_LIMITS.incomingBytes, files: 1, fields: 4 },
});

export function normalizeProductImageUploadError(error) {
  if (!(error instanceof multer.MulterError)) return error;
  if (error?.code === "LIMIT_FILE_SIZE") {
    return new AppError(
      413,
      "Product images must be no larger than 3 MB",
      "PRODUCT_IMAGE_UPLOAD_LIMIT"
    );
  }
  return new AppError(
    422,
    "Invalid product image upload",
    "INVALID_PRODUCT_IMAGE_UPLOAD"
  );
}

export function productImageUpload(request, response, next) {
  upload.single("image")(request, response, (error) => {
    if (!error) return next();
    void removeImageUploadTemporaryFile(request.file)
      .then(() => next(normalizeProductImageUploadError(error)))
      .catch((cleanupError) => next(cleanupError));
  });
}
