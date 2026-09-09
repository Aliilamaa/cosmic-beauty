import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import sharp from "sharp";
import {
  normalizeProductImageUploadError,
  productImageUpload,
} from "../middleware/productImageUpload.js";
import { createCatalogImageCleanupService } from "../services/catalogImageCleanupService.js";
import { createCatalogImageService } from "../services/catalogImageService.js";
import { createLocalImageStorageAdapter } from "../services/localImageStorageAdapter.js";
import {
  processProductImage,
  IMAGE_LIMITS,
  removeImageUploadTemporaryFile,
} from "../utils/imageProcessing.js";
test("image processing enforces required dimensions and byte limits", async () => {
  const input = await sharp({
    create: {
      width: 2200,
      height: 1800,
      channels: 4,
      background: { r: 96, g: 28, b: 110, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  const output = await processProductImage(input);
  assert.ok(output.main.width <= 1600 && output.main.height <= 1600);
  assert.ok(output.main.byteSize <= IMAGE_LIMITS.mainBytes);
  assert.ok(output.thumbnail.width <= 480 && output.thumbnail.height <= 480);
  assert.ok(output.thumbnail.byteSize <= IMAGE_LIMITS.thumbnailBytes);
});
test("JPEG, PNG, and WebP decoded inputs produce independently valid WebP renditions", async () => {
  for (const format of ["jpeg", "png", "webp"]) {
    const pipeline = sharp({
      create: {
        width: 32,
        height: 18,
        channels: 3,
        background: { r: 42, g: 84, b: 126 },
      },
    });
    const input = await pipeline[format]().toBuffer(),
      output = await processProductImage(input, {
        declaredMimeType: `image/${format}`,
      });
    for (const rendition of [output.main, output.thumbnail]) {
      const metadata = await sharp(rendition.buffer).metadata();
      assert.equal(metadata.format, "webp");
      assert.equal(metadata.width, 32);
      assert.equal(metadata.height, 18);
      assert.equal(metadata.orientation, undefined);
      assert.equal(metadata.exif, undefined);
      assert.equal(metadata.icc, undefined);
    }
  }
});
test("invalid images are controlled validation failures", async () => {
  await assert.rejects(
    processProductImage(Buffer.from("not an image")),
    /valid JPEG, PNG, or WebP/
  );
});
test("incoming image byte and type limits fail with controlled errors", async () => {
  await assert.rejects(processProductImage(Buffer.alloc(0)), (error) => {
    assert.equal(error.status, 422);
    assert.equal(error.code, "PRODUCT_IMAGE_UPLOAD_LIMIT");
    return true;
  });
  await assert.rejects(
    processProductImage(Buffer.alloc(IMAGE_LIMITS.incomingBytes + 1)),
    (error) => {
      assert.equal(error.status, 422);
      assert.equal(error.code, "PRODUCT_IMAGE_UPLOAD_LIMIT");
      return true;
    }
  );

  const unsupportedSvg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>'
  );
  await assert.rejects(processProductImage(unsupportedSvg), (error) => {
    assert.equal(error.status, 422);
    assert.equal(error.code, "INVALID_PRODUCT_IMAGE");
    return true;
  });

  const unsupportedGif = await sharp({
    create: {
      width: 20,
      height: 20,
      channels: 3,
      background: { r: 1, g: 2, b: 3 },
    },
  })
    .gif()
    .toBuffer();
  await assert.rejects(processProductImage(unsupportedGif), (error) => {
    assert.equal(error.status, 422);
    assert.equal(error.code, "INVALID_PRODUCT_IMAGE");
    return true;
  });
});
test("declared MIME type must match decoded image content", async () => {
  const jpeg = await sharp({
    create: {
      width: 20,
      height: 20,
      channels: 3,
      background: { r: 20, g: 30, b: 40 },
    },
  })
    .jpeg()
    .toBuffer();
  await assert.rejects(
    processProductImage(jpeg, { declaredMimeType: "image/png" }),
    (error) => {
      assert.equal(error.status, 422);
      assert.equal(error.code, "PRODUCT_IMAGE_TYPE_MISMATCH");
      return true;
    }
  );
});
test("processing auto-orients images and strips uploaded metadata", async () => {
  const input = await sharp({
    create: {
      width: 40,
      height: 20,
      channels: 3,
      background: { r: 10, g: 20, b: 30 },
    },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const output = await processProductImage(input, {
    declaredMimeType: "image/jpeg",
  });
  for (const [name, rendition, maximumDimension, maximumBytes] of [
    ["main", output.main, IMAGE_LIMITS.mainDimension, IMAGE_LIMITS.mainBytes],
    [
      "thumbnail",
      output.thumbnail,
      IMAGE_LIMITS.thumbnailDimension,
      IMAGE_LIMITS.thumbnailBytes,
    ],
  ]) {
    const metadata = await sharp(rendition.buffer).metadata();
    assert.equal(metadata.format, "webp", `${name} must be WebP`);
    assert.equal(rendition.width, 20, `${name} width must be auto-oriented`);
    assert.equal(rendition.height, 40, `${name} height must be auto-oriented`);
    assert.ok(rendition.width <= maximumDimension);
    assert.ok(rendition.height <= maximumDimension);
    assert.ok(rendition.byteSize <= maximumBytes);
    assert.equal(metadata.orientation, undefined);
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.icc, undefined);
  }
});
test("images over the decoded-pixel limit fail with a controlled error", async () => {
  const input = await sharp({
    create: {
      width: 6500,
      height: 6200,
      channels: 3,
      background: { r: 1, g: 2, b: 3 },
    },
  })
    .jpeg()
    .toBuffer();
  assert.ok(input.byteLength < IMAGE_LIMITS.incomingBytes);
  await assert.rejects(
    processProductImage(input, { declaredMimeType: "image/jpeg" }),
    (error) => {
      assert.equal(error.status, 422);
      assert.equal(error.code, "INVALID_PRODUCT_IMAGE");
      return true;
    }
  );
});
test("high-entropy outputs remain within mandatory byte limits", async () => {
  const width = 800,
    height = 800;
  const input = await sharp(randomBytes(width * height * 3), {
    raw: { width, height, channels: 3 },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
  assert.ok(input.byteLength <= IMAGE_LIMITS.incomingBytes);

  const output = await processProductImage(input);
  assert.ok(output.main.byteSize <= IMAGE_LIMITS.mainBytes);
  assert.ok(output.thumbnail.byteSize <= IMAGE_LIMITS.thumbnailBytes);
  assert.equal(output.main.buffer.byteLength, output.main.byteSize);
  assert.equal(output.thumbnail.buffer.byteLength, output.thumbnail.byteSize);
});
test("local storage accepts only opaque catalog keys and deletes idempotently", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cosmic-images-"));
  try {
    const storage = createLocalImageStorageAdapter({
      rootDirectory: directory,
    });
    await storage.initialize();
    const key = "00000000-0000-4000-8000-000000000001/main.webp";
    await storage.put(key, Buffer.from("image"));
    assert.equal(await storage.exists(key), true);
    assert.deepEqual(await storage.read(key), Buffer.from("image"));
    await storage.delete(key);
    await storage.delete(key);
    assert.equal(await storage.exists(key), false);
    await assert.rejects(
      storage.put("../secret", Buffer.from("x")),
      /Invalid image storage key/
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("failed atomic storage replacement preserves the final file and removes partials", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cosmic-images-"));
  try {
    const storage = createLocalImageStorageAdapter({
      rootDirectory: directory,
    });
    await storage.initialize();
    const imageId = "00000000-0000-4000-8000-000000000002",
      key = `${imageId}/main.webp`;
    await storage.put(key, Buffer.from("original"));

    await assert.rejects(storage.put(key, Buffer.from("replacement")), {
      code: "IMAGE_STORAGE_PUT_FAILED",
      message: "Catalog image storage operation failed",
    });

    assert.deepEqual(await storage.read(key), Buffer.from("original"));
    assert.deepEqual(await readdir(path.join(directory, imageId)), [
      "main.webp",
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a failed first local write leaves no final image or partial file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cosmic-images-"));
  try {
    const storage = createLocalImageStorageAdapter({
        rootDirectory: directory,
      }),
      imageId = "00000000-0000-4000-8000-000000000003",
      imageDirectory = path.join(directory, imageId),
      finalPath = path.join(imageDirectory, "main.webp");
    await storage.initialize();
    await writeFile(imageDirectory, Buffer.from("directory blocker"));
    await assert.rejects(
      storage.put(`${imageId}/main.webp`, Buffer.from("x")),
      {
        code: "IMAGE_STORAGE_PUT_FAILED",
      }
    );
    assert.deepEqual(await readdir(directory), [imageId]);
    await assert.rejects(access(finalPath), (error) => {
      assert.ok(["ENOENT", "ENOTDIR"].includes(error.code));
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("local storage failures do not expose the configured absolute path", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cosmic-images-")),
    blockedRoot = path.join(directory, "not-a-directory");
  try {
    await writeFile(blockedRoot, Buffer.from("blocker"));
    const storage = createLocalImageStorageAdapter({
      rootDirectory: blockedRoot,
    });
    await assert.rejects(storage.initialize(), (error) => {
      assert.equal(error.code, "IMAGE_STORAGE_INITIALIZE_FAILED");
      assert.equal(error.message.includes(blockedRoot), false);
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Multer stores one bounded upload on the OS temporary disk", async () => {
  const app = express();
  let uploadedFile;
  app.post("/", productImageUpload, async (request, response, next) => {
    try {
      uploadedFile = request.file;
      assert.equal(uploadedFile.buffer, undefined);
      assert.equal(path.dirname(uploadedFile.path), path.resolve(os.tmpdir()));
      assert.match(
        path.basename(uploadedFile.path),
        /^cosmic-product-image-[0-9a-f-]{36}\.upload$/i
      );
      await removeImageUploadTemporaryFile(uploadedFile);
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  });
  app.use((error, _request, response, _next) =>
    response.status(error.status || 500).json({
      status: "error",
      message: error.message,
      code: error.code,
    })
  );
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address(),
      form = new FormData();
    form.append("image", new Blob([Buffer.from("small")]), "sample.jpg");
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      body: form,
    });
    assert.equal(response.status, 204);
    await assert.rejects(access(uploadedFile.path), { code: "ENOENT" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await removeImageUploadTemporaryFile(uploadedFile).catch(() => {});
  }
});

test("the temporary source is removed after successful processing", async () => {
  const webp = await sharp({
      create: {
        width: 48,
        height: 32,
        channels: 3,
        background: { r: 5, g: 10, b: 15 },
      },
    })
      .webp()
      .toBuffer(),
    input = Buffer.concat([
      webp,
      Buffer.alloc(IMAGE_LIMITS.incomingBytes - webp.byteLength),
    ]),
    file = {
      path: path.join(
        os.tmpdir(),
        "cosmic-product-image-00000000-0000-4000-8000-000000000096.upload"
      ),
    };
  await writeFile(file.path, input);
  const output = await processProductImage(file.path, {
    declaredMimeType: "image/webp",
  });
  assert.equal((await sharp(output.main.buffer).metadata()).format, "webp");
  await removeImageUploadTemporaryFile(file);
  await assert.rejects(access(file.path), { code: "ENOENT" });
});

test("temporary cleanup retries only bounded transient filesystem failures", async () => {
  const file = {
    path: path.join(
      os.tmpdir(),
      "cosmic-product-image-00000000-0000-4000-8000-000000000101.upload"
    ),
  };
  for (const code of ["EBUSY", "EPERM", "EACCES"]) {
    let attempts = 0;
    const delays = [];
    await removeImageUploadTemporaryFile(file, {
      remove: async () => {
        attempts += 1;
        if (attempts < 3) throw Object.assign(new Error("transient"), { code });
      },
      pause: async (milliseconds) => delays.push(milliseconds),
    });
    assert.equal(attempts, 3);
    assert.deepEqual(delays, [25, 25]);
  }
});

test("temporary cleanup treats an already absent file as complete", async () => {
  let attempts = 0;
  await removeImageUploadTemporaryFile(
    {
      path: path.join(
        os.tmpdir(),
        "cosmic-product-image-00000000-0000-4000-8000-000000000102.upload"
      ),
    },
    {
      remove: async () => {
        attempts += 1;
        throw Object.assign(new Error("absent"), { code: "ENOENT" });
      },
      pause: async () => assert.fail("ENOENT must not retry"),
    }
  );
  assert.equal(attempts, 1);
});

test("temporary cleanup rejects unsafe paths before attempting deletion", async () => {
  let attempts = 0;
  await assert.rejects(
    removeImageUploadTemporaryFile(
      { path: path.join(os.tmpdir(), "unapproved-image-name.upload") },
      {
        remove: async () => {
          attempts += 1;
        },
      }
    ),
    (error) => {
      assert.equal(error.status, 500);
      assert.equal(error.code, "PRODUCT_IMAGE_TEMP_CLEANUP_FAILED");
      return true;
    }
  );
  assert.equal(attempts, 0);
});

test("terminal cleanup failures retain a private cause and expose only a generic response", async () => {
  const internalPath = path.join(
      os.tmpdir(),
      "cosmic-product-image-00000000-0000-4000-8000-000000000103.upload"
    ),
    file = { path: internalPath };
  for (const [code, expectedAttempts] of [
    ["EBUSY", 3],
    ["EIO", 1],
  ]) {
    let attempts = 0;
    let failure;
    try {
      await removeImageUploadTemporaryFile(file, {
        remove: async () => {
          attempts += 1;
          throw Object.assign(
            new Error(`internal ${code} at ${internalPath}`),
            {
              code,
            }
          );
        },
        pause: async () => {},
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure);
    assert.equal(attempts, expectedAttempts);
    assert.equal(failure.status, 500);
    assert.equal(failure.code, "PRODUCT_IMAGE_TEMP_CLEANUP_FAILED");
    assert.equal(failure.cause.code, code);
    assert.equal(
      Object.getOwnPropertyDescriptor(failure, "cause").enumerable,
      false
    );
    assert.doesNotMatch(
      JSON.stringify(failure),
      /internal|cosmic-product-image/i
    );
  }

  const app = express();
  app.get("/", async (_request, _response, next) => {
    try {
      await removeImageUploadTemporaryFile(file, {
        remove: async () => {
          throw Object.assign(new Error(`internal EIO at ${internalPath}`), {
            code: "EIO",
          });
        },
      });
    } catch (error) {
      next(error);
    }
  });
  app.use((error, _request, response, _next) =>
    response.status(error.status || 500).json({
      status: "error",
      message: error.message,
      code: error.code,
    })
  );
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address(),
      response = await fetch(`http://127.0.0.1:${port}/`),
      body = await response.json();
    assert.equal(response.status, 500);
    assert.deepEqual(body, {
      status: "error",
      message: "Temporary image cleanup failed",
      code: "PRODUCT_IMAGE_TEMP_CLEANUP_FAILED",
    });
    assert.doesNotMatch(JSON.stringify(body), /internal|cosmic-product-image/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Multer accepts exactly 3 MiB and removes temporary files after parser errors", async () => {
  const prefix = "cosmic-product-image-";
  const before = new Set(
    (await readdir(os.tmpdir())).filter((name) => name.startsWith(prefix))
  );
  const app = express();
  app.post("/", productImageUpload, async (request, response, next) => {
    try {
      await removeImageUploadTemporaryFile(request.file);
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  });
  app.use((error, _request, response, _next) =>
    response.status(error.status || 500).json({
      status: "error",
      message: error.message,
      code: error.code,
    })
  );
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address(),
      boundaryForm = new FormData();
    boundaryForm.append(
      "image",
      new Blob([Buffer.alloc(IMAGE_LIMITS.incomingBytes)]),
      "boundary.jpg"
    );
    const boundaryResponse = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      body: boundaryForm,
    });
    assert.equal(boundaryResponse.status, 204);
    assert.deepEqual(
      new Set(
        (await readdir(os.tmpdir())).filter((name) => name.startsWith(prefix))
      ),
      before
    );

    const oversizedForm = new FormData();
    oversizedForm.append(
      "image",
      new Blob([Buffer.alloc(IMAGE_LIMITS.incomingBytes + 1)]),
      "oversized.jpg"
    );
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      body: oversizedForm,
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), {
      status: "error",
      message: "Product images must be no larger than 3 MB",
      code: "PRODUCT_IMAGE_UPLOAD_LIMIT",
    });
    const after = (await readdir(os.tmpdir())).filter((name) =>
      name.startsWith(prefix)
    );
    assert.deepEqual(new Set(after), before);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("unexpected upload infrastructure failures remain internal errors", () => {
  const failure = new Error("synthetic disk failure");
  assert.equal(normalizeProductImageUploadError(failure), failure);
});

test("image add preflight rejects before decoding and removes its temporary input", async () => {
  const filePath = path.join(
    os.tmpdir(),
    `cosmic-product-image-00000000-0000-4000-8000-000000000099.upload`
  );
  await writeFile(filePath, Buffer.from("not decoded"));
  const service = createCatalogImageService({
    pool: {
      query: async () => ({ rowCount: 0, rows: [] }),
    },
    imageStorage: {
      initialize: async () => {},
      put: async () => assert.fail("storage must not run before preflight"),
      read: async () => {},
      delete: async () => {},
      exists: async () => false,
    },
  });
  await assert.rejects(
    service.addImage(
      "00000000-0000-4000-8000-000000000010",
      {
        file: { path: filePath, mimetype: "image/jpeg" },
        altText: "Synthetic image",
        expectedVersion: 1,
      },
      "00000000-0000-4000-8000-000000000011"
    ),
    (error) => {
      assert.equal(error.status, 404);
      assert.equal(error.code, "PRODUCT_NOT_FOUND");
      return true;
    }
  );
  await assert.rejects(access(filePath), { code: "ENOENT" });
});

test("controlled decoding failure removes the temporary source before storage", async () => {
  const filePath = path.join(
    os.tmpdir(),
    "cosmic-product-image-00000000-0000-4000-8000-000000000095.upload"
  );
  await writeFile(filePath, Buffer.from("corrupt image contents"));
  const service = createCatalogImageService({
    pool: {
      query: async (sql) => {
        assert.match(sql, /FROM catalog_products/);
        return {
          rowCount: 1,
          rows: [{ status: "draft", version: 1, active_image_count: 0 }],
        };
      },
    },
    imageStorage: {
      initialize: async () => {},
      put: async () => assert.fail("storage must not receive corrupt input"),
      read: async () => {},
      delete: async () => {},
      exists: async () => false,
    },
  });
  await assert.rejects(
    service.addImage(
      "00000000-0000-4000-8000-000000000010",
      {
        file: { path: filePath, mimetype: "image/jpeg" },
        altText: "Corrupt synthetic image",
        expectedVersion: 1,
      },
      "00000000-0000-4000-8000-000000000011"
    ),
    (error) => {
      assert.equal(error.status, 422);
      assert.equal(error.code, "INVALID_PRODUCT_IMAGE");
      return true;
    }
  );
  await assert.rejects(access(filePath), { code: "ENOENT" });
});

test("image replacement rejects archived metadata before decoding", async () => {
  const filePath = path.join(
    os.tmpdir(),
    "cosmic-product-image-00000000-0000-4000-8000-000000000097.upload"
  );
  await writeFile(filePath, Buffer.from("not decoded"));
  const service = createCatalogImageService({
    pool: {
      query: async () => ({
        rowCount: 1,
        rows: [
          {
            id: "00000000-0000-4000-8000-000000000012",
            status: "draft",
            version: 1,
            archived_at: new Date(),
            purged_at: null,
          },
        ],
      }),
    },
    imageStorage: {
      initialize: async () => {},
      put: async () => assert.fail("storage must not run before preflight"),
      read: async () => {},
      delete: async () => {},
      exists: async () => false,
    },
  });
  await assert.rejects(
    service.replaceImage(
      "00000000-0000-4000-8000-000000000010",
      "00000000-0000-4000-8000-000000000012",
      {
        file: { path: filePath, mimetype: "image/jpeg" },
        expectedVersion: 1,
      },
      "00000000-0000-4000-8000-000000000011"
    ),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "PRODUCT_IMAGE_ARCHIVED");
      return true;
    }
  );
  await assert.rejects(access(filePath), { code: "ENOENT" });
});

test("image alt text rejects non-string input and still removes temporary input", async () => {
  const filePath = path.join(
    os.tmpdir(),
    `cosmic-product-image-00000000-0000-4000-8000-000000000098.upload`
  );
  await writeFile(filePath, Buffer.from("not decoded"));
  const service = createCatalogImageService({
    pool: {
      query: async () => assert.fail("preflight must follow validation"),
    },
    imageStorage: {
      initialize: async () => {},
      put: async () => {},
      read: async () => {},
      delete: async () => {},
      exists: async () => false,
    },
  });
  await assert.rejects(
    service.addImage(
      "00000000-0000-4000-8000-000000000010",
      {
        file: { path: filePath, mimetype: "image/jpeg" },
        altText: { unsafe: true },
        expectedVersion: 1,
      },
      "00000000-0000-4000-8000-000000000011"
    ),
    (error) => {
      assert.equal(error.status, 422);
      assert.equal(error.code, "CATALOG_VALIDATION_ERROR");
      return true;
    }
  );
  await assert.rejects(access(filePath), { code: "ENOENT" });
});

test("image cleanup rolls back and releases its transaction advisory lock on failure", async () => {
  let rolledBack = false;
  let released = false;
  const client = {
    query: async (sql) => {
      if (sql === "BEGIN") return { rows: [] };
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ acquired: true }] };
      }
      if (sql.includes("FROM product_images")) {
        throw new Error("synthetic cleanup failure");
      }
      if (sql === "ROLLBACK") {
        rolledBack = true;
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => {
      released = true;
    },
  };
  const service = createCatalogImageCleanupService({
    pool: { connect: async () => client },
    imageStorage: {
      initialize: async () => {},
      put: async () => {},
      read: async () => {},
      delete: async () => {},
      exists: async () => false,
    },
  });
  await assert.rejects(service.runBatch(), /synthetic cleanup failure/);
  assert.equal(rolledBack, true);
  assert.equal(released, true);
});

test("retention purge keeps metadata keys until both renditions delete", async () => {
  let selectedDueImages = false;
  let purgedMetadata = false;
  let retryScheduled = false;
  let reservationDeleted = false;
  const client = {
    query: async (sql) => {
      if (sql === "BEGIN" || sql === "COMMIT") return { rows: [] };
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ acquired: true }] };
      }
      if (sql.includes("FROM product_images") && !selectedDueImages) {
        selectedDueImages = true;
        return {
          rows: [
            {
              id: "00000000-0000-4000-8000-000000000020",
              main_storage_key:
                "00000000-0000-4000-8000-000000000020/main.webp",
              thumbnail_storage_key:
                "00000000-0000-4000-8000-000000000020/thumbnail.webp",
            },
          ],
        };
      }
      if (sql.includes("SET main_storage_key=NULL")) purgedMetadata = true;
      if (sql.includes("SET attempt_count=attempt_count+1")) {
        retryScheduled = true;
      }
      if (sql.includes("DELETE FROM catalog_image_cleanup_queue")) {
        reservationDeleted = true;
      }
      if (sql.includes("SELECT q.storage_key")) return { rows: [] };
      return { rows: [] };
    },
    release: () => {},
  };
  const service = createCatalogImageCleanupService({
    pool: { connect: async () => client },
    imageStorage: {
      initialize: async () => {},
      put: async () => {},
      read: async () => {},
      delete: async (key) => {
        if (key.endsWith("thumbnail.webp")) throw new Error("synthetic");
      },
      exists: async () => false,
    },
  });
  const result = await service.runBatch();
  assert.equal(result.purgedImages, 0);
  assert.equal(result.failures, 1);
  assert.equal(purgedMetadata, false);
  assert.equal(retryScheduled, true);
  assert.equal(reservationDeleted, false);
});

test("retention purge nulls keys only after both renditions delete", async () => {
  let selectedDueImages = false;
  let deletionCount = 0;
  let purgedAfterBothDeletes = false;
  let retainedUpdater = false;
  const client = {
    query: async (sql) => {
      if (sql === "BEGIN" || sql === "COMMIT") return { rows: [] };
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ acquired: true }] };
      }
      if (sql.includes("FROM product_images") && !selectedDueImages) {
        selectedDueImages = true;
        return {
          rows: [
            {
              id: "00000000-0000-4000-8000-000000000021",
              main_storage_key:
                "00000000-0000-4000-8000-000000000021/main.webp",
              thumbnail_storage_key:
                "00000000-0000-4000-8000-000000000021/thumbnail.webp",
            },
          ],
        };
      }
      if (sql.includes("SET main_storage_key=NULL")) {
        purgedAfterBothDeletes = deletionCount === 2;
        retainedUpdater = !sql.includes("updated_by_user_id=NULL");
      }
      if (sql.includes("SELECT q.storage_key")) return { rows: [] };
      return { rows: [] };
    },
    release: () => {},
  };
  const service = createCatalogImageCleanupService({
    pool: { connect: async () => client },
    imageStorage: {
      initialize: async () => {},
      put: async () => {},
      read: async () => {},
      delete: async () => {
        deletionCount += 1;
      },
      exists: async () => false,
    },
  });
  const result = await service.runBatch();
  assert.equal(result.purgedImages, 1);
  assert.equal(result.failures, 0);
  assert.equal(purgedAfterBothDeletes, true);
  assert.equal(retainedUpdater, true);
});

test("empty image reorder is a controlled validation failure", async () => {
  const service = createCatalogImageService({
    pool: {},
    imageStorage: {
      initialize: async () => {},
      put: async () => {},
      read: async () => {},
      delete: async () => {},
      exists: async () => false,
    },
  });
  await assert.rejects(
    service.reorderImages(
      "00000000-0000-4000-8000-000000000030",
      [],
      1,
      "00000000-0000-4000-8000-000000000031"
    ),
    (error) => {
      assert.equal(error.status, 422);
      assert.equal(error.code, "INVALID_IMAGE_ORDER");
      return true;
    }
  );
});

test("media reorder publishes only after commit and never after a failed commit", async () => {
  const productId = "11111111-1111-4111-8111-111111111111";
  const imageIds = [
    "22222222-2222-4222-8222-222222222222",
    "33333333-3333-4333-8333-333333333333",
  ];
  const actorId = "44444444-4444-4444-8444-444444444444";

  function harness(failCommit = false) {
    const statements = [];
    const events = [];
    const client = {
      async query(sql) {
        statements.push(sql);
        if (sql === "COMMIT" && failCommit) throw new Error("commit failed");
        if (sql.includes("SELECT status,version FROM catalog_products"))
          return { rows: [{ status: "active", version: 1 }], rowCount: 1 };
        if (sql.includes("SELECT id FROM product_images"))
          return {
            rows: imageIds.map((id) => ({ id })),
            rowCount: imageIds.length,
          };
        if (sql.includes("UPDATE catalog_products"))
          return { rows: [{ version: 2 }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    const service = createCatalogImageService({
      pool: { connect: async () => client },
      imageStorage: {
        initialize: async () => {},
        put: async () => {},
        read: async () => Buffer.alloc(0),
        delete: async () => {},
        exists: async () => false,
      },
      realtimePublisher: {
        publishAdmin: (type, data) =>
          events.push({ type, data, afterCommit: statements.at(-1) }),
        publishPublic: (type, data) =>
          events.push({ type, data, afterCommit: statements.at(-1) }),
      },
    });
    return { events, service, statements };
  }

  const successful = harness();
  assert.deepEqual(
    await successful.service.reorderImages(productId, imageIds, "1", actorId),
    { productVersion: 2 }
  );
  assert.deepEqual(successful.events, [
    {
      type: "product.updated",
      data: { entityId: productId, version: 2 },
      afterCommit: "COMMIT",
    },
    {
      type: "product.storefront_changed",
      data: { entityId: productId, version: 2 },
      afterCommit: "COMMIT",
    },
  ]);

  const failed = harness(true);
  await assert.rejects(
    failed.service.reorderImages(productId, imageIds, "1", actorId),
    /commit failed/
  );
  assert.equal(failed.statements.at(-1), "ROLLBACK");
  assert.deepEqual(failed.events, []);
});
