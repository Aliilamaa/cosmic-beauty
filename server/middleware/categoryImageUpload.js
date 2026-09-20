import multer from "multer";
import { randomUUID } from "node:crypto";
import os from "node:os";
import { AppError } from "../utils/appError.js";
import {
  IMAGE_LIMITS,
  removeCategoryImageUploadTemporaryFile,
} from "../utils/imageProcessing.js";

const upload = multer({
  storage: multer.diskStorage({
    destination: (_request, _file, callback) => callback(null, os.tmpdir()),
    filename: (_request, _file, callback) =>
      callback(null, `cosmic-category-image-${randomUUID()}.upload`),
  }),
  // multer's fileSize is the largest accepted size; it adds the +1 busboy needs.
  limits: { fileSize: IMAGE_LIMITS.incomingBytes, files: 1, fields: 1 },
});

export function categoryImageUpload(request, response, next) {
  upload.single("image")(request, response, (error) => {
    if (!error) return next();
    const normalized =
      error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE"
        ? new AppError(
            413,
            "Category images must be no larger than 3 MB",
            "CATEGORY_IMAGE_UPLOAD_LIMIT"
          )
        : new AppError(
            422,
            "Invalid category image upload",
            "INVALID_CATEGORY_IMAGE_UPLOAD"
          );
    void removeCategoryImageUploadTemporaryFile(request.file)
      .then(() => next(normalized))
      .catch(next);
  });
}
