import {
  useCallback,
  useContext,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";

import { ToastContext } from "../hooks/useToast.js";
import {
  mutationErrorToast,
  refreshWarningToast,
  successToast,
} from "../utils/mutationFeedback.js";
import { isVersionConflict } from "../services/api.js";
import AdminIcon from "./AdminIcon.jsx";
import ConfirmActionDialog from "./ConfirmActionDialog.jsx";
import SortableHandle from "./SortableHandle.jsx";
import { MAX_IMAGES, sourceFileError } from "../utils/productImages.js";
import {
  archiveProductImage,
  productImageUrl,
  reorderProductImages,
  replaceProductImage,
  restoreProductImage,
  uploadProductImage,
} from "../services/catalogApi.js";

/* The cap and the file rules now live in utils/productImages.js, shared with
   the staged queue that collects images before a product exists. Two copies
   of "6" would have drifted the first time either changed. The value itself
   is unchanged. */

/* Verb phrases for the failure toast, written to read after "Couldn't". */
const MEDIA_ACTION_LABEL = {
  upload: "upload the image",
  archive: "archive the image",
  restore: "restore the image",
  reorder: "save the gallery order",
};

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
    onDone = null,
  },
  ref
) {
  /* Media feedback is raised from here because these operations persist
     immediately and the editor above has no way to know their outcome. The
     one exception is a version conflict, which is handed up through
     onConflict and toasted by the editor -- so this component must not also
     toast it, or the same conflict would arrive twice.

     announce:false throughout: the status region and the role="alert" below
     already speak every one of these sentences. */
  const toast = useContext(ToastContext);
  const showMediaToast = (options) =>
    toast?.showToast?.({
      key: `product:${product.id}:media`,
      announce: false,
      ...options,
    });
  const [images, setImages] = useState(() => sortImages(product.images ?? []));
  const [productVersion, setProductVersion] = useState(product.version);
  const [pendingFiles, setPendingFiles] = useState([]);
  const [replacement, setReplacement] = useState(null);
  const [pendingRemoval, setPendingRemoval] = useState(null);
  /* Presentation-only state for the redesigned modal: which tab is showing,
     and which card's overflow menu is open. Neither touches the gallery
     data, the mutations, or when they save. */
  const [activeTab, setActiveTab] = useState("active");
  const [openMenuId, setOpenMenuId] = useState(null);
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
  const actionButtonRefs = useRef(new Map());
  const menuWrapperRefs = useRef(new Map());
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
    if (activeTab === "archived") {
      return (
        archivedImages
          .map((image) => restoreButtonRefs.current.get(image.id))
          .find(Boolean) || fileInputRef.current
      );
    }
    return (
      activeImages
        .map((image) => actionButtonRefs.current.get(image.id))
        .find(Boolean) || fileInputRef.current
    );
  }, [activeImages, activeTab, archivedImages]);

  const resolveFocus = useCallback(
    (request) => {
      if (!request) return null;
      const imageId = request.imageId;
      if (request.kind === "refresh") return refreshButtonRef.current;
      if (request.kind === "stable") return firstStableGalleryAction();
      if (request.kind === "upload") {
        return actionButtonRefs.current.get(imageId) || fileInputRef.current;
      }
      if (request.kind === "edit") {
        return (
          actionButtonRefs.current.get(imageId) || firstStableGalleryAction()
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
          actionButtonRefs.current.get(imageId) ||
          firstStableGalleryAction()
        );
      }
      if (request.kind === "archive-complete") {
        const fallback = [
          ...(request.nextIds ?? []),
          ...(request.previousIds ?? []),
        ]
          .map((id) => actionButtonRefs.current.get(id))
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
            actionButtonRefs.current.get(imageId) ||
            firstStableGalleryAction()
          );
        }
        if (request.action === "restore") {
          return (
            restoreButtonRefs.current.get(imageId) ||
            actionButtonRefs.current.get(imageId) ||
            firstStableGalleryAction()
          );
        }
        if (request.action === "replace") {
          return (
            replaceButtonRefs.current.get(imageId) ||
            actionButtonRefs.current.get(imageId) ||
            firstStableGalleryAction()
          );
        }
        if (request.action === "edit-alt") {
          return (
            actionButtonRefs.current.get(imageId) || firstStableGalleryAction()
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

  useEffect(() => {
    if (!openMenuId) return undefined;
    const focusFrame = window.requestAnimationFrame(() => {
        menuWrapperRefs.current
          .get(openMenuId)
          ?.querySelector('[role="menuitem"]:not(:disabled)')
          ?.focus();
      }),
      closeFromOutside = (event) => {
        if (!menuWrapperRefs.current.get(openMenuId)?.contains(event.target))
          setOpenMenuId(null);
      };
    document.addEventListener("pointerdown", closeFromOutside);
    document.addEventListener("focusin", closeFromOutside);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("pointerdown", closeFromOutside);
      document.removeEventListener("focusin", closeFromOutside);
    };
  }, [openMenuId]);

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
      /* Handed up rather than toasted here: the editor owns conflict
         recovery, and toasting from both layers would double the message. */
      onConflict?.(error, origin);
      return;
    }
    setMutationError(
      error?.message || "The image change could not be completed."
    );
    const action =
      MEDIA_ACTION_LABEL[origin?.action] ?? "save the image change";
    if (isAmbiguousFailure(error)) {
      setVerificationNeeded(true);
      /* Ambiguous, not failed: the write may have landed. Saying it failed
         would invite a duplicate upload or a second archive. */
      showMediaToast({
        tone: "warning",
        message: `Couldn't confirm whether the image change was saved. Refresh the gallery to check before trying again.`,
      });
      requestFocus({ kind: "refresh" });
    } else {
      showMediaToast(mutationErrorToast(action, error));
      requestFocus(validationFocus || origin);
    }
  }

  /* The single terminal point for a media operation that committed. The
     gallery reload is already part of every one of these flows, so the toast
     waits for it: a plain success over a gallery that failed to refresh
     would point at thumbnails that no longer match the server. */
  async function refreshAfterSuccess(
    focusRequest,
    durableSuccessMessage = "",
    outcome = durableSuccessMessage
  ) {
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
      if (outcome) showMediaToast(successToast(outcome));
      return true;
    } catch (error) {
      if (durableSuccessMessage) setSuccessMessage(durableSuccessMessage);
      if (outcome) showMediaToast(refreshWarningToast(outcome));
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

  function chooseFiles(files) {
    const selectedFiles = [...files].slice(0, remainingCapacity);
    const invalidFile = selectedFiles.find((file) => sourceFileError(file));
    if (invalidFile) {
      setMutationError(sourceFileError(invalidFile));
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
  }

  function handleMenuKeyDown(event, imageId) {
    const items = Array.from(
        event.currentTarget.querySelectorAll('[role="menuitem"]:not(:disabled)')
      ),
      currentIndex = items.indexOf(document.activeElement);
    let nextIndex = null;
    if (event.key === "ArrowDown")
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    else if (event.key === "ArrowUp")
      nextIndex =
        currentIndex < 0
          ? items.length - 1
          : (currentIndex - 1 + items.length) % items.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = items.length - 1;
    else if (event.key === "Escape") {
      event.preventDefault();
      closeImageMenu(imageId);
      return;
    }
    if (nextIndex === null || !items.length) return;
    event.preventDefault();
    items[nextIndex].focus();
  }

  function closeImageMenu(imageId) {
    setOpenMenuId(null);
    actionButtonRefs.current.get(imageId)?.focus();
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
        const partial = `${uploadedCount} of ${batch.length} images uploaded successfully. The remaining files are ready to retry.`;
        setSuccessMessage(partial);
        /* Shares the media key, so it replaces the flat failure toast
           reportMutationError is about to raise: part of the batch did
           commit, and an error card alone would hide that. */
        showMediaToast({ tone: "warning", message: partial });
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
      await refreshAfterSuccess(
        { kind: "edit", imageId: result.image.id },
        "",
        replacement.file ? "Image replaced." : "Image alt text updated."
      );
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
      setActiveTab("archived");
      setSuccessMessage(
        imageSummary(nextActive, "Image archived successfully.", index === 0)
      );
      await refreshAfterSuccess(
        { kind: "archive-complete", imageId: image.id, nextIds, previousIds },
        "",
        "Image archived."
      );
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
      setActiveTab("active");
      setSuccessMessage(
        imageSummary(nextActive, "Image restored successfully.")
      );
      await refreshAfterSuccess(
        { kind: "edit", imageId: image.id },
        "",
        "Image restored."
      );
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
      await refreshAfterSuccess(
        { kind: "reorder", imageId: movedImage.id, direction },
        "",
        "Gallery order updated."
      );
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
      className="product-images-panel"
      aria-labelledby="product-images-heading"
      aria-describedby="product-images-count"
    >
      {/* AdminModal already renders the visible "Manage product media"
          title, so this heading carries the region's accessible name only.
          Keeping it (rather than deleting it with the old heading block)
          preserves the labelling every assistive-technology path and test
          relies on, while the visible hierarchy comes from the tabs. */}
      <h2 id="product-images-heading" className="visually-hidden">
        Product images
      </h2>
      <div className="media-modal-toolbar">
        <div className="media-modal-tabs" role="tablist" aria-label="Media">
          <button
            type="button"
            role="tab"
            className="media-modal-tab"
            aria-selected={activeTab === "active"}
            onClick={() => {
              setActiveTab("active");
              setOpenMenuId(null);
            }}
          >
            Product images
          </button>
          <button
            type="button"
            role="tab"
            className="media-modal-tab"
            aria-selected={activeTab === "archived"}
            onClick={() => {
              setActiveTab("archived");
              setOpenMenuId(null);
            }}
          >
            Archived images
            {archivedImages.length ? ` (${archivedImages.length})` : ""}
          </button>
        </div>
      </div>
      <p className="media-modal-hint">
        Edits, replacements, removals and restores save immediately. Gallery
        order saves with the product.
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

      {product.status !== "archived" && activeTab === "active" ? (
        <form
          className="stack-form product-image-upload"
          onSubmit={uploadPending}
          aria-busy={uploadBusy}
        >
          <label
            className="media-upload-dropzone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (remainingCapacity > 0 && !mutationBlocked)
                chooseFiles(event.dataTransfer.files);
            }}
          >
            <strong>Drop images here or click to select</strong>
            <span>JPEG, PNG, or WebP · 3 MB maximum per image</span>
            <input
              ref={fileInputRef}
              className="visually-hidden"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(event) => {
                chooseFiles(event.target.files);
                event.target.value = "";
              }}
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
        className="media-modal-section"
        hidden={activeTab !== "active"}
        aria-labelledby="active-product-images-heading"
        aria-busy={galleryBusy}
      >
        {/* The heading is kept for the region's accessible name but is no
            longer a visible band across the modal: the tab already says
            which set of images this is, and "Active gallery order" spelled
            out above a grid that plainly shows the order was the single
            largest piece of the old clutter. */}
        <h3 id="active-product-images-heading" className="visually-hidden">
          Active gallery order
        </h3>
        {activeImages.length === 0 ? (
          <p className="media-modal-empty">No images yet.</p>
        ) : null}
        {activeImages.length > 0 ? (
          <ol
            className="media-modal-grid"
            aria-labelledby="active-product-images-heading"
            aria-describedby="product-images-count"
          >
            {activeImages.map((image, index) => (
              <li
                key={image.id}
                className={`media-modal-card${index === 0 ? " is-primary" : ""}`}
                data-sort-list="product-images"
                data-sort-id={image.id}
                data-index={index}
              >
                <article
                  aria-label={`Gallery image ${index + 1}: ${image.altText}`}
                >
                  <figure>
                    <img
                      src={productImageUrl(image.id, "main", image.version)}
                      alt={image.altText}
                    />
                  </figure>
                  {product.status !== "archived" ? (
                    <div className="media-modal-card-overlay">
                      {/* Top-left: the primary badge, plus the reorder
                          control. The reference shows the badge in place of
                          the handle on the first card, but dropping the
                          handle there would leave the primary image the one
                          image that cannot be moved, so both are shown and
                          the badge simply leads. The handle is still
                          SortableHandle: Space-to-lift, arrow keys and the
                          live announcements are untouched. */}
                      <span className="media-modal-overlay-button-group">
                        {index === 0 ? (
                          <span className="media-modal-primary-badge">
                            Primary
                          </span>
                        ) : null}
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
                            surface
                            onMove={moveImage}
                          />
                        ) : (
                          <span className="media-modal-overlay-button-group">
                            <button
                              ref={(node) =>
                                setMappedRef(
                                  moveButtonRefs,
                                  `${image.id}:-1`,
                                  node
                                )
                              }
                              type="button"
                              className="media-modal-overlay-button"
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
                              className="media-modal-overlay-button"
                              aria-label={`Move ${image.altText} down`}
                              disabled={
                                index === activeImages.length - 1 ||
                                mutationBlocked
                              }
                              onClick={() => moveImageImmediately(index, 1)}
                            >
                              ↓
                            </button>
                          </span>
                        )}
                      </span>
                      {/* Top-right: one overflow menu carrying the four
                          actions that used to be four full-width buttons
                          stacked under every thumbnail. Same handlers, same
                          aria-labels, same immediate-save behaviour. */}
                      <span
                        className="media-modal-menu-wrap"
                        ref={(node) =>
                          setMappedRef(menuWrapperRefs, image.id, node)
                        }
                      >
                        <button
                          ref={(node) =>
                            setMappedRef(actionButtonRefs, image.id, node)
                          }
                          type="button"
                          className="media-modal-overlay-button"
                          aria-haspopup="menu"
                          aria-expanded={openMenuId === image.id}
                          aria-label={`Actions for ${image.altText}`}
                          disabled={mutationBlocked}
                          onClick={() =>
                            setOpenMenuId((current) =>
                              current === image.id ? null : image.id
                            )
                          }
                        >
                          <AdminIcon name="more-vertical" />
                        </button>
                        {openMenuId === image.id ? (
                          <div
                            className="media-modal-menu"
                            role="menu"
                            onKeyDown={(event) =>
                              handleMenuKeyDown(event, image.id)
                            }
                          >
                            {index !== 0 ? (
                              <button
                                type="button"
                                role="menuitem"
                                disabled={mutationBlocked}
                                aria-label={`Set ${image.altText} as the primary image`}
                                onClick={() => {
                                  closeImageMenu(image.id);
                                  moveImage(index, 0);
                                }}
                              >
                                Set as primary
                              </button>
                            ) : null}
                            <button
                              ref={(node) =>
                                setMappedRef(editButtonRefs, image.id, node)
                              }
                              type="button"
                              role="menuitem"
                              disabled={mutationBlocked}
                              aria-label={`Edit alt text for ${image.altText}`}
                              onClick={() => {
                                closeImageMenu(image.id);
                                openEditor(image, "edit");
                              }}
                            >
                              Edit alt text
                            </button>
                            <button
                              ref={(node) =>
                                setMappedRef(replaceButtonRefs, image.id, node)
                              }
                              type="button"
                              role="menuitem"
                              disabled={mutationBlocked}
                              aria-label={`Replace ${image.altText}`}
                              onClick={() => {
                                closeImageMenu(image.id);
                                openEditor(image, "replace");
                              }}
                            >
                              Replace
                            </button>
                            <button
                              ref={(node) =>
                                setMappedRef(archiveButtonRefs, image.id, node)
                              }
                              type="button"
                              role="menuitem"
                              className="danger-item"
                              aria-label={`Remove ${image.altText} from gallery`}
                              disabled={mutationBlocked}
                              onClick={() => {
                                closeImageMenu(image.id);
                                setPendingRemoval({ image, index });
                              }}
                            >
                              Remove from gallery
                            </button>
                          </div>
                        ) : null}
                      </span>
                    </div>
                  ) : null}
                  <p className="media-modal-card-alt">{image.altText}</p>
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

      {/* The recovery path, now its own tab rather than a <details> wedged
          under the gallery. Same list, same Restore action and the same
          guards on it. */}
      <section
        className="archived-images media-modal-section"
        hidden={activeTab !== "archived"}
        aria-labelledby="archived-product-images-heading"
        aria-busy={galleryBusy}
      >
        <h3 id="archived-product-images-heading" className="visually-hidden">
          Archived images
        </h3>
        {archivedImages.length === 0 ? (
          <p className="media-modal-empty">No archived images.</p>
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
                    className="secondary"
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
      {/* The footer count. It carries the exact capacity sentence rather
          than a bare total because #product-images-count is the gallery's
          aria-describedby target: the merchant hears how many images there
          are AND how many more are allowed. */}
      <div className="media-modal-footer">
        <p id="product-images-count" className="media-modal-count">
          {activeTab === "archived"
            ? `${archivedImages.length} archived image${archivedImages.length === 1 ? "" : "s"}`
            : `${activeImages.length} of ${MAX_IMAGES} active images. Maximum ${MAX_IMAGES}.`}
        </p>
        {onDone ? (
          <button type="button" disabled={mutationBlocked} onClick={onDone}>
            Done
          </button>
        ) : null}
      </div>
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
