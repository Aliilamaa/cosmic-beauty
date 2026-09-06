import { removeBrandLogoUploadTemporaryFile } from "../utils/imageProcessing.js";

/* Attempt the temp-upload cleanup, and never let its failure become the
   request's outcome. Returns nothing and throws nothing by design: both
   call sites below have already decided what to report. */
async function discardBrandLogoTemporaryUpload(file) {
  try {
    await removeBrandLogoUploadTemporaryFile(file);
  } catch {
    console.error("Brand logo temporary upload cleanup failed");
  }
}

/* `brandImageService` is optional: without configured image storage the app
   does not mount the logo routes, so these two handlers are never reached. */
export function createCatalogBrandController({
  service,
  brandImageService = null,
}) {
  return {
    list: async (q, r, n) => {
      try {
        r.json({ brands: await service.listBrands(q.query) });
      } catch (e) {
        n(e);
      }
    },
    create: async (q, r, n) => {
      try {
        r.status(201).json({
          brand: await service.createBrand(q.body, q.adminUser.id),
        });
      } catch (e) {
        n(e);
      }
    },
    update: async (q, r, n) => {
      try {
        r.json({
          brand: await service.updateBrand(q.params.id, q.body, q.adminUser.id),
        });
      } catch (e) {
        n(e);
      }
    },
    archive: async (q, r, n) => {
      try {
        r.json({
          brand: await service.setBrandActive(
            q.params.id,
            false,
            q.body,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    reactivate: async (q, r, n) => {
      try {
        r.json({
          brand: await service.setBrandActive(
            q.params.id,
            true,
            q.body,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    /* Upload or replace. One route for both -- the client does not know or
       care whether a logo already exists, and the service treats the prior
       image as "whatever logo_image_id currently points at", which is null
       on the first upload.

       The multipart temp file is always cleaned up on BOTH paths -- multer
       has already spooled it to disk by the time this runs, so an early
       return would leave it there.

       What that cleanup can never do is change the reported outcome. The
       temp file is scratch space in the OS temp directory; by the time it is
       unlinked the permanent renditions are stored and the Brand
       transaction has committed. Reporting a 500 because the scratch copy
       would not delete would call a committed mutation a failure and invite
       a retry that uploads the logo twice. Symmetrically, on the error path
       the caller needs the reason their mutation was refused -- a
       BRAND_VERSION_CONFLICT they can act on -- not a cleanup error that
       masks it.

       So the outcome is decided entirely by the mutation, and a cleanup
       failure is logged and dropped. Logged with a bare message, matching
       maintenanceService: the error carries a temporary path, and nothing
       about the filesystem belongs in a log line or a response.

       This applies ONLY to the temp upload. The permanent files keep their
       full guarantees in brandImageService and the cleanup queue. */
    uploadLogo: async (q, r, n) => {
      try {
        const brand = await brandImageService.replace(
          q.params.id,
          q.file,
          q.body,
          q.adminUser.id
        );
        await discardBrandLogoTemporaryUpload(q.file);
        r.status(201).json({ brand });
      } catch (e) {
        await discardBrandLogoTemporaryUpload(q.file);
        n(e);
      }
    },
    /* Clears the persisted upload only. The client-side static logo pack is
       untouched and the Brand simply falls back to it again. */
    removeLogo: async (q, r, n) => {
      try {
        r.json({
          brand: await brandImageService.remove(
            q.params.id,
            q.body?.expectedVersion,
            q.adminUser.id
          ),
        });
      } catch (e) {
        n(e);
      }
    },
    /* Streamed, not served from a static directory -- the storage root is
       not web-exposed, and the id in the path is looked up to a generated
       storage key, so no client string reaches the filesystem. Private
       caching because this is behind admin auth. */
    readLogo: async (q, r, n) => {
      try {
        const body = await brandImageService.readAdminImage(
          q.params.imageId,
          q.params.rendition
        );
        r.type("image/webp")
          .set("Cross-Origin-Resource-Policy", "same-site")
          .set("Cache-Control", "private, max-age=300")
          .send(body);
      } catch (e) {
        n(e);
      }
    },
    delete: async (q, r, n) => {
      try {
        await service.deleteBrand(q.params.id, q.body, q.adminUser.id);
        r.status(204).end();
      } catch (e) {
        n(e);
      }
    },
  };
}
