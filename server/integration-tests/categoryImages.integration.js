import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { after, before, beforeEach } from "node:test";
import { config as loadEnvironment } from "dotenv";
import express from "express";
import pg from "pg";
import { runner } from "node-pg-migrate";
import sharp from "sharp";
import { categoryImageUpload } from "../middleware/categoryImageUpload.js";
import { errorHandler } from "../middleware/errorHandler.js";
import { createCsrfProtection } from "../middleware/csrfProtection.js";
import { createRequireTrustedOrigin } from "../middleware/requireTrustedOrigin.js";
import { createCategoryImageService } from "../services/categoryImageService.js";
import { createCategoryImageCleanupService } from "../services/categoryImageCleanupService.js";
import { createCatalogCategoryService } from "../services/catalogCategoryService.js";
import { createLocalImageStorageAdapter } from "../services/localImageStorageAdapter.js";
import { processCategoryImage } from "../utils/imageProcessing.js";
import { publicCategoryViews } from "../utils/storefrontProjections.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
const REQUIRED_ROLE = "cosmic_beauty_app";
if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE
)
  throw new Error("Disposable category-image database safety identity is invalid");

const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const migrationsDirectory = fileURLToPath(new URL("../db/migrations", import.meta.url));
const pool = new pg.Pool(databaseUrl);
const actorUserId = "00000000-0000-4000-8000-000000000c26";
let storageRoot;
let storage;
let images;
let categories;

async function migrate() {
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction: "up",
    checkOrder: true,
    verbose: false,
  });
}

async function png(width = 240, height = 160) {
  return sharp({
    create: { width, height, channels: 3, background: "#cc6699" },
  }).png().toBuffer();
}

async function spool(contents, mimetype = "image/png") {
  const filePath = path.join(os.tmpdir(), `cosmic-category-image-${randomUUID()}.upload`);
  await fs.writeFile(filePath, contents);
  return { path: filePath, mimetype };
}

async function createCategory(name, parentId = null) {
  return categories.createCategory({ name, parentId, displayOrder: 0 }, actorUserId);
}

before(async () => {
  const identity = await pool.query("SELECT current_database() database_name,current_user role_name");
  assert.equal(identity.rows[0].database_name, REQUIRED_DATABASE);
  assert.equal(identity.rows[0].role_name, REQUIRED_ROLE);
  await migrate();
  const migration = await pool.query(
    "SELECT name FROM pgmigrations WHERE name LIKE $1",
    ["026_category_images%"]
  );
  assert.equal(migration.rowCount, 1);
  await pool.query(
    `INSERT INTO admin_users(id,name,username,email,password_hash,password_set_at,role)
     VALUES($1,'Category Image Tester','zz_category_image_tester','zz_category_image@test.local','x',now(),'admin')
     ON CONFLICT(id) DO NOTHING`,
    [actorUserId]
  );
  storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cb-category-images-"));
  storage = createLocalImageStorageAdapter({ rootDirectory: storageRoot });
  await storage.initialize();
  images = createCategoryImageService({ pool, imageStorage: storage });
  categories = createCatalogCategoryService({ pool, categoryImages: images });
});

beforeEach(async () => {
  await pool.query("UPDATE catalog_categories SET parent_id=NULL,image_id=NULL WHERE name LIKE 'ZZ Category Image%'");
  await pool.query("DELETE FROM catalog_categories WHERE name LIKE 'ZZ Category Image%'");
  await pool.query("DELETE FROM category_images");
  await pool.query("DELETE FROM category_image_cleanup_queue");
  for (const entry of await fs.readdir(storageRoot).catch(() => []))
    await fs.rm(path.join(storageRoot, entry), { recursive: true, force: true });
});

after(async () => {
  await pool.query("UPDATE catalog_categories SET parent_id=NULL,image_id=NULL WHERE name LIKE 'ZZ Category Image%'");
  await pool.query("DELETE FROM catalog_categories WHERE name LIKE 'ZZ Category Image%'");
  await pool.query("DELETE FROM category_images");
  await pool.query("DELETE FROM category_image_cleanup_queue");
  await pool.end();
  await fs.rm(storageRoot, { recursive: true, force: true });
});

test("upload stores bounded WebP renditions and returns only public metadata", async () => {
  const category = await createCategory("ZZ Category Image Upload");
  const file = await spool(await png());
  const updated = await images.replace(category.id, file, { expectedVersion: String(category.version) }, actorUserId);
  await fs.rm(file.path, { force: true });
  assert.equal(updated.version, category.version + 1);
  assert.deepEqual(updated.image, { id: updated.image.id });
  assert.equal(JSON.stringify(updated).includes("storage"), false);
  const row = await pool.query("SELECT * FROM category_images WHERE id=$1", [updated.image.id]);
  assert.equal(row.rows[0].media_type, "image/webp");
  assert.ok(row.rows[0].main_width <= 1600 && row.rows[0].thumbnail_width <= 480);
  assert.equal((await sharp(await images.readAdminImage(updated.image.id, "main")).metadata()).format, "webp");
});

test("replace and remove bump versions, reject stale versions, and clean obsolete files", async () => {
  const category = await createCategory("ZZ Category Image Replace");
  const first = await spool(await png());
  const uploaded = await images.replace(category.id, first, { expectedVersion: String(category.version) }, actorUserId);
  await fs.rm(first.path, { force: true });
  const second = await spool(await png(320, 200));
  await assert.rejects(
    images.replace(category.id, second, { expectedVersion: String(category.version) }, actorUserId),
    (error) => error.code === "CATEGORY_VERSION_CONFLICT"
  );
  const replacement = await spool(await png(320, 200));
  const replaced = await images.replace(category.id, replacement, { expectedVersion: String(uploaded.version) }, actorUserId);
  await fs.rm(replacement.path, { force: true });
  await assert.rejects(() => images.readAdminImage(uploaded.image.id, "main"));
  await assert.rejects(
    images.remove(category.id, uploaded.version, actorUserId),
    (error) => error.code === "CATEGORY_VERSION_CONFLICT"
  );
  const removed = await images.remove(category.id, replaced.version, actorUserId);
  assert.equal(removed.image, null);
  assert.equal(removed.version, replaced.version + 1);
  assert.equal((await pool.query("SELECT count(*)::int n FROM category_images")).rows[0].n, 0);
});

test("public reads require an active owning category and archive/reactivate retain the image", async () => {
  const category = await createCategory("ZZ Category Image Lifecycle");
  const file = await spool(await png());
  const uploaded = await images.replace(category.id, file, { expectedVersion: String(category.version) }, actorUserId);
  await fs.rm(file.path, { force: true });
  assert.ok((await images.readPublicImage(uploaded.image.id, "main")).byteLength);
  const archived = await categories.setCategoryActive(category.id, false, { version: uploaded.version }, actorUserId);
  await assert.rejects(
    () => images.readPublicImage(uploaded.image.id, "main"),
    (error) => error.code === "CATEGORY_IMAGE_NOT_FOUND" && error.status === 404
  );
  assert.ok((await images.readAdminImage(uploaded.image.id, "main")).byteLength);
  const active = await categories.setCategoryActive(category.id, true, { version: archived.version }, actorUserId);
  assert.equal(active.image.id, uploaded.image.id);
  assert.ok((await images.readPublicImage(uploaded.image.id, "main")).byteLength);
  await assert.rejects(() => images.readPublicImage(randomUUID(), "main"));
});

test("parent and nested categories retain independent images", async () => {
  const parent = await createCategory("ZZ Category Image Parent");
  const child = await createCategory("ZZ Category Image Child", parent.id);
  const parentFile = await spool(await png(200, 120));
  const childFile = await spool(await png(120, 200));
  const parentWithImage = await images.replace(parent.id, parentFile, { expectedVersion: String(parent.version) }, actorUserId);
  const childWithImage = await images.replace(child.id, childFile, { expectedVersion: String(child.version) }, actorUserId);
  await fs.rm(parentFile.path, { force: true });
  await fs.rm(childFile.path, { force: true });
  assert.notEqual(parentWithImage.image.id, childWithImage.image.id);
  const listed = await categories.listCategories();
  assert.equal(listed.find((item) => item.id === parent.id).image.id, parentWithImage.image.id);
  assert.equal(listed.find((item) => item.id === child.id).image.id, childWithImage.image.id);
});

test("a replacement storage failure preserves the old category image", async () => {
  const category = await createCategory("ZZ Category Image Failure");
  const first = await spool(await png());
  const uploaded = await images.replace(category.id, first, { expectedVersion: String(category.version) }, actorUserId);
  await fs.rm(first.path, { force: true });
  let puts = 0;
  const failingStorage = {
    ...storage,
    put: async (key, body) => {
      puts += 1;
      if (puts === 2) throw new Error("simulated storage failure");
      return storage.put(key, body);
    },
  };
  const failingImages = createCategoryImageService({ pool, imageStorage: failingStorage });
  const replacement = await spool(await png(300, 180));
  await assert.rejects(
    failingImages.replace(category.id, replacement, { expectedVersion: String(uploaded.version) }, actorUserId)
  );
  await fs.rm(replacement.path, { force: true });
  const current = (await categories.listCategories()).find((item) => item.id === category.id);
  assert.equal(current.image.id, uploaded.image.id);
  assert.ok((await images.readPublicImage(uploaded.image.id, "main")).byteLength);
});

test("failed immediate cleanup remains durable and the cleanup worker retries it", async () => {
  const category = await createCategory("ZZ Category Image Cleanup");
  const file = await spool(await png());
  const uploaded = await images.replace(category.id, file, { expectedVersion: String(category.version) }, actorUserId);
  await fs.rm(file.path, { force: true });
  let failDeletes = true;
  const retryStorage = {
    ...storage,
    delete: (key) => failDeletes ? Promise.reject(new Error("busy")) : storage.delete(key),
  };
  const retryImages = createCategoryImageService({ pool, imageStorage: retryStorage });
  await retryImages.remove(category.id, uploaded.version, actorUserId);
  assert.equal((await pool.query("SELECT count(*)::int n FROM category_image_cleanup_queue")).rows[0].n, 2);
  await pool.query("UPDATE category_image_cleanup_queue SET next_attempt_at=now()");
  failDeletes = false;
  const cleanup = createCategoryImageCleanupService({ pool, imageStorage: retryStorage });
  assert.equal((await cleanup.runBatch()).deletedKeys, 2);
});

test("permanent category deletion detaches the image and queues failed cleanup", async () => {
  const retryStorage = { ...storage, delete: async () => { throw new Error("busy"); } };
  const retryImages = createCategoryImageService({ pool, imageStorage: retryStorage });
  const deletingCategories = createCatalogCategoryService({ pool, categoryImages: retryImages });
  const category = await deletingCategories.createCategory({ name: "ZZ Category Image Delete", parentId: null, displayOrder: 0 }, actorUserId);
  const file = await spool(await png());
  const uploaded = await retryImages.replace(category.id, file, { expectedVersion: String(category.version) }, actorUserId);
  await fs.rm(file.path, { force: true });
  const archived = await deletingCategories.setCategoryActive(category.id, false, { version: uploaded.version }, actorUserId);
  await deletingCategories.deleteCategory(category.id, { version: archived.version }, actorUserId);
  assert.equal((await pool.query("SELECT count(*)::int n FROM category_images")).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int n FROM category_image_cleanup_queue")).rows[0].n, 2);
});

test("processing rejects MIME mismatch, corrupt data, unsupported data, and pixel bombs", async () => {
  const valid = await spool(await png());
  await assert.rejects(
    processCategoryImage(valid.path, { declaredMimeType: "image/jpeg" }),
    (error) => error.code === "CATEGORY_IMAGE_TYPE_MISMATCH"
  );
  await fs.rm(valid.path, { force: true });
  for (const contents of [Buffer.from("not an image"), Buffer.from("GIF89a")]) {
    const file = await spool(contents);
    await assert.rejects(processCategoryImage(file.path, { declaredMimeType: "image/png" }));
    await fs.rm(file.path, { force: true });
  }
  const bomb = await spool(await png(7000, 6000));
  await assert.rejects(processCategoryImage(bomb.path, { declaredMimeType: "image/png" }));
  await fs.rm(bomb.path, { force: true });
});

async function withUploadServer(run) {
  const app = express();
  const trusted = createRequireTrustedOrigin("http://client.test");
  const csrf = createCsrfProtection({ authService: { verifyCsrf: async (_id, token) => token === "valid" } });
  app.post(
    "/upload",
    (request, response, next) => {
      const role = request.get("X-Test-Role");
      if (!role) return response.status(401).end();
      if (!["admin", "staff"].includes(role)) return response.status(403).end();
      request.adminUser = { role };
      request.adminSession = { sessionId: "test" };
      next();
    },
    trusted,
    csrf,
    categoryImageUpload,
    (_request, response) => response.status(201).end()
  );
  app.use(errorHandler);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}/upload`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("upload middleware enforces authentication, roles, origin, CSRF, size, and field shape", async () => {
  await withUploadServer(async (url) => {
    const makeBody = async (extra = null, contents = null) => {
      const body = new FormData();
      body.append("image", new Blob([contents ?? (await png())], { type: "image/png" }), "client-name.png");
      body.append("expectedVersion", "1");
      if (extra) body.append(extra, "unexpected");
      return body;
    };
    assert.equal((await fetch(url, { method: "POST", body: await makeBody() })).status, 401);
    assert.equal((await fetch(url, { method: "POST", headers: { "X-Test-Role": "viewer" }, body: await makeBody() })).status, 403);
    assert.equal((await fetch(url, { method: "POST", headers: { "X-Test-Role": "staff", Origin: "http://evil.test", "X-CSRF-Token": "valid" }, body: await makeBody() })).status, 403);
    assert.equal((await fetch(url, { method: "POST", headers: { "X-Test-Role": "staff", Origin: "http://client.test", "X-CSRF-Token": "bad" }, body: await makeBody() })).status, 403);
    for (const role of ["staff", "admin"])
      assert.equal((await fetch(url, { method: "POST", headers: { "X-Test-Role": role, Origin: "http://client.test", "X-CSRF-Token": "valid" }, body: await makeBody() })).status, 201);
    assert.equal((await fetch(url, { method: "POST", headers: { "X-Test-Role": "admin", Origin: "http://client.test", "X-CSRF-Token": "valid" }, body: await makeBody("extra") })).status, 422);
    assert.equal((await fetch(url, { method: "POST", headers: { "X-Test-Role": "admin", Origin: "http://client.test", "X-CSRF-Token": "valid" }, body: await makeBody(null, Buffer.alloc(3 * 1024 * 1024 + 2)) })).status, 413);
  });
});

test("storefront category projection carries only the category-owned image", () => {
  const imageId = randomUUID();
  const [view] = publicCategoryViews([{ id: randomUUID(), name: "Makeup", parent_id: null, display_order: 0, image_id: imageId }]);
  assert.deepEqual(view.image, { id: imageId });
  assert.equal(Object.hasOwn(view, "representativeImage"), false);
  const [empty] = publicCategoryViews([{ id: randomUUID(), name: "Hair", parent_id: null, display_order: 1, image_id: null }]);
  assert.equal(empty.image, null);
});
