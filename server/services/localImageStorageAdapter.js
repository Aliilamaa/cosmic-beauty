import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertStorageKey, ImageStorageError } from "./imageStorageAdapter.js";

export function createLocalImageStorageAdapter({ rootDirectory }) {
  if (typeof rootDirectory !== "string" || rootDirectory.trim().length === 0) {
    throw new TypeError("A catalog image storage directory is required");
  }
  const root = path.resolve(rootDirectory);
  function resolveKey(key) {
    assertStorageKey(key);
    const resolved = path.resolve(root, ...key.split("/"));
    if (!resolved.startsWith(`${root}${path.sep}`))
      throw new TypeError("Invalid image storage key");
    return resolved;
  }
  return {
    async initialize() {
      try {
        await mkdir(root, { recursive: true });
      } catch {
        throw new ImageStorageError("initialize");
      }
    },
    async put(key, contents) {
      const target = resolveKey(key);
      const temporary = `${target}.${randomUUID()}.partial`;
      let failure = null;
      try {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(temporary, contents, { flag: "wx" });
        await link(temporary, target);
      } catch {
        failure = new ImageStorageError("put");
      } finally {
        try {
          await rm(temporary, { force: true });
        } catch {
          failure ||= new ImageStorageError("put");
        }
      }
      if (failure) throw failure;
    },
    async read(key) {
      try {
        return await readFile(resolveKey(key));
      } catch (error) {
        throw new ImageStorageError("read", {
          notFound: error.code === "ENOENT",
        });
      }
    },
    async delete(key) {
      const target = resolveKey(key);
      try {
        await rm(target, { force: true });
        await rm(path.dirname(target), { recursive: false, force: true }).catch(
          () => {}
        );
      } catch {
        throw new ImageStorageError("delete");
      }
    },
    async exists(key) {
      try {
        await readFile(resolveKey(key));
        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw new ImageStorageError("exists");
      }
    },
  };
}
