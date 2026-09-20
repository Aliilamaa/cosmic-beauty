import multer from "multer";
import { randomUUID } from "node:crypto";
import os from "node:os";
import { AppError } from "../utils/appError.js";
import {
  IMAGE_LIMITS,
  removeBrandLogoUploadTemporaryFile,
} from "../utils/imageProcessing.js";

/* Same shape as contentImageUpload: the multipart body is spooled to a
   generated name in the OS temp directory, never to a client-supplied one,
   and the filename pattern is the token processImage() checks before it will
   open the file at all.
   fields:2 -- a logo upload carries altText and expectedVersion, nothing
   else. The size limit is deliberately one byte over the real ceiling so
   that an oversize file trips multer's own guard here rather than being
   read into memory downstream. */
const upload = multer({
  storage: multer.diskStorage({
    destination: (_request, _file, callback) => callback(null, os.tmpdir()),
    filename: (_request, _file, callback) =>
      callback(null, `cosmic-brand-logo-${randomUUID()}.upload`),
  }),
  // multer's fileSize is the largest accepted size; it adds the +1 busboy needs.
  limits: { fileSize: IMAGE_LIMITS.incomingBytes, files: 1, fields: 2 },
});

export function normalizeBrandLogoUploadError(error) {
  if (!(error instanceof multer.MulterError)) return error;
  if (error.code === "LIMIT_FILE_SIZE") {
    return new AppError(
      413,
      "Brand logos must be no larger than 3 MB",
      "BRAND_LOGO_UPLOAD_LIMIT"
    );
  }
  return new AppError(
    422,
    "Invalid brand logo upload",
    "INVALID_BRAND_LOGO_UPLOAD"
  );
}

export function brandLogoUpload(request, response, next) {
  upload.single("image")(request, response, (error) => {
    if (!error) return next();
    void removeBrandLogoUploadTemporaryFile(request.file)
      .then(() => next(normalizeBrandLogoUploadError(error)))
      .catch(next);
  });
}
