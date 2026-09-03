import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const CSV_COUNTS = {
  "products.csv": "products",
  "variations.csv": "variations",
  "set-components.csv": "setComponents",
};

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function dataRowCount(buffer) {
  const text = buffer.toString("utf8");
  let records = 0,
    quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '"') {
      if (quoted && text[index + 1] === '"') index += 1;
      else quoted = !quoted;
    } else if (text[index] === "\n" && !quoted) records += 1;
  }
  if (text.length && !text.endsWith("\n")) records += 1;
  return Math.max(0, records - 1);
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
    const rows = dataRowCount(buffer),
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
