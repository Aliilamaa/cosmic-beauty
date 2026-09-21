import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import sharp from "sharp";
import { createBrandImageService } from "../services/brandImageService.js";
import { createCatalogBrandService } from "../services/catalogBrandService.js";
import { createLocalImageStorageAdapter } from "../services/localImageStorageAdapter.js";
import { processBrandLogo } from "../utils/imageProcessing.js";
import { createCatalogBrandController } from "../controllers/catalogBrandController.js";

/* Gate 2 Brand logo integration.
 *
 * Runs against cosmic_beauty_test only -- the connection is built from the
 * TEST_DB_* variables and nothing else, so it cannot reach the dev database
 * even if .env is loaded. Storage is a throwaway directory under the OS temp
 * dir, so nothing here touches a configured image root.
 */
loadEnvironment({ path: ".env.test", quiet: true });

const DB = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
  database: process.env.TEST_DB_NAME,
};

assert.equal(
  DB.database,
  "cosmic_beauty_test",
  "Brand logo tests must only ever run against cosmic_beauty_test"
);

let pool;
let storageRoot;
let imageStorage;
let brandImages;
let brands;
let actorUserId;

/* A logo with a genuinely transparent region, so alpha survival is a real
   assertion rather than a metadata flag on a fully opaque image. */
async function transparentLogo() {
  const opaqueHalf = await sharp({
    create: {
      width: 100,
      height: 100,
      channels: 4,
      background: { r: 200, g: 30, b: 90, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  return sharp({
    create: {
      width: 200,
      height: 100,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: opaqueHalf, left: 0, top: 0 }])
    .png()
    .toBuffer();
}

async function opaqueLogo(width = 300, height = 120) {
  return sharp({
    create: { width, height, channels: 3, background: "#204080" },
  })
    .png()
    .toBuffer();
}

/* Mimics what brandLogoUpload leaves on disk: a spooled temp file whose name
   matches the pattern processBrandLogo will accept. */
async function spool(buffer) {
  const filePath = path.join(
    os.tmpdir(),
    `cosmic-brand-logo-${randomUUID()}.upload`
  );
  await fs.writeFile(filePath, buffer);
  return { path: filePath, mimetype: "image/png" };
}

async function createBrand(name) {
  return brands.createBrand({ name }, actorUserId);
}

async function keysFor(imageId) {
  const result = await pool.query(
    "SELECT main_storage_key,thumbnail_storage_key FROM brand_images WHERE id=$1",
    [imageId]
  );
  return result.rowCount
    ? [result.rows[0].main_storage_key, result.rows[0].thumbnail_storage_key]
    : [];
}

/* Counts stored rendition FILES, not <uuid>/ directories.

   The storage adapter removes a key's file and then tries to remove its
   parent directory, which only succeeds once the directory is empty; because
   the two renditions of one image are deleted concurrently, an emptied
   directory can briefly survive its files. That is existing adapter
   behaviour shared with product and content images, and it is not what these
   tests are about -- what matters is whether the bytes are still there.
   The root is reset between tests so a count describes one test. */
async function storedFileCount() {
  const files = await fs
    .readdir(storageRoot, { recursive: true, withFileTypes: true })
    .catch(() => []);
  return files.filter((entry) => entry.isFile()).length;
}

async function resetStorage() {
  for (const entry of await fs.readdir(storageRoot).catch(() => [])) {
    await fs.rm(path.join(storageRoot, entry), {
      recursive: true,
      force: true,
    });
  }
}

before(async () => {
  pool = new pg.Pool(DB);
  storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cb-brand-logos-"));
  imageStorage = createLocalImageStorageAdapter({ rootDirectory: storageRoot });
  await imageStorage.initialize();
  brandImages = createBrandImageService({ pool, imageStorage });
  brands = createCatalogBrandService({ pool, brandImages });

  /* One fixed actor, reused across runs rather than created per run.
     Audit rows are append-only (a trigger enforces it), so every mutation
     here permanently references this user and it can never be deleted --
     making a fresh one each run would pile up admin_users forever.
     password_hash and password_set_at must be set or null together. */
  const username = "zz_logo_tester";
  const existing = await pool.query(
    "SELECT id FROM admin_users WHERE username=$1",
    [username]
  );
  actorUserId = existing.rowCount
    ? existing.rows[0].id
    : (
        await pool.query(
          `INSERT INTO admin_users(id,name,username,email,password_hash,password_set_at,role)
           VALUES($1,'Logo Tester',$2,'zz_logo_tester@test.local','x',now(),'admin')
           RETURNING id`,
          [randomUUID(), username]
        )
      ).rows[0].id;
});

beforeEach(async () => {
  await pool.query(
    "UPDATE catalog_brands SET logo_image_id=NULL WHERE logo_image_id IS NOT NULL"
  );
  await pool.query("DELETE FROM brand_images");
  await pool.query("DELETE FROM brand_image_cleanup_queue");
  await pool.query("DELETE FROM catalog_brands WHERE name LIKE 'ZZ Logo%'");
  await resetStorage();
});

after(async () => {
  await pool.query(
    "UPDATE catalog_brands SET logo_image_id=NULL WHERE logo_image_id IS NOT NULL"
  );
  await pool.query("DELETE FROM brand_images");
  await pool.query("DELETE FROM brand_image_cleanup_queue");
  await pool.query("DELETE FROM catalog_brands WHERE name LIKE 'ZZ Logo%'");
  /* audit_events and the actor are deliberately left behind: the audit trail
     is immutable by trigger, and it references the actor. */
  await pool.end();
  await fs.rm(storageRoot, { recursive: true, force: true });
});

test("a Brand with no uploaded logo reports logo: null everywhere", async () => {
  const created = await createBrand("ZZ Logo Plain");
  assert.equal(created.logo, null, "create result");

  const listed = (await brands.listBrands({ search: "ZZ Logo Plain" }))[0];
  assert.equal(listed.logo, null, "list result");

  const renamed = await brands.updateBrand(
    created.id,
    { name: "ZZ Logo Plain Renamed", version: created.version },
    actorUserId
  );
  assert.equal(renamed.logo, null, "update result");
});

test("upload returns the hydrated Brand and never leaks storage details", async () => {
  const brand = await createBrand("ZZ Logo Upload");
  const file = await spool(await opaqueLogo());
  const updated = await brandImages.replace(
    brand.id,
    file,
    { altText: "Upload Co logo", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });

  assert.equal(updated.id, brand.id);
  assert.equal(updated.name, "ZZ Logo Upload");
  assert.equal(updated.version, brand.version + 1, "version bumps");
  assert.equal(updated.logo.altText, "Upload Co logo");
  assert.match(updated.logo.id, /^[0-9a-f-]{36}$/);

  // The response carries the id and alt text and nothing else about the file.
  assert.deepEqual(Object.keys(updated.logo).sort(), ["altText", "id"]);
  const serialized = JSON.stringify(updated);
  assert.ok(!serialized.includes("main.webp"), "no storage key");
  assert.ok(!serialized.includes("webp"), "no media internals");
  assert.ok(!serialized.includes(storageRoot), "no filesystem path");

  // list agrees with the mutation result -- one canonical shape.
  const listed = (await brands.listBrands({ search: "ZZ Logo Upload" }))[0];
  assert.deepEqual(listed.logo, updated.logo);
});

test("upload preserves transparency instead of flattening onto a background", async () => {
  const brand = await createBrand("ZZ Logo Alpha");
  const file = await spool(await transparentLogo());
  const updated = await brandImages.replace(
    brand.id,
    file,
    { altText: "", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });

  const [mainKey] = await keysFor(updated.logo.id);
  const stored = await imageStorage.read(mainKey);
  const metadata = await sharp(stored).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.hasAlpha, true, "alpha channel survives the encode");

  const raw = await sharp(stored)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, channels } = raw.info;
  const alphaAt = (y, x) => raw.data[(y * width + x) * channels + 3];
  assert.equal(alphaAt(10, 5), 255, "opaque half stays opaque");
  assert.equal(alphaAt(10, width - 5), 0, "transparent half stays transparent");
});

test("replace swaps the file, keeps one image row, and collects the old files", async () => {
  const brand = await createBrand("ZZ Logo Replace");
  const first = await spool(await opaqueLogo());
  const afterFirst = await brandImages.replace(
    brand.id,
    first,
    { altText: "first", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(first.path, { force: true });
  const firstKeys = await keysFor(afterFirst.logo.id);
  assert.equal(await storedFileCount(), 2, "one image: main + thumbnail");

  const second = await spool(await opaqueLogo(240, 240));
  const afterSecond = await brandImages.replace(
    brand.id,
    second,
    { altText: "second", expectedVersion: String(afterFirst.version) },
    actorUserId
  );
  await fs.rm(second.path, { force: true });

  assert.notEqual(afterSecond.logo.id, afterFirst.logo.id, "new image row");
  assert.equal(afterSecond.logo.altText, "second");
  assert.equal(afterSecond.version, afterFirst.version + 1);

  const rows = await pool.query("SELECT id FROM brand_images");
  assert.equal(rows.rowCount, 1, "the superseded row is gone");

  // Old files collected only after the new reference committed.
  await assert.rejects(() => imageStorage.read(firstKeys[0]));
  assert.equal(await storedFileCount(), 2, "no accumulation on disk");
  const queued = await pool.query(
    "SELECT count(*)::int n FROM brand_image_cleanup_queue"
  );
  assert.equal(queued.rows[0].n, 0, "queue drained");
});

test("a failed replacement keeps the old logo and discards the new files", async () => {
  const brand = await createBrand("ZZ Logo Rollback");
  const good = await spool(await opaqueLogo());
  const established = await brandImages.replace(
    brand.id,
    good,
    { altText: "keep me", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(good.path, { force: true });
  const establishedKeys = await keysFor(established.logo.id);

  // Stale version: the files are written, then the DB mutation is refused.
  const doomed = await spool(await opaqueLogo(320, 160));
  await assert.rejects(
    () =>
      brandImages.replace(
        brand.id,
        doomed,
        { altText: "nope", expectedVersion: String(brand.version) },
        actorUserId
      ),
    (error) => error.code === "BRAND_VERSION_CONFLICT" && error.status === 409
  );
  await fs.rm(doomed.path, { force: true });

  // The valid logo is untouched, in the row and on disk.
  const reread = (await brands.listBrands({ search: "ZZ Logo Rollback" }))[0];
  assert.deepEqual(reread.logo, established.logo, "old logo intact");
  assert.ok(await imageStorage.read(establishedKeys[0]), "old file intact");

  // The newly written files were cleaned up rather than orphaned.
  assert.equal(await storedFileCount(), 2, "rejected upload left nothing");
  const rows = await pool.query("SELECT count(*)::int n FROM brand_images");
  assert.equal(rows.rows[0].n, 1);
});

test("remove clears the reference, then deletes the files", async () => {
  const brand = await createBrand("ZZ Logo Remove");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "bye", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });
  const keys = await keysFor(withLogo.logo.id);

  const cleared = await brandImages.remove(
    brand.id,
    String(withLogo.version),
    actorUserId
  );
  assert.equal(cleared.logo, null);
  assert.equal(cleared.version, withLogo.version + 1);
  await assert.rejects(() => imageStorage.read(keys[0]));
  assert.equal(await storedFileCount(), 0);
});

test("remove reports BRAND_LOGO_NOT_FOUND when there is no persisted upload", async () => {
  const brand = await createBrand("ZZ Logo Missing");
  await assert.rejects(
    () => brandImages.remove(brand.id, String(brand.version), actorUserId),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND" && error.status === 404
  );
});

test("a stale expectedVersion is refused on remove and changes nothing", async () => {
  const brand = await createBrand("ZZ Logo Stale Remove");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "stay", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });

  await assert.rejects(
    () => brandImages.remove(brand.id, String(brand.version), actorUserId),
    (error) => error.code === "BRAND_VERSION_CONFLICT" && error.status === 409
  );
  const reread = (
    await brands.listBrands({ search: "ZZ Logo Stale Remove" })
  )[0];
  assert.deepEqual(reread.logo, withLogo.logo, "logo untouched");
  assert.equal(await storedFileCount(), 2);
});

test("invalid, mismatched and oversized uploads are refused before any write", async () => {
  const brand = await createBrand("ZZ Logo Bad Input");

  // Not an image at all.
  const notAnImage = await spool(Buffer.from("this is plainly not a png"));
  await assert.rejects(
    () =>
      brandImages.replace(
        brand.id,
        notAnImage,
        { altText: "", expectedVersion: String(brand.version) },
        actorUserId
      ),
    (error) => error.code === "INVALID_BRAND_LOGO" && error.status === 422
  );
  await fs.rm(notAnImage.path, { force: true });

  // A real PNG declared as a JPEG.
  const lying = await spool(await opaqueLogo());
  lying.mimetype = "image/jpeg";
  await assert.rejects(
    () =>
      brandImages.replace(
        brand.id,
        lying,
        { altText: "", expectedVersion: String(brand.version) },
        actorUserId
      ),
    (error) => error.code === "BRAND_LOGO_TYPE_MISMATCH" && error.status === 422
  );
  await fs.rm(lying.path, { force: true });

  // No file on the request at all.
  await assert.rejects(
    () =>
      brandImages.replace(
        brand.id,
        null,
        { altText: "", expectedVersion: String(brand.version) },
        actorUserId
      ),
    (error) => error.code === "BRAND_LOGO_REQUIRED" && error.status === 422
  );

  // Over the 3 MB incoming ceiling.
  const huge = await spool(Buffer.alloc(3 * 1024 * 1024 + 64, 1));
  await assert.rejects(
    () =>
      brandImages.replace(
        brand.id,
        huge,
        { altText: "", expectedVersion: String(brand.version) },
        actorUserId
      ),
    (error) => error.code === "BRAND_LOGO_UPLOAD_LIMIT" && error.status === 422
  );
  await fs.rm(huge.path, { force: true });

  assert.equal(await storedFileCount(), 0, "nothing was written");
  const rows = await pool.query("SELECT count(*)::int n FROM brand_images");
  assert.equal(rows.rows[0].n, 0);
});

test("expectedVersion must be a digits-only multipart string", async () => {
  const brand = await createBrand("ZZ Logo Version Shape");
  const file = await spool(await opaqueLogo());
  await assert.rejects(
    () =>
      brandImages.replace(
        brand.id,
        file,
        { altText: "", expectedVersion: "3; DROP TABLE" },
        actorUserId
      ),
    (error) => error.status === 422
  );
  await fs.rm(file.path, { force: true });
});

test("archive and reactivate retain the persisted logo", async () => {
  const brand = await createBrand("ZZ Logo Archive");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "kept", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });
  const keys = await keysFor(withLogo.logo.id);

  const archived = await brands.setBrandActive(
    brand.id,
    false,
    { version: withLogo.version },
    actorUserId
  );
  assert.equal(archived.isActive, false);
  assert.deepEqual(archived.logo, withLogo.logo, "logo survives archiving");
  assert.ok(await imageStorage.read(keys[0]), "file retained");

  const reactivated = await brands.setBrandActive(
    brand.id,
    true,
    { version: archived.version },
    actorUserId
  );
  assert.equal(reactivated.isActive, true);
  assert.deepEqual(reactivated.logo, withLogo.logo, "logo comes back intact");
});

test("the public image route serves an active Brand and refuses an archived one", async () => {
  const brand = await createBrand("ZZ Logo Public");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "public", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });

  /* Both approved renditions decode as WebP and honour their dimension
     caps. Deliberately not asserting thumbnail < main by byte size: the
     source here is 300x120, under both ceilings, and `withoutEnlargement`
     means neither rendition is resized, so the two are byte-identical. That
     is correct behaviour for a logo smaller than the caps. */
  const main = await brandImages.readPublicImage(withLogo.logo.id, "main");
  assert.ok(Buffer.isBuffer(main) && main.byteLength > 0);
  const mainMeta = await sharp(main).metadata();
  assert.equal(mainMeta.format, "webp");
  assert.ok(Math.max(mainMeta.width, mainMeta.height) <= 1600);

  const thumbnail = await brandImages.readPublicImage(
    withLogo.logo.id,
    "thumbnail"
  );
  const thumbMeta = await sharp(thumbnail).metadata();
  assert.equal(thumbMeta.format, "webp");
  assert.ok(Math.max(thumbMeta.width, thumbMeta.height) <= 480);

  // Only the two approved rendition names.
  await assert.rejects(
    () => brandImages.readPublicImage(withLogo.logo.id, "original"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND"
  );
  // A malformed id is a 404, not a database error.
  await assert.rejects(
    () => brandImages.readPublicImage("../../etc/passwd", "main"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND" && error.status === 404
  );
  // An unreferenced but well-formed uuid is not exposed.
  await assert.rejects(
    () => brandImages.readPublicImage(randomUUID(), "main"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND"
  );

  await brands.setBrandActive(
    brand.id,
    false,
    { version: withLogo.version },
    actorUserId
  );
  await assert.rejects(
    () => brandImages.readPublicImage(withLogo.logo.id, "main"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND" && error.status === 404
  );
});

test("deleting a Brand detaches its logo and collects the files after commit", async () => {
  const brand = await createBrand("ZZ Logo Delete");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "doomed", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });
  const keys = await keysFor(withLogo.logo.id);

  // The RESTRICT foreign key would refuse this without the in-transaction
  // detach; that it succeeds is the assertion.
  await brands.deleteBrand(
    brand.id,
    { version: withLogo.version },
    actorUserId
  );

  const gone = await pool.query(
    "SELECT count(*)::int n FROM catalog_brands WHERE id=$1",
    [brand.id]
  );
  assert.equal(gone.rows[0].n, 0);
  const images = await pool.query("SELECT count(*)::int n FROM brand_images");
  assert.equal(images.rows[0].n, 0, "image row collected");
  await assert.rejects(() => imageStorage.read(keys[0]), "files deleted");
  assert.equal(await storedFileCount(), 0);
});

test("a refused Brand delete leaves the logo intact", async () => {
  const brand = await createBrand("ZZ Logo Delete Blocked");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "safe", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });
  const keys = await keysFor(withLogo.logo.id);

  // Stale version: the delete transaction rolls back after the detach.
  await assert.rejects(
    () => brands.deleteBrand(brand.id, { version: brand.version }, actorUserId),
    (error) => error.code === "BRAND_VERSION_CONFLICT"
  );

  const reread = (
    await brands.listBrands({ search: "ZZ Logo Delete Blocked" })
  )[0];
  assert.deepEqual(reread.logo, withLogo.logo, "logo still attached");
  assert.ok(await imageStorage.read(keys[0]), "file not destroyed");
});

test("one image cannot be shared by two Brands", async () => {
  const owner = await createBrand("ZZ Logo Owner");
  const thief = await createBrand("ZZ Logo Thief");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    owner.id,
    file,
    { altText: "mine", expectedVersion: String(owner.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });

  await assert.rejects(
    () =>
      pool.query("UPDATE catalog_brands SET logo_image_id=$1 WHERE id=$2", [
        withLogo.logo.id,
        thief.id,
      ]),
    (error) => error.code === "23505",
    "the partial unique index refuses a second owner"
  );
});

test("the multipart temp file is gone after processing", async () => {
  const brand = await createBrand("ZZ Logo Temp");
  const file = await spool(await opaqueLogo());
  await brandImages.replace(
    brand.id,
    file,
    { altText: "", expectedVersion: String(brand.version) },
    actorUserId
  );
  /* The service does not delete it -- the controller does, on both the
     success and the error path -- so this asserts the contract the
     controller relies on: the file is still readable here, and the
     controller's cleanup removes it. */
  const { removeBrandLogoUploadTemporaryFile } =
    await import("../utils/imageProcessing.js");
  await removeBrandLogoUploadTemporaryFile(file);
  await assert.rejects(() => fs.access(file.path));
});

test("processBrandLogo refuses a temp path it did not generate", async () => {
  const outside = path.join(os.tmpdir(), `not-a-brand-upload-${randomUUID()}`);
  await fs.writeFile(outside, await opaqueLogo());
  await assert.rejects(
    () => processBrandLogo(outside, { declaredMimeType: "image/png" }),
    (error) => error.code === "INVALID_BRAND_LOGO"
  );
  await fs.rm(outside, { force: true });
});

/* ---------------------------------------------------------------- controller
   The temporary multipart upload must never decide the request's outcome.

   The mutation is stubbed here rather than driven through the real service:
   what is under test is the controller's ordering, and a stub is the only way
   to hold "the mutation succeeded" and "the temp cleanup failed" true at the
   same time. Cleanup is made to fail deterministically by handing the
   controller a temp path whose basename does not match the generated
   brand-upload pattern, which is exactly what the real helper refuses. */

const UNCLEANABLE = {
  path: "/tmp/not-a-generated-brand-upload",
  mimetype: "image/png",
};

function controllerHarness({ replace }) {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(" "));

  const controller = createCatalogBrandController({
    service: {},
    brandImageService: { replace },
  });
  const request = {
    params: { id: "brand-1" },
    body: { altText: "", expectedVersion: "1" },
    file: UNCLEANABLE,
    adminUser: { id: "actor-1" },
  };
  const sent = {};
  const response = {
    status(code) {
      sent.status = code;
      return this;
    },
    json(payload) {
      sent.body = payload;
      return this;
    },
  };
  const nexted = [];
  return {
    controller,
    request,
    response,
    next: (error) => nexted.push(error),
    sent,
    nexted,
    logged,
    restore: () => {
      console.error = original;
    },
  };
}

test("a temp-upload cleanup failure cannot turn a committed logo mutation into a 500", async () => {
  let replaceCalled = 0;
  const h = controllerHarness({
    replace: async () => {
      replaceCalled += 1;
      return {
        id: "brand-1",
        name: "Committed",
        version: 2,
        logo: { id: "img-1", altText: "" },
      };
    },
  });
  try {
    await h.controller.uploadLogo(h.request, h.response, h.next);
  } finally {
    h.restore();
  }

  assert.equal(replaceCalled, 1, "the mutation ran");
  assert.equal(h.nexted.length, 0, "no error was forwarded to the handler");
  assert.equal(h.sent.status, 201, "the success response stands");
  assert.equal(h.sent.body.brand.version, 2);
  assert.equal(h.sent.body.brand.logo.id, "img-1");

  // Cleanup was attempted, and its failure was logged rather than returned.
  assert.equal(h.logged.length, 1, "cleanup failure logged exactly once");
  assert.equal(h.logged[0], "Brand logo temporary upload cleanup failed");
  assert.ok(!h.logged[0].includes(UNCLEANABLE.path), "no temp path in the log");
});

test("a temp-upload cleanup failure never masks the original mutation error", async () => {
  const mutationError = Object.assign(
    new Error("This brand changed after it was loaded"),
    {
      name: "AppError",
      status: 409,
      code: "BRAND_VERSION_CONFLICT",
      expose: true,
    }
  );
  const h = controllerHarness({
    replace: async () => {
      throw mutationError;
    },
  });
  try {
    await h.controller.uploadLogo(h.request, h.response, h.next);
  } finally {
    h.restore();
  }

  assert.equal(h.nexted.length, 1, "one error forwarded");
  assert.equal(h.nexted[0], mutationError, "it is the mutation's own error");
  assert.equal(h.nexted[0].code, "BRAND_VERSION_CONFLICT");
  assert.notEqual(h.nexted[0].code, "BRAND_LOGO_TEMP_CLEANUP_FAILED");
  assert.equal(h.sent.status, undefined, "no response was sent");

  // Cleanup was still attempted on the error path, and still only logged.
  assert.equal(h.logged.length, 1);
  assert.equal(h.logged[0], "Brand logo temporary upload cleanup failed");
});

test("a successful cleanup logs nothing on either path", async () => {
  // A real, correctly named temp file: cleanup succeeds and stays silent.
  const good = await spool(await opaqueLogo());
  const ok = controllerHarness({
    replace: async () => ({
      id: "brand-1",
      name: "Quiet",
      version: 2,
      logo: null,
    }),
  });
  ok.request.file = good;
  try {
    await ok.controller.uploadLogo(ok.request, ok.response, ok.next);
  } finally {
    ok.restore();
  }
  assert.equal(ok.sent.status, 201);
  assert.deepEqual(ok.logged, [], "no log on a clean success");
  await assert.rejects(
    () => fs.access(good.path),
    "temp file actually removed"
  );

  const alsoGood = await spool(await opaqueLogo());
  const failed = controllerHarness({
    replace: async () => {
      throw new Error("nope");
    },
  });
  failed.request.file = alsoGood;
  try {
    await failed.controller.uploadLogo(
      failed.request,
      failed.response,
      failed.next
    );
  } finally {
    failed.restore();
  }
  assert.equal(failed.nexted.length, 1);
  assert.deepEqual(failed.logged, [], "no log on a clean failure");
  await assert.rejects(
    () => fs.access(alsoGood.path),
    "temp file removed on the error path too"
  );
});

/* -------------------------------------------------------------- read scopes
   The public route stays active-only; the admin route does not. Both refuse
   an image no Brand references. */

test("the admin route serves an archived Brand's logo that the public route refuses", async () => {
  const brand = await createBrand("ZZ Logo Archived Read");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "kept", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });

  // Active: both routes serve it.
  assert.ok(
    (await brandImages.readPublicImage(withLogo.logo.id, "main")).byteLength > 0
  );
  assert.ok(
    (await brandImages.readAdminImage(withLogo.logo.id, "main")).byteLength > 0
  );

  await brands.setBrandActive(
    brand.id,
    false,
    { version: withLogo.version },
    actorUserId
  );

  // Archived: the public route hides it, the admin route still serves it --
  // the file was retained, and an admin editing the brand must still see it.
  await assert.rejects(
    () => brandImages.readPublicImage(withLogo.logo.id, "main"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND" && error.status === 404
  );
  const adminBytes = await brandImages.readAdminImage(withLogo.logo.id, "main");
  assert.ok(Buffer.isBuffer(adminBytes) && adminBytes.byteLength > 0);
  assert.equal((await sharp(adminBytes).metadata()).format, "webp");

  // Reactivating restores public availability with no further action.
  const archived = (
    await brands.listBrands({ search: "ZZ Logo Archived Read" })
  )[0];
  await brands.setBrandActive(
    brand.id,
    true,
    { version: archived.version },
    actorUserId
  );
  assert.ok(
    (await brandImages.readPublicImage(withLogo.logo.id, "main")).byteLength > 0
  );
});

test("the admin route refuses an unreferenced image and a malformed request", async () => {
  // A well-formed uuid that no Brand points at: an orphan is never readable,
  // which is what stops a guessed id enumerating storage.
  await assert.rejects(
    () => brandImages.readAdminImage(randomUUID(), "main"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND" && error.status === 404
  );
  // Only the two approved renditions.
  const brand = await createBrand("ZZ Logo Admin Guards");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    brand.id,
    file,
    { altText: "", expectedVersion: String(brand.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });
  await assert.rejects(
    () => brandImages.readAdminImage(withLogo.logo.id, "original"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND"
  );
  // A path segment that is not a uuid is a 404, not a database error.
  await assert.rejects(
    () => brandImages.readAdminImage("../../etc/passwd", "main"),
    (error) => error.code === "BRAND_LOGO_NOT_FOUND" && error.status === 404
  );
});

/* ---------------------------------------------------------- storefront read
   Gate 4: the storefront's brand projection reuses the exact join/columns
   the admin Brand response is built from (BRAND_LOGO_JOIN /
   BRAND_LOGO_COLUMNS in catalogBrandProjection.js), so this exercises that
   fragment directly against the real schema rather than standing up the
   full landing payload (which additionally requires an eligible product,
   a category and store_details -- unrelated plumbing this Gate does not
   touch). storefrontService.js's own mapping from these columns to
   { name, slug, logo } is plain JS with no query of its own, so covering
   the SQL fragment here is what actually needs a database. */

test("the storefront brand projection exposes only id and alt text, never a storage key", async () => {
  const { BRAND_LOGO_COLUMNS, BRAND_LOGO_JOIN } =
    await import("../services/catalogBrandProjection.js");
  const uploaded = await createBrand("ZZ Logo Storefront Upload");
  const file = await spool(await opaqueLogo());
  const withLogo = await brandImages.replace(
    uploaded.id,
    file,
    { altText: "Upload Co", expectedVersion: String(uploaded.version) },
    actorUserId
  );
  await fs.rm(file.path, { force: true });
  const bare = await createBrand("ZZ Logo Storefront Bare");

  const result = await pool.query(
    `SELECT brand.id,brand.name,brand.is_active,${BRAND_LOGO_COLUMNS}
     FROM catalog_brands brand
     ${BRAND_LOGO_JOIN}
     WHERE brand.id=ANY($1::uuid[])
     ORDER BY brand.name`,
    [[uploaded.id, bare.id]]
  );

  const rows = Object.fromEntries(result.rows.map((row) => [row.name, row]));
  assert.equal(rows["ZZ Logo Storefront Upload"].logo_id, withLogo.logo.id);
  assert.equal(rows["ZZ Logo Storefront Upload"].logo_alt_text, "Upload Co");
  assert.equal(rows["ZZ Logo Storefront Bare"].logo_id, null);

  const serialized = JSON.stringify(result.rows);
  assert.ok(!serialized.includes("main.webp"), "no storage key");
  assert.ok(!serialized.includes(storageRoot), "no filesystem path");

  // Archiving flips is_active but leaves the joined logo columns intact --
  // storefrontService.js is what excludes the brand from the landing
  // payload, by never including an inactive brand in its own WHERE clause.
  const archived = await brands.setBrandActive(
    uploaded.id,
    false,
    { version: withLogo.version },
    actorUserId
  );
  const afterArchive = await pool.query(
    `SELECT brand.is_active,${BRAND_LOGO_COLUMNS}
     FROM catalog_brands brand
     ${BRAND_LOGO_JOIN}
     WHERE brand.id=$1`,
    [uploaded.id]
  );
  assert.equal(afterArchive.rows[0].is_active, false);
  assert.equal(afterArchive.rows[0].logo_id, withLogo.logo.id);
  assert.equal(archived.isActive, false);
});
