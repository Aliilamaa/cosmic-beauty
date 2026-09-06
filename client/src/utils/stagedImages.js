/**
 * The staged-image queue for New Product.
 *
 * Every image operation is keyed to a product id, so on a product that does
 * not exist yet there is nothing to upload against. Rather than make the
 * merchant save first -- image upload is the most-used control on the page --
 * files are held here until the first save creates the product, then flushed
 * against the new id.
 *
 * The rule that makes this safe: an entry leaves the queue **only** on a
 * confirmed upload. Create failing, an upload failing, or the page moving
 * from /new to /:id all leave the queue intact, so a merchant's files cannot
 * evaporate at the one moment they are hardest to re-pick.
 */
import { MAX_IMAGES, sourceFileError } from "./productImages.js";

export const STAGED = "staged";
export const UPLOADING = "uploading";
export const UPLOADED = "uploaded";
export const FAILED = "failed";

/* jsdom has no createObjectURL, and a preview is a nicety rather than the
   point of the queue, so its absence must not break staging. */
function previewFor(file) {
  try {
    return typeof URL?.createObjectURL === "function"
      ? URL.createObjectURL(file)
      : "";
  } catch {
    return "";
  }
}

/** Releases a preview blob. Safe to call twice, or on an entry without one. */
export function revokePreview(entry) {
  if (!entry?.previewUrl) return;
  try {
    URL.revokeObjectURL?.(entry.previewUrl);
  } catch {
    /* Already revoked, or an environment without object URLs. */
  }
}

export function createStagedImage(file) {
  const error = sourceFileError(file);
  return {
    clientId: crypto.randomUUID(),
    file,
    altText: "",
    previewUrl: error ? "" : previewFor(file),
    /* A file the browser will never accept starts failed rather than
       pending, so it is rejected at pick time instead of after the product
       has already been created. */
    state: error ? FAILED : STAGED,
    error,
    /* Distinguishes "this file is wrong" from "the upload did not work".
       The first can never succeed and must never be retried; the second is
       exactly what Retry is for. Keying that off the presence of an error
       string conflated them and made retry a no-op. */
    permanent: Boolean(error),
  };
}

/** Entries still owed an upload -- everything except confirmed successes. */
export function outstanding(entries = []) {
  return entries.filter((entry) => entry.state !== UPLOADED);
}

/** Entries that failed and can be retried. */
export function failedEntries(entries = []) {
  return entries.filter((entry) => entry.state === FAILED);
}

/** True when anything is still waiting to reach the server. */
export function hasUnsavedStagedWork(entries = []) {
  return outstanding(entries).length > 0;
}

/**
 * How many gallery slots are already spoken for.
 *
 * Staged files count: staging seven images and discovering the cap only
 * after the product was created would be exactly the kind of late failure
 * this queue exists to avoid.
 */
export function usedCapacity(activeImageCount, entries = []) {
  return activeImageCount + outstanding(entries).length;
}

export function remainingCapacity(activeImageCount, entries = []) {
  return Math.max(0, MAX_IMAGES - usedCapacity(activeImageCount, entries));
}

/** Applies a state change to one entry, leaving the rest untouched. */
export function markEntry(entries, clientId, changes) {
  return entries.map((entry) =>
    entry.clientId === clientId ? { ...entry, ...changes } : entry
  );
}

/** Drops confirmed uploads, revoking their previews. Nothing else is removed. */
export function pruneUploaded(entries) {
  const kept = [];
  for (const entry of entries) {
    if (entry.state === UPLOADED) revokePreview(entry);
    else kept.push(entry);
  }
  return kept;
}

/**
 * The message for a save that created the product but could not upload
 * everything. Deliberately never says the save succeeded.
 */
export function partialUploadMessage(uploaded, failed, created) {
  const noun = failed === 1 ? "image" : "images";
  const prefix = created ? "Draft created. " : "";
  if (!uploaded)
    return `${prefix}${failed} ${noun} failed to upload. Your ${failed === 1 ? "file is" : "files are"} still here — retry below.`;
  return `${prefix}${uploaded} of ${uploaded + failed} images uploaded — ${failed} failed. Retry below; your ${failed === 1 ? "file is" : "files are"} still here.`;
}
