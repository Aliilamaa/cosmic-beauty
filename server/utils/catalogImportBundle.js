import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parseCatalogCsv } from "./catalogCsv.js";

const CSV_COUNTS = {
  "products.csv": "products",
  "variations.csv": "variations",
  "set-components.csv": "setComponents",
};

/* Hashed like the CSVs but carrying no row count of its own: the taxonomy the
   products reference travels with the bundle, so it cannot drift from them
   between generation and import. */
const HASHED_FILES = ["taxonomy.json"];

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function requiredInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(
      `Candidate manifest ${label} must be a non-negative integer`
    );
  return value;
}

export async function verifyCatalogImportBundle({
  inputDirectory,
  expectedManifestSha256,
}) {
  const expectedHash = String(expectedManifestSha256 ?? "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedHash))
    throw new Error("--expected-manifest-sha256 must be a SHA-256 digest");
  const manifestBuffer = await readFile(
      path.join(inputDirectory, "candidate-manifest.json")
    ),
    manifestSha256 = sha256(manifestBuffer);
  if (manifestSha256 !== expectedHash)
    throw new Error(
      "Candidate manifest SHA-256 does not match the expectation"
    );
  const manifest = JSON.parse(manifestBuffer.toString("utf8"));
  if (!manifest.counts || !manifest.files || !Array.isArray(manifest.images))
    throw new Error("Candidate manifest is incomplete");

  const files = {};
  for (const [filename, countKey] of Object.entries(CSV_COUNTS)) {
    const buffer = await readFile(path.join(inputDirectory, filename)),
      actualHash = sha256(buffer),
      expectedFileHash = String(
        manifest.files[filename]?.sha256 ?? ""
      ).toLowerCase();
    if (actualHash !== expectedFileHash)
      throw new Error(
        `${filename} SHA-256 does not match the candidate manifest`
      );
    const rows = parseCatalogCsv(buffer).rows.length,
      expectedRows = requiredInteger(
        manifest.counts[countKey],
        `counts.${countKey}`
      );
    if (rows !== expectedRows)
      throw new Error(
        `${filename} row count does not match the candidate manifest`
      );
    files[filename] = { sha256: actualHash, rows };
  }

  for (const filename of HASHED_FILES) {
    /* Declared-then-verified: a bundle that ships taxonomy.json must list it and
       match, while the earlier batch bundles that predate it stay verifiable.
       The manifest itself is pinned by --expected-manifest-sha256, so a bundle
       cannot drop the declaration to skip the check. */
    if (!manifest.files[filename]) continue;
    const buffer = await readFile(path.join(inputDirectory, filename)),
      actualHash = sha256(buffer),
      expectedFileHash = String(
        manifest.files[filename]?.sha256 ?? ""
      ).toLowerCase();
    if (actualHash !== expectedFileHash)
      throw new Error(
        `${filename} SHA-256 does not match the candidate manifest`
      );
    files[filename] = { sha256: actualHash };
  }

  const expectedReadyRows = requiredInteger(
    manifest.counts.importReadySourceRows,
    "counts.importReadySourceRows"
  );
  if (!Array.isArray(manifest.sourceAccounting))
    throw new Error("Candidate manifest sourceAccounting is required");
  const readyRows = manifest.sourceAccounting.filter(
    (row) => row.catalog_status === "IMPORT_READY"
  ).length;
  if (
    readyRows !== expectedReadyRows ||
    manifest.sourceAccounting.length !== expectedReadyRows
  )
    throw new Error(
      "Candidate manifest IMPORT_READY accounting is inconsistent"
    );

  const expectedImageCount = requiredInteger(
    manifest.counts.images,
    "counts.images"
  );
  if (manifest.images.length !== expectedImageCount)
    throw new Error("Candidate manifest image accounting is inconsistent");
  const expectedImages = new Map();
  for (const image of manifest.images) {
    if (!image?.filename || expectedImages.has(image.filename))
      throw new Error(
        "Candidate manifest contains an invalid or duplicate image name"
      );
    expectedImages.set(
      image.filename,
      String(image.sha256 ?? "").toLowerCase()
    );
  }
  const imageDirectory = path.join(inputDirectory, "images"),
    imageNames = (await readdir(imageDirectory, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  if (
    imageNames.length !== expectedImageCount ||
    imageNames.some((name) => !expectedImages.has(name))
  )
    throw new Error(
      "Candidate image filenames do not match the candidate manifest"
    );
  for (const filename of imageNames) {
    const actualHash = sha256(
      await readFile(path.join(imageDirectory, filename))
    );
    if (actualHash !== expectedImages.get(filename))
      throw new Error(
        `${filename} SHA-256 does not match the candidate manifest`
      );
  }
  return { manifest, manifestSha256, files, imageCount: imageNames.length };
}
