import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { IMAGE_LIMITS } from "../utils/imageProcessing.js";
import { assertStorageKey, ImageStorageError } from "./imageStorageAdapter.js";

/* Cloudflare R2 behind the one image storage contract.
 *
 * One bucket, one namespace per OWNING TABLE. That is the whole reason the
 * namespace exists: storage_key is UNIQUE per image table but nothing makes it
 * unique ACROSS product_images / content_images / brand_images /
 * category_images, while each cleanup sweeper only ever checks its own table.
 * Under a shared prefix one family's sweeper could therefore delete an object
 * another family still references. Partitioning by owner makes that
 * impossible by construction instead of improbable, and keeps every existing
 * single-table attachment guard exactly sufficient.
 *
 * The namespace is adapter-private: callers pass, and the database stores, the
 * same bare `<uuid>/<rendition>.webp` logical key under either provider, so
 * nothing provider-specific is ever persisted and no migration is involved.
 */
const NAMESPACES = new Set(["catalog", "content", "brand", "category"]);
const NOT_FOUND = new Set(["NoSuchKey", "NotFound"]);

/* GetObject reports NoSuchKey; HeadObject has no response body for the SDK to
   parse a code out of and reports NotFound, so the status carries the answer. */
function isNotFound(error) {
  return NOT_FOUND.has(error?.name) || error?.$metadata?.httpStatusCode === 404;
}

/* Stop consuming a body we are abandoning. Shape-agnostic because the SDK
   types Body as Readable | ReadableStream | Blob -- a Node stream has
   destroy(), a web stream has cancel() and no destroy(), and calling the wrong
   one throws a TypeError that would mask the real failure. Total on purpose:
   a failed abandonment is never worth surfacing over the error that caused it. */
function abandonBody(body) {
  try {
    if (typeof body?.destroy === "function") {
      body.destroy();
    } else if (typeof body?.cancel === "function") {
      Promise.resolve(body.cancel()).catch(() => {});
    } else if (typeof body?.return === "function") {
      Promise.resolve(body.return()).catch(() => {});
    }
  } catch {
    // Cleanup must never replace the intended ImageStorageError.
  }
}

export function createR2ImageStorageAdapter({
  client,
  bucket,
  namespace,
  timeoutMilliseconds = 10_000,
  maxObjectBytes = IMAGE_LIMITS.mainBytes,
}) {
  if (!client || typeof client.send !== "function") {
    throw new TypeError("An R2 image storage client is required");
  }
  if (typeof bucket !== "string" || bucket.trim().length === 0) {
    throw new TypeError("An R2 image bucket is required");
  }
  if (!NAMESPACES.has(namespace)) {
    throw new TypeError("Invalid image storage namespace");
  }

  /* Re-validates the caller's key before it can reach the network, exactly as
     the local adapter re-validates before it touches the filesystem. An
     already-prefixed key fails here too, so a double prefix is impossible. */
  function objectKey(key) {
    assertStorageKey(key);
    return `${namespace}/${key}`;
  }

  /* AbortSignal.timeout is the authoritative ceiling for the whole operation --
     request, headers and body consumption as one window -- and it bounds the
     SDK's internal retries as a group rather than per attempt. */
  function send(command) {
    return client.send(command, {
      abortSignal: AbortSignal.timeout(timeoutMilliseconds),
    });
  }

  /* Bounded consumption: reject on the declared size without reading a byte,
     then never trust that header -- count real chunks and stop the moment the
     next one would cross the ceiling. The remainder is never drained merely to
     discover the object was oversized. */
  async function readBounded(body, contentLength) {
    if (Number.isFinite(contentLength) && contentLength > maxObjectBytes) {
      abandonBody(body);
      throw new ImageStorageError("read");
    }
    if (!body || typeof body[Symbol.asyncIterator] !== "function") {
      abandonBody(body);
      throw new ImageStorageError("read");
    }
    const chunks = [];
    let total = 0;
    try {
      for await (const value of body) {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        if (total + chunk.byteLength > maxObjectBytes) {
          throw new ImageStorageError("read");
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      }
    } catch (error) {
      throw error instanceof ImageStorageError
        ? error
        : new ImageStorageError("read");
    } finally {
      abandonBody(body);
    }
    return Buffer.concat(chunks, total);
  }

  return {
    /* No network call. R2 has no directories to create, and proving the bucket
       is reachable is readiness rather than construction -- that belongs to
       INFRA-1e, which can probe it without blocking process start. */
    async initialize() {},

    async put(key, contents) {
      const Key = objectKey(key);
      try {
        await send(
          new PutObjectCommand({
            Bucket: bucket,
            Key,
            Body: contents,
            ContentType: "image/webp",
            ContentLength: contents.byteLength,
            /* Write-once, the conditional-create counterpart of the local
               adapter's link(): R2 answers 412 if the object already exists.
               There is deliberately no exists()-then-put() path anywhere here,
               because that check is raceable and would be a weaker guarantee. */
            IfNoneMatch: "*",
          })
        );
      } catch {
        // A collision is a failed put, exactly as a failing link() is.
        throw new ImageStorageError("put");
      }
    },

    async read(key) {
      const Key = objectKey(key);
      let response;
      try {
        response = await send(new GetObjectCommand({ Bucket: bucket, Key }));
      } catch (error) {
        throw new ImageStorageError("read", { notFound: isNotFound(error) });
      }
      return readBounded(response.Body, response.ContentLength);
    },

    async delete(key) {
      const Key = objectKey(key);
      try {
        await send(new DeleteObjectCommand({ Bucket: bucket, Key }));
      } catch (error) {
        // A missing object is already the desired state.
        if (!isNotFound(error)) throw new ImageStorageError("delete");
      }
    },

    async exists(key) {
      const Key = objectKey(key);
      try {
        await send(new HeadObjectCommand({ Bucket: bucket, Key }));
        return true;
      } catch (error) {
        if (isNotFound(error)) return false;
        // Anything else is unknown, and unknown must never read as absent.
        throw new ImageStorageError("exists");
      }
    },
  };
}

/* The four adapters, built together so the namespace each image family gets is
   decided in exactly one place rather than at four call sites where a
   copy-paste could silently hand brand or category the content prefix. One
   S3Client is shared: same bucket, same credentials, four prefixes. */
export function createR2ImageStorageAdapters(options) {
  const adapters = {};
  for (const namespace of ["catalog", "content", "brand", "category"]) {
    adapters[namespace] = createR2ImageStorageAdapter({
      ...options,
      namespace,
    });
  }
  return Object.freeze(adapters);
}
