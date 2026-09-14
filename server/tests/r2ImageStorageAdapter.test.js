import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import {
  createR2ImageStorageAdapter,
  createR2ImageStorageAdapters,
} from "../services/r2ImageStorageAdapter.js";
import { assertImageStorageAdapter } from "../services/imageStorageAdapter.js";
import { IMAGE_LIMITS } from "../utils/imageProcessing.js";

const ID = "00000000-0000-4000-8000-000000000001";
const KEY = `${ID}/main.webp`;
const BUCKET = "cosmic-beauty-images";
const SECRET = "synthetic-secret-access-key";

/* Records every send so a test can assert on what would have gone to the wire
   -- including that nothing went at all. Real command classes are used, so the
   assertions run against the SDK input shape rather than a hand-rolled
   stand-in that could happily agree with a typo. */
function fakeClient(handlers = {}) {
  const sent = [];
  return {
    sent,
    async send(command, options) {
      sent.push({ command, options });
      const handler = handlers[command.constructor.name];
      if (!handler) {
        throw Object.assign(
          new Error(`unexpected ${command.constructor.name}`),
          { $metadata: { httpStatusCode: 500 } }
        );
      }
      return handler(command.input, options);
    },
  };
}

function build(handlers, overrides = {}) {
  const client = fakeClient(handlers);
  const adapter = createR2ImageStorageAdapter({
    client,
    bucket: BUCKET,
    namespace: "catalog",
    ...overrides,
  });
  return { adapter, client };
}

const awsError = (name, httpStatusCode) =>
  Object.assign(
    new Error(`synthetic ${SECRET} https://acct.r2.cloudflarestorage.com`),
    { name, $metadata: { httpStatusCode, requestId: "synthetic-request-id" } }
  );

const okPut = { PutObjectCommand: () => ({}) };

test("each namespace prefixes the same logical key differently", async () => {
  for (const namespace of ["catalog", "content", "brand", "category"]) {
    const { adapter, client } = build(okPut, { namespace });
    await adapter.put(KEY, Buffer.from("x"));
    assert.equal(client.sent[0].command.input.Key, `${namespace}/${KEY}`);
    assert.equal(client.sent[0].command.input.Bucket, BUCKET);
  }
});

test("the four-adapter builder gives every family its own namespace", async () => {
  const client = fakeClient(okPut);
  const adapters = createR2ImageStorageAdapters({ client, bucket: BUCKET });
  assert.deepEqual(Object.keys(adapters), [
    "catalog",
    "content",
    "brand",
    "category",
  ]);
  for (const namespace of Object.keys(adapters)) {
    await adapters[namespace].put(KEY, Buffer.from("x"));
  }
  assert.deepEqual(
    client.sent.map((entry) => entry.command.input.Key),
    [`catalog/${KEY}`, `content/${KEY}`, `brand/${KEY}`, `category/${KEY}`]
  );
  assert.equal(Object.isFrozen(adapters), true);
});

test("a malformed key is rejected before anything reaches the client", async () => {
  const malformed = [
    "",
    "   ",
    "not-a-uuid/main.webp",
    `${ID}/original.webp`,
    `${ID}/main.png`,
    `${ID}/main.webp?x=1`,
    `${ID}\\main.webp`,
    `/${ID}/main.webp`,
    `C:/${ID}/main.webp`,
    `../${ID}/main.webp`,
    `${ID}/../../etc/passwd`,
    `https://example.com/${ID}/main.webp`,
    `catalog/${ID}/main.webp`,
    `${ID}/main.webp\n`,
  ];
  for (const key of malformed) {
    const { adapter, client } = build(okPut);
    await assert.rejects(
      () => adapter.put(key, Buffer.from("x")),
      /Invalid image storage key/,
      `put accepted ${JSON.stringify(key)}`
    );
    await assert.rejects(() => adapter.read(key), /Invalid image storage key/);
    await assert.rejects(
      () => adapter.delete(key),
      /Invalid image storage key/
    );
    await assert.rejects(
      () => adapter.exists(key),
      /Invalid image storage key/
    );
    assert.equal(
      client.sent.length,
      0,
      `sent a request for ${JSON.stringify(key)}`
    );
  }
});

test("construction rejects an unknown namespace, client or bucket", () => {
  const client = fakeClient();
  assert.throws(
    () =>
      createR2ImageStorageAdapter({
        client,
        bucket: BUCKET,
        namespace: "products",
      }),
    /Invalid image storage namespace/
  );
  assert.throws(
    () => createR2ImageStorageAdapter({ bucket: BUCKET, namespace: "catalog" }),
    /client is required/
  );
  assert.throws(
    () =>
      createR2ImageStorageAdapter({
        client,
        bucket: "  ",
        namespace: "catalog",
      }),
    /bucket is required/
  );
});

test("put is a conditional create carrying If-None-Match, type and length", async () => {
  const body = Buffer.from("webp-bytes");
  const { adapter, client } = build(okPut);
  await adapter.put(KEY, body);
  assert.equal(client.sent.length, 1);
  const { command } = client.sent[0];
  assert.ok(command instanceof PutObjectCommand);
  assert.equal(command.input.IfNoneMatch, "*");
  assert.equal(command.input.ContentType, "image/webp");
  assert.equal(command.input.ContentLength, body.byteLength);
});

test("put never probes with HeadObject first", async () => {
  const { adapter, client } = build(okPut);
  await adapter.put(KEY, Buffer.from("x"));
  assert.deepEqual(
    client.sent.map((entry) => entry.command.constructor.name),
    ["PutObjectCommand"]
  );
});

test("a 412 collision is a put failure, never a not-found", async () => {
  const { adapter } = build({
    PutObjectCommand: () => {
      throw awsError("PreconditionFailed", 412);
    },
  });
  await assert.rejects(() => adapter.put(KEY, Buffer.from("x")), {
    name: "ImageStorageError",
    code: "IMAGE_STORAGE_PUT_FAILED",
  });
});

test("read returns the stored bytes", async () => {
  const body = Buffer.from("the-original-webp-bytes");
  const { adapter } = build({
    GetObjectCommand: () => ({
      Body: Readable.from([body]),
      ContentLength: body.byteLength,
    }),
  });
  assert.deepEqual(await adapter.read(KEY), body);
});

test("an oversized declared length is rejected without reading a byte", async () => {
  let touched = false;
  let destroyed = false;
  const body = {
    [Symbol.asyncIterator]() {
      touched = true;
      throw new Error("body must not be consumed");
    },
    destroy() {
      destroyed = true;
    },
  };
  const { adapter } = build({
    GetObjectCommand: () => ({
      Body: body,
      ContentLength: IMAGE_LIMITS.mainBytes + 1,
    }),
  });
  await assert.rejects(() => adapter.read(KEY), {
    code: "IMAGE_STORAGE_READ_FAILED",
  });
  assert.equal(touched, false);
  assert.equal(destroyed, true);
});

test("an oversized stream is cut off and never drained", async () => {
  let emitted = 0;
  const chunk = Buffer.alloc(64 * 1024, 1);
  async function* endless() {
    for (;;) {
      emitted += 1;
      yield chunk;
    }
  }
  const { adapter } = build({
    // No ContentLength at all: the running counter is the only thing standing
    // between this adapter and an unbounded read.
    GetObjectCommand: () => ({ Body: endless() }),
  });
  await assert.rejects(() => adapter.read(KEY), {
    code: "IMAGE_STORAGE_READ_FAILED",
  });
  const ceiling = Math.ceil(IMAGE_LIMITS.mainBytes / chunk.byteLength) + 1;
  assert.ok(emitted <= ceiling, `drained ${emitted} chunks`);
});

test("a body offering only cancel() is abandoned without a TypeError", async () => {
  let cancelled = false;
  const body = {
    async *[Symbol.asyncIterator]() {
      yield Buffer.alloc(IMAGE_LIMITS.mainBytes + 1, 1);
    },
    cancel() {
      cancelled = true;
      return Promise.resolve();
    },
  };
  const { adapter } = build({ GetObjectCommand: () => ({ Body: body }) });
  await assert.rejects(() => adapter.read(KEY), {
    name: "ImageStorageError",
    code: "IMAGE_STORAGE_READ_FAILED",
  });
  assert.equal(cancelled, true);
});

test("a body offering neither destroy nor cancel still yields ImageStorageError", async () => {
  const body = {
    async *[Symbol.asyncIterator]() {
      yield Buffer.alloc(IMAGE_LIMITS.mainBytes + 1, 1);
    },
  };
  const { adapter } = build({ GetObjectCommand: () => ({ Body: body }) });
  await assert.rejects(() => adapter.read(KEY), {
    name: "ImageStorageError",
    code: "IMAGE_STORAGE_READ_FAILED",
  });
});

test("a throwing cleanup never masks the intended error", async () => {
  const body = {
    async *[Symbol.asyncIterator]() {
      yield Buffer.alloc(IMAGE_LIMITS.mainBytes + 1, 1);
    },
    destroy() {
      throw new TypeError("cleanup exploded");
    },
  };
  const { adapter } = build({ GetObjectCommand: () => ({ Body: body }) });
  await assert.rejects(() => adapter.read(KEY), {
    name: "ImageStorageError",
    code: "IMAGE_STORAGE_READ_FAILED",
  });
});

test("a missing object reads as not found, other failures do not", async () => {
  for (const error of [
    awsError("NoSuchKey", 404),
    awsError("NotFound", 404),
    Object.assign(new Error("bare"), { $metadata: { httpStatusCode: 404 } }),
  ]) {
    const { adapter } = build({
      GetObjectCommand: () => {
        throw error;
      },
    });
    await assert.rejects(() => adapter.read(KEY), {
      code: "IMAGE_STORAGE_NOT_FOUND",
    });
  }
  const { adapter } = build({
    GetObjectCommand: () => {
      throw awsError("InternalError", 500);
    },
  });
  await assert.rejects(() => adapter.read(KEY), {
    code: "IMAGE_STORAGE_READ_FAILED",
  });
});

test("delete is idempotent and only real failures surface", async () => {
  const { adapter } = build({ DeleteObjectCommand: () => ({}) });
  await adapter.delete(KEY);
  await adapter.delete(KEY);

  const missing = build({
    DeleteObjectCommand: () => {
      throw awsError("NoSuchKey", 404);
    },
  });
  await missing.adapter.delete(KEY);

  const broken = build({
    DeleteObjectCommand: () => {
      throw awsError("InternalError", 500);
    },
  });
  await assert.rejects(() => broken.adapter.delete(KEY), {
    code: "IMAGE_STORAGE_DELETE_FAILED",
  });
});

test("exists answers true or false, and never false on an unknown failure", async () => {
  const present = build({ HeadObjectCommand: () => ({}) });
  assert.equal(await present.adapter.exists(KEY), true);

  const absent = build({
    HeadObjectCommand: () => {
      throw awsError("NotFound", 404);
    },
  });
  assert.equal(await absent.adapter.exists(KEY), false);

  for (const status of [403, 500]) {
    const broken = build({
      HeadObjectCommand: () => {
        throw awsError("AccessDenied", status);
      },
    });
    await assert.rejects(() => broken.adapter.exists(KEY), {
      code: "IMAGE_STORAGE_EXISTS_FAILED",
    });
  }
});

test("every operation carries an abort signal", async () => {
  const { adapter, client } = build({
    PutObjectCommand: () => ({}),
    DeleteObjectCommand: () => ({}),
    HeadObjectCommand: () => ({}),
    GetObjectCommand: () => ({ Body: Readable.from([Buffer.from("x")]) }),
  });
  await adapter.put(KEY, Buffer.from("x"));
  await adapter.read(KEY);
  await adapter.delete(KEY);
  await adapter.exists(KEY);
  assert.equal(client.sent.length, 4);
  for (const entry of client.sent) {
    assert.ok(entry.options.abortSignal instanceof AbortSignal);
  }
});

test("an operation that never settles fails instead of hanging", async () => {
  const { adapter } = build(
    {
      GetObjectCommand: (_input, options) =>
        new Promise((_resolve, reject) => {
          options.abortSignal.addEventListener("abort", () =>
            reject(
              Object.assign(new Error("aborted"), { name: "TimeoutError" })
            )
          );
        }),
    },
    { timeoutMilliseconds: 25 }
  );
  /* AbortSignal.timeout does not hold the event loop open -- correct for a
     server, but it means this test has to keep the loop alive itself or Node
     drains before the deadline can fire. */
  const keepAlive = setTimeout(() => {}, 5000);
  const startedAt = Date.now();
  try {
    await assert.rejects(() => adapter.read(KEY), {
      name: "ImageStorageError",
      code: "IMAGE_STORAGE_READ_FAILED",
    });
  } finally {
    clearTimeout(keepAlive);
  }
  assert.ok(Date.now() - startedAt < 2000);
});

test("no provider detail escapes in a thrown error", async () => {
  const leaky = () => {
    throw awsError("InternalError", 500);
  };
  const { adapter } = build({
    PutObjectCommand: leaky,
    GetObjectCommand: leaky,
    DeleteObjectCommand: leaky,
    HeadObjectCommand: leaky,
  });
  const thrown = [];
  for (const run of [
    () => adapter.put(KEY, Buffer.from("x")),
    () => adapter.read(KEY),
    () => adapter.delete(KEY),
    () => adapter.exists(KEY),
  ]) {
    await run().catch((error) => thrown.push(error));
  }
  assert.equal(thrown.length, 4);
  for (const error of thrown) {
    const surface = `${error.name} ${error.message} ${error.code} ${error.stack}`;
    for (const secret of [
      SECRET,
      BUCKET,
      "r2\\.cloudflarestorage\\.com",
      "synthetic-request-id",
      "InternalError",
    ]) {
      assert.doesNotMatch(surface, new RegExp(secret), `leaked ${secret}`);
    }
    assert.equal(error.cause, undefined);
  }
});

test("initialize performs no network call", async () => {
  const { adapter, client } = build({});
  await adapter.initialize();
  assert.equal(client.sent.length, 0);
});

test("the adapter satisfies the storage contract", () => {
  const { adapter } = build({});
  assert.equal(assertImageStorageAdapter(adapter), adapter);
});
