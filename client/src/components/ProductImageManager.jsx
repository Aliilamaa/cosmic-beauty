import {
  useCallback,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";

import { isVersionConflict } from "../services/api.js";
import ConfirmActionDialog from "./ConfirmActionDialog.jsx";
import SortableHandle from "./SortableHandle.jsx";
import {
  archiveProductImage,
  productImageUrl,
  reorderProductImages,
  replaceProductImage,
  restoreProductImage,
  uploadProductImage,
} from "../services/catalogApi.js";

const MAX_IMAGES = 6;
const MAX_SOURCE_BYTES = 3 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function sourceFileError(file, label = "Image") {
  if (!ACCEPTED_IMAGE_TYPES.has(file?.type)) {
    return `${label} must be a JPEG, PNG, or WebP image.`;
  }
  if (file.size > MAX_SOURCE_BYTES)
    return `${label} must be no larger than 3 MB.`;
  return "";
}

function sortImages(images) {
  return [...images].sort((left, right) => {
    if (left.archivedAt && !right.archivedAt) return 1;
    if (!left.archivedAt && right.archivedAt) return -1;
    return left.displayOrder - right.displayOrder;
  });
}

function setMappedRef(map, key, node) {
  if (node) map.current.set(key, node);
  else map.current.delete(key);
}

function isAmbiguousFailure(error) {
  return !Number.isInteger(error?.status) || error.status >= 500;
}

const ProductImageManager = forwardRef(function ProductImageManager(
  {
    product,
    onChanged,
    onConflict,
    onOrderDirtyChange,
    successAnnouncement = null,
  },
  ref
) {
  const [images, setImages] = useState(() => sortImages(product.images ?? []));
  const [productVersion, setProductVersion] = useState(product.version);
  const [pendingFiles, setPendingFiles] = useState([]);
  const [replacement, setReplacement] = useState(null);
  const [pendingRemoval, setPendingRemoval] = useState(null);
  const [operation, setOperation] = useState(null);
  const [successMessage, setSuccessMessage] = useState(
    () => successAnnouncement?.message ?? ""
  );
  const [mutationError, setMutationError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [verificationNeeded, setVerificationNeeded] = useState(false);
  const [conflictPending, setConflictPending] = useState(false);
  const [focusRevision, setFocusRevision] = useState(0);
  const operationRef = useRef(false);
  const orderDirtyRef = useRef(false);
  const pendingFocusRef = useRef(null);
  const fileInputRef = useRef(null);
  const uploadButtonRef = useRef(null);
  const replacementFileRef = useRef(null);
  const replacementAltRef = useRef(null);
  const replacementSubmitRef = useRef(null);
  const refreshButtonRef = useRef(null);
  const editButtonRefs = useRef(new Map());
  const replaceButtonRefs = useRef(new Map());
  const moveButtonRefs = useRef(new Map());
  const archiveButtonRefs = useRef(new Map());
  const restoreButtonRefs = useRef(new Map());

  const activeImages = useMemo(
    () => images.filter((image) => !image.archivedAt),
    [images]
  );
  const archivedImages = useMemo(
    () => images.filter((image) => image.archivedAt),
    [images]
  );
  const remainingCapacity = Math.max(0, MAX_IMAGES - activeImages.length);
  const mutationBlocked =
    Boolean(operation) || verificationNeeded || conflictPending;

  useEffect(() => {
    if (successAnnouncement?.message) {
      setSuccessMessage(successAnnouncement.message);
    }
  }, [successAnnouncement?.message, successAnnouncement?.token]);
  useEffect(() => {
    setProductVersion(product.version);
    setConflictPending(false);
    setMutationError("");
    setImages((current) => {
      if (!orderDirtyRef.current) return sortImages(product.images ?? []);
      const latest = new Map(
          (product.images ?? []).map((image) => [image.id, image])
        ),
        retained = current
          .filter(
            (image) =>
              !image.archivedAt &&
              latest.get(image.id) &&
              !latest.get(image.id).archivedAt
          )
          .map((image) => latest.get(image.id)),
        retainedIds = new Set(retained.map((image) => image.id)),
        added = (product.images ?? []).filter(
          (image) => !image.archivedAt && !retainedIds.has(image.id)
        ),
        active = [...retained, ...added].map((image, displayOrder) => ({
          ...image,
          displayOrder,
        })),
        archived = (product.images ?? []).filter((image) => image.archivedAt);
      return sortImages([...active, ...archived]);
    });
  }, [product.images, product.version]);
  const uploadBusy = operation?.type === "upload";
  const editBusy = operation?.type === "replace";
  const galleryBusy = ["archive", "restore", "reorder", "refresh"].includes(
    operation?.type
  );

  const firstStableGalleryAction = useCallback(() => {
    return (
      activeImages
        .map((image) => editButtonRefs.current.get(image.id))
        .find(Boolean) ||
      archivedImages
        .map((image) => restoreButtonRefs.current.get(image.id))
        .find(Boolean) ||
      fileInputRef.current
    );
  }, [activeImages, archivedImages]);

  const resolveFocus = useCallback(
    (request) => {
      if (!request) return null;
      const imageId = request.imageId;
      if (request.kind === "refresh") return refreshButtonRef.current;
      if (request.kind === "stable") return firstStableGalleryAction();
      if (request.kind === "upload") {
        return editButtonRefs.current.get(imageId) || fileInputRef.current;
      }
      if (request.kind === "edit") {
        return (
          editButtonRefs.current.get(imageId) || firstStableGalleryAction()
        );
      }
      if (request.kind === "edit-field") {
        return request.field === "file"
          ? replacementFileRef.current
          : replacementAltRef.current;
      }
      if (request.kind === "edit-submit") return replacementSubmitRef.current;
      if (request.kind === "reorder") {
        const requested = moveButtonRefs.current.get(
          `${imageId}:${request.direction}`
        );
        const alternate = moveButtonRefs.current.get(
          `${imageId}:${request.direction * -1}`
        );
        return (
          (requested && !requested.disabled ? requested : null) ||
          (alternate && !alternate.disabled ? alternate : null) ||
          editButtonRefs.current.get(imageId) ||
          firstStableGalleryAction()
        );
      }
      if (request.kind === "archive-complete") {
        const fallback = [
          ...(request.nextIds ?? []),
          ...(request.previousIds ?? []),
        ]
          .map((id) => editButtonRefs.current.get(id))
          .find(Boolean);
        return (
          restoreButtonRefs.current.get(imageId) ||
          fallback ||
          fileInputRef.current
        );
      }
      if (request.kind === "action") {
        if (request.action === "archive") {
          return (
            archiveButtonRefs.current.get(imageId) ||
            restoreButtonRefs.current.get(imageId) ||
            editButtonRefs.current.get(imageId) ||
            firstStableGalleryAction()
          );
        }
        if (request.action === "restore") {
          return (
            restoreButtonRefs.current.get(imageId) ||
            editButtonRefs.current.get(imageId) ||
            firstStableGalleryAction()
          );
        }
        if (request.action === "replace") {
          return (
            replaceButtonRefs.current.get(imageId) ||
            editButtonRefs.current.get(imageId) ||
            firstStableGalleryAction()
          );
        }
        if (request.action === "edit-alt") {
          return (
            editButtonRefs.current.get(imageId) || firstStableGalleryAction()
          );
        }
        if (request.action === "reorder") {
          return resolveFocus({
            kind: "reorder",
            imageId,
            direction: request.direction,
          });
        }
        return fileInputRef.current || firstStableGalleryAction();
      }
      if (request.kind === "upload-action") {
        return uploadButtonRef.current || fileInputRef.current;
      }
      if (request.kind === "upload-file") return fileInputRef.current;
      return firstStableGalleryAction();
    },
    [firstStableGalleryAction]
  );

  const focusImageControl = useCallback(
    (request) => {
      const target = resolveFocus(request);
      if (!target) return false;
      target.focus();
      return true;
    },
    [resolveFocus]
  );

  function requestFocus(request) {
    pendingFocusRef.current = request;
    setFocusRevision((current) => current + 1);
  }

  useImperativeHandle(
    ref,
    () => ({
      focusImageControl,
      isOrderDirty: () => orderDirtyRef.current,
      imageIds: () => activeImages.map((image) => image.id),
      async saveOrder(expectedVersion) {
        if (!orderDirtyRef.current) return { productVersion: expectedVersion };
        const result = await reorderProductImages(
          product.id,
          activeImages.map((image) => image.id),
          expectedVersion
        );
        setProductVersion(result.productVersion);
        orderDirtyRef.current = false;
        onOrderDirtyChange?.(false);
        setSuccessMessage("Gallery order saved.");
        return result;
      },
    }),
    [activeImages, focusImageControl, onOrderDirtyChange, product.id]
  );

  useEffect(() => {
    if (!pendingFocusRef.current) return;
    if (focusImageControl(pendingFocusRef.current))
      pendingFocusRef.current = null;
  }, [focusRevision, focusImageControl, operation, replacement]);

  function imageSummary(nextActive, prefix, announcePrimary = false) {
    const count = `${nextActive.length} of ${MAX_IMAGES} active images.`;
    const primary = nextActive[0]?.altText;
    return `${prefix} ${count}${announcePrimary && primary ? ` Primary image is ${primary}.` : ""}`;
  }

  function beginOperation(nextOperation) {
    if (operationRef.current || verificationNeeded || conflictPending)
      return false;
    operationRef.current = true;
    setOperation(nextOperation);
    setSuccessMessage("");
    setMutationError("");
    setRefreshError("");
    return true;
  }

  function finishOperation() {
    operationRef.current = false;
    setOperation(null);
  }

  function reportMutationError(error, origin, validationFocus = null) {
    if (isVersionConflict(error)) {
      setConflictPending(true);
      setMutationError("");
      onConflict?.(error, origin);
      return;
    }
    setMutationError(
      error?.message || "The image change could not be completed."
    );
    if (isAmbiguousFailure(error)) {
      setVerificationNeeded(true);
      requestFocus({ kind: "refresh" });
    } else {
      requestFocus(validationFocus || origin);
    }
  }

  async function refreshAfterSuccess(focusRequest, durableSuccessMessage = "") {
    setOperation({ type: "refresh" });
    try {
      await onChanged({
        keepMessages: true,
        imageFocusRequest: focusRequest,
        ...(durableSuccessMessage
          ? { imageSuccessMessage: durableSuccessMessage }
          : {}),
      });
      setRefreshError("");
      setVerificationNeeded(false);
      setConflictPending(false);
      requestFocus(focusRequest);
      return true;
    } catch (error) {
      if (durableSuccessMessage) setSuccessMessage(durableSuccessMessage);
      setRefreshError(
        error?.message ||
          "The change succeeded, but the latest gallery could not be refreshed."
      );
      setVerificationNeeded(true);
      requestFocus(focusRequest);
      return false;
    }
  }

  async function refreshGallery() {
    if (operationRef.current) return;
    operationRef.current = true;
    setOperation({ type: "refresh" });
    try {
      await onChanged({
        keepMessages: true,
        imageFocusRequest: { kind: "stable" },
      });
      setMutationError("");
      setRefreshError("");
      setVerificationNeeded(false);
      setConflictPending(false);
      requestFocus({ kind: "stable" });
    } catch (error) {
      setRefreshError(error?.message || "The gallery could not be refreshed.");
      requestFocus({ kind: "refresh" });
    } finally {
      finishOperation();
    }
  }

  function chooseFiles(event) {
    const selectedFiles = [...event.target.files].slice(0, remainingCapacity);
    const invalidFile = selectedFiles.find((file) => sourceFileError(file));
    if (invalidFile) {
      setMutationError(sourceFileError(invalidFile));
      event.target.value = "";
      requestFocus({ kind: "upload-file" });
      return;
    }
    setMutationError("");
    setPendingFiles(
      selectedFiles.map((file) => ({
        file,
        altText: file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " "),
      }))
    );
    event.target.value = "";
  }

  async function uploadPending(event) {
    event.preventDefault();
    if (
      !pendingFiles.length ||
      !beginOperation({
        type: "upload",
        current: 1,
        total: pendingFiles.length,
      })
    )
      return;
    const batch = pendingFiles;
    let expectedVersion = productVersion;
    let uploadedCount = 0;
    let finalImage = null;
    try {
      for (let index = 0; index < batch.length; index += 1) {
        setOperation({
          type: "upload",
          current: index + 1,
          total: batch.length,
        });
        const result = await uploadProductImage(product.id, {
          file: batch[index].file,
          altText: batch[index].altText,
          expectedVersion,
        });
        expectedVersion = result.productVersion;
        uploadedCount += 1;
        finalImage = result.image;
        setProductVersion(result.productVersion);
        setImages((current) => sortImages([...current, result.image]));
        setPendingFiles((current) => current.slice(1));
      }
      const nextActive = sortImages([
        ...activeImages,
        ...batch.map((entry, index) => ({
          ...(index === batch.length - 1 ? finalImage : {}),
          altText: entry.altText,
          displayOrder: activeImages.length + index,
        })),
      ]);
      const uploadSuccessMessage = imageSummary(
        nextActive,
        uploadedCount === 1
          ? "Image uploaded successfully."
          : `${uploadedCount} images uploaded successfully.`,
        activeImages.length === 0
      );
      if (fileInputRef.current) fileInputRef.current.value = "";
      await refreshAfterSuccess(
        { kind: "upload", imageId: finalImage?.id },
        uploadSuccessMessage
      );
    } catch (error) {
      if (uploadedCount > 0) {
        setSuccessMessage(
          `${uploadedCount} of ${batch.length} images uploaded successfully. The remaining files are ready to retry.`
        );
      }
      reportMutationError(
        error,
        { kind: "action", action: "upload", imageId: null },
        { kind: "upload-action" }
      );
    } finally {
      finishOperation();
    }
  }

  function openEditor(image, mode) {
    setReplacement({ image, mode, file: null, altText: image.altText });
    setMutationError("");
    requestFocus({
      kind: "edit-field",
      field: mode === "replace" ? "file" : "alt",
    });
  }

  async function saveReplacement(event) {
    event.preventDefault();
    if (!replacement || !beginOperation({ type: "replace" })) return;
    const origin = {
      kind: "action",
      action: replacement.mode === "replace" ? "replace" : "edit-alt",
      imageId: replacement.image.id,
    };
    try {
      const result = await replaceProductImage(
        product.id,
        replacement.image.id,
        {
          file: replacement.file || undefined,
          altText: replacement.altText,
          expectedVersion: replacement.image.version,
        }
      );
      setImages((current) =>
        sortImages(
          current.map((image) =>
            image.id === result.image.id ? result.image : image
          )
        )
      );
      setSuccessMessage(
        imageSummary(
          activeImages.map((image) =>
            image.id === result.image.id ? result.image : image
          ),
          replacement.file
            ? "Image replaced successfully."
            : "Image alt text updated successfully.",
          activeImages[0]?.id === result.image.id
        )
      );
      setReplacement(null);
      await refreshAfterSuccess({ kind: "edit", imageId: result.image.id });
    } catch (error) {
      reportMutationError(
        error,
        origin,
        error?.status === 422
          ? { kind: "edit-field", field: "alt" }
          : { kind: "edit-submit" }
      );
    } finally {
      finishOperation();
    }
  }

  async function archiveImage(image, index) {
    if (!beginOperation({ type: "archive", imageId: image.id })) return;
    const nextIds = activeImages.slice(index + 1).map((entry) => entry.id);
    const previousIds = activeImages
      .slice(0, index)
      .reverse()
      .map((entry) => entry.id);
    try {
      const result = await archiveProductImage(
        product.id,
        image.id,
        image.version
      );
      const nextActive = activeImages
        .filter((entry) => entry.id !== image.id)
        .map((entry, displayOrder) => ({ ...entry, displayOrder }));
      setProductVersion(result.productVersion);
      setImages(sortImages([...nextActive, result.image, ...archivedImages]));
      setSuccessMessage(
        imageSummary(nextActive, "Image archived successfully.", index === 0)
      );
      await refreshAfterSuccess({
        kind: "archive-complete",
        imageId: image.id,
        nextIds,
        previousIds,
      });
    } catch (error) {
      reportMutationError(error, {
        kind: "action",
        action: "archive",
        imageId: image.id,
      });
    } finally {
      finishOperation();
    }
  }

  async function restoreImage(image) {
    if (!beginOperation({ type: "restore", imageId: image.id })) return;
    try {
      const result = await restoreProductImage(
        product.id,
        image.id,
        image.version
      );
      const nextActive = [...activeImages, result.image].sort(
        (left, right) => left.displayOrder - right.displayOrder
      );
      setProductVersion(result.productVersion);
      setImages(
        sortImages(
          images.map((entry) =>
            entry.id === result.image.id ? result.image : entry
          )
        )
      );
      setSuccessMessage(
        imageSummary(nextActive, "Image restored successfully.")
      );
      await refreshAfterSuccess({ kind: "edit", imageId: image.id });
    } catch (error) {
      reportMutationError(error, {
        kind: "action",
        action: "restore",
        imageId: image.id,
      });
    } finally {
      finishOperation();
    }
  }

  function moveImage(index, target) {
    if (target < 0 || target >= activeImages.length || target === index) return;
    const reordered = [...activeImages],
      [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    const localOrder = reordered.map((image, displayOrder) => ({
      ...image,
      displayOrder,
    }));
    setImages(sortImages([...localOrder, ...archivedImages]));
    orderDirtyRef.current = true;
    onOrderDirtyChange?.(true);
    setSuccessMessage(
      imageSummary(
        localOrder,
        "Gallery order changed. Use Save to persist it.",
        index === 0 || target === 0
      )
    );
  }

  async function moveImageImmediately(index, direction) {
    const target = index + direction;
    if (
      target < 0 ||
      target >= activeImages.length ||
      !beginOperation({ type: "reorder", imageId: activeImages[index].id })
    )
      return;
    const movedImage = activeImages[index],
      reordered = [...activeImages];
    [reordered[index], reordered[target]] = [
      reordered[target],
      reordered[index],
    ];
    const localOrder = reordered.map((image, displayOrder) => ({
      ...image,
      displayOrder,
    }));
    try {
      const result = await reorderProductImages(
        product.id,
        reordered.map((image) => image.id),
        productVersion
      );
      setProductVersion(result.productVersion);
      setImages(sortImages([...localOrder, ...archivedImages]));
      setSuccessMessage(
        imageSummary(
          localOrder,
          "Gallery order updated successfully.",
          index === 0 || target === 0
        )
      );
      await refreshAfterSuccess({
        kind: "reorder",
        imageId: movedImage.id,
        direction,
      });
    } catch (error) {
      reportMutationError(error, {
        kind: "action",
        action: "reorder",
        imageId: movedImage.id,
        direction,
      });
    } finally {
      finishOperation();
    }
  }

  function operationMessage() {
    if (!operation) return "";
    if (operation.type === "upload")
      return `Uploading ${operation.current} of ${operation.total}.`;
    if (operation.type === "replace") return "Saving image changes…";
    if (operation.type === "archive") return "Archiving image…";
    if (operation.type === "restore") return "Restoring image…";
    if (operation.type === "reorder") return "Updating gallery order…";
    return "Refreshing gallery…";
  }

  const statusMessage = operation ? operationMessage() : successMessage;

  return (
    <section
      className="admin-panel product-images-panel"
      aria-labelledby="product-images-heading"
      aria-describedby="product-images-count"
    >
      <div className="section-heading-row product-images-heading-row">
        <div>
          <p className="eyebrow">Product media</p>
          <h2 id="product-images-heading">Product images</h2>
        </div>
        <p id="product-images-count" className="status-chip">
          {activeImages.length} of {MAX_IMAGES} active images. Maximum{" "}
          {MAX_IMAGES}.
        </p>
      </div>
      <p className="block-muted">
        Image uploads, edits, replacements, removals, and restores are saved
        immediately. Gallery ordering is saved with the global Save button.
      </p>

      <p
        className="product-images-status"
        role="status"
        aria-label="Product image updates"
        aria-live="polite"
        aria-atomic="true"
      >
        {statusMessage ? (
          <span
            key={
              operation
                ? `operation-${operation.type}`
                : `success-${successAnnouncement?.token ?? "local"}`
            }
          >
            {statusMessage}
          </span>
        ) : null}
      </p>
      {mutationError ? <p role="alert">{mutationError}</p> : null}
      {refreshError ? (
        <div>
          <p role="alert">{refreshError}</p>
          <button
            ref={refreshButtonRef}
            type="button"
            className="button-secondary"
            onClick={refreshGallery}
            disabled={Boolean(operation)}
          >
            Refresh gallery
          </button>
        </div>
      ) : null}
      {!refreshError && verificationNeeded ? (
        <button
          ref={refreshButtonRef}
          type="button"
          className="button-secondary"
          onClick={refreshGallery}
          disabled={Boolean(operation)}
        >
          Refresh gallery to verify the latest result
        </button>
      ) : null}

      {product.status !== "archived" ? (
        <form
          className="stack-form product-image-upload"
          onSubmit={uploadPending}
          aria-busy={uploadBusy}
        >
          <label>
            Upload images
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={chooseFiles}
              disabled={remainingCapacity === 0 || mutationBlocked}
            />
          </label>
          <p className="field-hint">
            JPEG, PNG, or WebP. Up to 3 MB each. Processed outputs are limited
            to 500 KB main / 100 KB thumbnail. {remainingCapacity} space
            {remainingCapacity === 1 ? "" : "s"} remaining.
          </p>
          {pendingFiles.map((entry, index) => (
            <label
              className="product-image-filename"
              key={`${entry.file.name}-${entry.file.lastModified}-${index}`}
            >
              Alt text for {entry.file.name}
              <input
                value={entry.altText}
                required
                onChange={(event) =>
                  setPendingFiles((current) =>
                    current.map((item, itemIndex) =>
                      itemIndex === index
                        ? { ...item, altText: event.target.value }
                        : item
                    )
                  )
                }
              />
            </label>
          ))}
          <button
            ref={uploadButtonRef}
            type="submit"
            disabled={!pendingFiles.length || mutationBlocked}
          >
            Upload selected images
          </button>
        </form>
      ) : null}

      <section
        className="product-image-gallery"
        aria-labelledby="active-product-images-heading"
        aria-busy={galleryBusy}
      >
        <h3 id="active-product-images-heading">Active gallery order</h3>
        {activeImages.length === 0 ? <p>No active product images.</p> : null}
        {activeImages.length > 0 ? (
          <ol
            className="image-grid"
            aria-labelledby="active-product-images-heading"
            aria-describedby="product-images-count"
          >
            {activeImages.map((image, index) => (
              <li
                key={image.id}
                className="image-card"
                data-sort-list="product-images"
                data-sort-id={image.id}
                data-index={index}
              >
                <article
                  aria-label={`Gallery image ${index + 1}: ${image.altText}`}
                >
                  <div className="image-renditions">
                    <figure>
                      <img
                        src={productImageUrl(image.id, "main", image.version)}
                        alt={image.altText}
                      />
                      <figcaption>Main preview</figcaption>
                    </figure>
                    <figure aria-hidden="true">
                      <img
                        src={productImageUrl(
                          image.id,
                          "thumbnail",
                          image.version
                        )}
                        alt=""
                      />
                      <figcaption>Thumbnail</figcaption>
                    </figure>
                  </div>
                  <div className="product-image-card-content">
                    {index === 0 ? <strong>Primary image</strong> : null}
                    <p>{image.altText}</p>
                    {product.status !== "archived" ? (
                      <div className="inline-actions product-image-actions">
                        {onOrderDirtyChange ? (
                          <SortableHandle
                            ref={(node) =>
                              setMappedRef(
                                moveButtonRefs,
                                `${image.id}:1`,
                                node
                              )
                            }
                            itemId={image.id}
                            index={index}
                            itemCount={activeImages.length}
                            label={image.altText}
                            listId="product-images"
                            disabled={mutationBlocked}
                            onMove={moveImage}
                          />
                        ) : (
                          <>
                            <button
                              ref={(node) =>
                                setMappedRef(
                                  moveButtonRefs,
                                  `${image.id}:-1`,
                                  node
                                )
                              }
                              type="button"
                              className="move-button"
                              aria-label={`Move ${image.altText} up`}
                              disabled={index === 0 || mutationBlocked}
                              onClick={() => moveImageImmediately(index, -1)}
                            >
                              ↑
                            </button>
                            <button
                              ref={(node) =>
                                setMappedRef(
                                  moveButtonRefs,
                                  `${image.id}:1`,
                                  node
                                )
                              }
                              type="button"
                              className="move-button"
                              aria-label={`Move ${image.altText} down`}
                              disabled={
                                index === activeImages.length - 1 ||
                                mutationBlocked
                              }
                              onClick={() => moveImageImmediately(index, 1)}
                            >
                              ↓
                            </button>
                          </>
                        )}
                        <button
                          ref={(node) =>
                            setMappedRef(editButtonRefs, image.id, node)
                          }
                          type="button"
                          disabled={mutationBlocked}
                          aria-label={`Edit alt text for ${image.altText}`}
                          onClick={() => openEditor(image, "edit")}
                        >
                          Edit alt text
                        </button>
                        <button
                          ref={(node) =>
                            setMappedRef(replaceButtonRefs, image.id, node)
                          }
                          type="button"
                          disabled={mutationBlocked}
                          aria-label={`Replace ${image.altText}`}
                          onClick={() => openEditor(image, "replace")}
                        >
                          Replace
                        </button>
                        <button
                          ref={(node) =>
                            setMappedRef(archiveButtonRefs, image.id, node)
                          }
                          type="button"
                          aria-label={`Remove ${image.altText} from gallery`}
                          disabled={mutationBlocked}
                          onClick={() => setPendingRemoval({ image, index })}
                        >
                          Remove from gallery
                        </button>
                      </div>
                    ) : null}
                  </div>
                </article>
              </li>
            ))}
          </ol>
        ) : null}
      </section>

      {replacement ? (
        <form
          className="stack-form nested-editor product-image-editor"
          onSubmit={saveReplacement}
          aria-busy={editBusy}
          aria-labelledby="product-image-editor-heading"
        >
          <h3 id="product-image-editor-heading">
            {replacement.mode === "replace" ? "Replace" : "Edit alt text for"}{" "}
            {replacement.image.altText}
          </h3>
          {replacement.mode === "replace" ? (
            <>
              <label>
                Replacement image
                <input
                  ref={replacementFileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={mutationBlocked}
                  onChange={(event) => {
                    const file = event.target.files[0] || null;
                    const fileError = file
                      ? sourceFileError(file, "Replacement")
                      : "";
                    if (fileError) {
                      setMutationError(fileError);
                      event.target.value = "";
                      requestFocus({ kind: "edit-field", field: "file" });
                      return;
                    }
                    setMutationError("");
                    setReplacement((current) => ({ ...current, file }));
                  }}
                />
              </label>
              <p className="field-hint">
                Leave this empty to update alt text only.
              </p>
            </>
          ) : null}
          <label>
            Replacement alt text
            <input
              ref={replacementAltRef}
              value={replacement.altText}
              required
              disabled={mutationBlocked}
              onChange={(event) =>
                setReplacement((current) => ({
                  ...current,
                  altText: event.target.value,
                }))
              }
            />
          </label>
          <div className="form-actions product-image-actions">
            <button
              ref={replacementSubmitRef}
              type="submit"
              disabled={mutationBlocked}
            >
              Save image changes
            </button>
            <button
              type="button"
              className="button-secondary"
              disabled={mutationBlocked}
              aria-label={`Cancel image changes for ${replacement.image.altText}`}
              onClick={() => {
                const imageId = replacement.image.id;
                setReplacement(null);
                requestFocus({ kind: "edit", imageId });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      <section
        className="archived-images"
        aria-labelledby="archived-product-images-heading"
        aria-busy={galleryBusy}
      >
        <h3 id="archived-product-images-heading">Archived images</h3>
        {archivedImages.length === 0 ? (
          <p>No archived product images.</p>
        ) : null}
        {archivedImages.length > 0 ? (
          <ul
            className="archived-list"
            aria-labelledby="archived-product-images-heading"
          >
            {archivedImages.map((image) => (
              <li key={image.id} className="archived-image-row">
                <span>{image.altText}</span>
                {product.status !== "archived" ? (
                  <button
                    ref={(node) =>
                      setMappedRef(restoreButtonRefs, image.id, node)
                    }
                    type="button"
                    aria-label={`Restore ${image.altText}`}
                    disabled={
                      activeImages.length >= MAX_IMAGES ||
                      mutationBlocked ||
                      Boolean(image.purgedAt)
                    }
                    onClick={() => restoreImage(image)}
                  >
                    Restore
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      {pendingRemoval ? (
        <ConfirmActionDialog
          title={`Remove ${pendingRemoval.image.altText} from the gallery?`}
          message="The image will disappear from the active gallery immediately. Its metadata and file are retained during the recovery window and can be restored where allowed."
          confirmLabel="Remove from gallery"
          danger
          onConfirm={() => {
            const pending = pendingRemoval;
            setPendingRemoval(null);
            void archiveImage(pending.image, pending.index);
          }}
          onCancel={() => setPendingRemoval(null)}
        />
      ) : null}
    </section>
  );
});

export default ProductImageManager;
