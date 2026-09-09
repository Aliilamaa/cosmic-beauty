import { useContext, useEffect, useRef, useState } from "react";
import {
  Link,
  UNSAFE_DataRouterContext,
  useBeforeUnload,
  useBlocker,
  useNavigate,
  useParams,
} from "react-router-dom";
import AdminDrawer from "../components/AdminDrawer.jsx";
import AdminModal from "../components/AdminModal.jsx";
import AdminIcon from "../components/AdminIcon.jsx";
import CatalogStatusBadge from "../components/CatalogStatusBadge.jsx";
import CompleteLookEditor from "../components/CompleteLookEditor.jsx";
import ConfirmActionDialog from "../components/ConfirmActionDialog.jsx";
import CurrencyInput from "../components/CurrencyInput.jsx";
import ProductBasicsForm from "../components/ProductBasicsForm.jsx";
import ProductImageManager from "../components/ProductImageManager.jsx";
import ProductOptionsEditor from "../components/ProductOptionsEditor.jsx";
import ProductSetEditor from "../components/ProductSetEditor.jsx";
import ProductThumbnail from "../components/ProductThumbnail.jsx";
import ProductVariantEditor from "../components/ProductVariantEditor.jsx";
import StagedImageQueue from "../components/StagedImageQueue.jsx";
import {
  FAILED,
  UPLOADED,
  UPLOADING,
  createStagedImage,
  failedEntries,
  hasUnsavedStagedWork,
  markEntry,
  partialUploadMessage,
  pruneUploaded,
  remainingCapacity,
  revokePreview,
} from "../utils/stagedImages.js";
import {
  createProduct,
  deleteProductOptionType,
  deleteProductOptionValue,
  deleteProduct,
  deleteProductVariant,
  getProduct,
  getProductActivationIssues,
  listBrands,
  listCategories,
  removeAllProductVariants,
  saveCompleteLook,
  saveConfiguration,
  saveQuickFacts,
  saveSetConfiguration,
  transitionProduct,
  updateProduct,
  uploadProductImage,
  updateProductVariant,
} from "../services/catalogApi.js";
import { emptyProduct } from "../utils/catalogForm.js";
import { isVersionConflict } from "../services/api.js";
import { AuthContext } from "../hooks/useAuth.js";
import { useRealtime } from "../hooks/useRealtime.js";
import { ToastContext } from "../hooks/useToast.js";
import { mutationErrorToast } from "../utils/mutationFeedback.js";

function configurationVariantPayload(variant) {
  const { version } = variant,
    payload = { ...variant };
  delete payload.version;
  delete payload.calculatedRegularPriceCents;
  return Number.isInteger(version) && version > 0
    ? { ...payload, version }
    : payload;
}

function variantEditablePayload(variant) {
  return {
    id: variant.id,
    sku: variant.sku,
    regularPriceCents: variant.regularPriceCents,
    salePriceCents: variant.salePriceCents,
    lowStockThreshold: variant.lowStockThreshold,
    galleryImageId: variant.galleryImageId,
    isDefault: variant.isDefault,
    isActive: variant.isActive,
    isRegularPriceOverridden: variant.isRegularPriceOverridden,
    optionValueIds: variant.optionValueIds,
  };
}

function configurationPayload(
  product,
  optionTypes,
  variants,
  stockAllocations
) {
  return {
    optionTypes: optionTypes
      .map((type, displayOrder) => ({
        ...type,
        displayOrder,
        values: type.values
          .map((value, valueOrder) => ({
            ...value,
            priceAdjustmentCents:
              value.priceAdjustmentCents === "" ||
              value.priceAdjustmentCents === null
                ? 0
                : value.priceAdjustmentCents,
            displayOrder: valueOrder,
          }))
          .filter((value) => value.isActive !== false),
      }))
      .filter((type) => type.isActive !== false),
    variants: variants
      .filter((variant) => variant.isActive !== false)
      .map(configurationVariantPayload),
    ...(product.sellableMode === "simple" &&
    product.variants.length === 0 &&
    variants.some((variant) => variant.isActive !== false)
      ? {
          stockAllocations: variants
            .filter((variant) => variant.isActive !== false)
            .map((variant) => ({
              variantId: variant.id,
              quantity: Number(stockAllocations[variant.id] ?? 0),
            })),
        }
      : {}),
  };
}

function formFromProduct(product) {
  return {
    name: product.name,
    brandId: product.brandId || "",
    categoryId: product.categoryId || "",
    description: product.description || "",
    ingredients: product.ingredients || "",
    howToUse: product.howToUse || "",
    warnings: product.warnings || "",
    basePriceCents: product.basePriceCents ?? null,
    sellableMode: product.variants?.length ? "configurable" : "simple",
    setType: product.setType ?? "none",
    simpleSku: product.simpleSku ?? "",
    simpleSalePriceCents: product.simpleSalePriceCents ?? null,
    simpleLowStockThreshold: product.simpleLowStockThreshold ?? null,
    customSetPricing: product.customSetPricing ?? {
      mode: "automatic",
      discountBasisPoints: null,
      manualPriceCents: null,
    },
    isFeatured: product.isFeatured,
  };
}

function basicsPayload(form) {
  const payload = { ...form };
  delete payload.setType;
  delete payload.customSetPricing;
  return payload;
}

function setConfigurationPayload(form, groups) {
  if (
    form.setType === "custom" &&
    groups.length &&
    groups.every((group) => group.legacyFixed && group.choices.length === 1)
  )
    return {
      setType: "custom",
      components: groups.map((group) => ({
        sku: group.choices[0].sku,
        requiredQuantity: group.requiredQuantity,
      })),
    };
  return {
    setType: form.setType ?? "none",
    groups:
      form.setType === "custom"
        ? groups.map((group) => ({
            id: group.id,
            name: group.name,
            requiredQuantity: group.requiredQuantity,
            choices: group.choices.map(({ sku }) => ({ sku })),
          }))
        : [],
    pricing: form.setType === "custom" ? form.customSetPricing : null,
  };
}

function mergeRetainedOptions(localTypes, latestTypes) {
  const latestById = new Map(latestTypes.map((type) => [type.id, type]));
  const merged = localTypes.map((localType) => {
    const latestType = latestById.get(localType.id);
    if (!latestType) return localType;
    const localValueIds = new Set(localType.values.map((value) => value.id));
    return {
      ...localType,
      values: [
        ...localType.values,
        ...latestType.values.filter((value) => !localValueIds.has(value.id)),
      ],
    };
  });
  const localTypeIds = new Set(localTypes.map((type) => type.id));
  return [
    ...merged,
    ...latestTypes.filter((type) => !localTypeIds.has(type.id)),
  ];
}

function mergeRetainedVariants(localVariants, latestVariants) {
  const latestById = new Map(
    latestVariants.map((variant) => [variant.id, variant])
  );
  const merged = localVariants.map((localVariant) => {
    const latest = latestById.get(localVariant.id);
    return latest
      ? {
          ...localVariant,
          version: latest.version,
          hasInventoryHistory: latest.hasInventoryHistory,
          onHandQuantity: latest.onHandQuantity,
          reservedQuantity: latest.reservedQuantity,
          availableQuantity: latest.availableQuantity,
        }
      : localVariant;
  });
  const localIds = new Set(localVariants.map((variant) => variant.id));
  return [
    ...merged,
    ...latestVariants.filter((variant) => !localIds.has(variant.id)),
  ];
}

function activationMessages(error) {
  const details = error.details;
  if (Array.isArray(details)) {
    return details.map((item) =>
      typeof item === "string" ? item : item.message || String(item)
    );
  }
  if (Array.isArray(details?.fields)) {
    return details.fields.map((item) =>
      typeof item === "string" ? item : item.message || String(item)
    );
  }
  if (details && typeof details === "object") {
    return Object.entries(details).flatMap(([field, messages]) =>
      (Array.isArray(messages) ? messages : [messages]).map(
        (message) => `${field}: ${message}`
      )
    );
  }
  return [error.message];
}

const snapshot = (value) => JSON.stringify(value);

function initializeQuickFacts(facts) {
  return facts.map((fact) => ({
    ...fact,
    clientId: fact.clientId || fact.id || crypto.randomUUID(),
  }));
}

function prepareQuickFacts(facts) {
  return facts.map((item, displayOrder) => {
    const output = { ...item };
    delete output.clientId;
    return { ...output, displayOrder };
  });
}

function DirtyRouteBlocker({ active, bypassRef }) {
  const blocker = useBlocker(() => active && !bypassRef.current);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("You have unsaved changes. Leave without saving?")) {
      bypassRef.current = true;
      blocker.proceed();
    } else blocker.reset();
  }, [blocker, bypassRef]);
  return null;
}

function UnsavedChangesGuard({ active, bypassRef }) {
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  useBeforeUnload(
    (event) => {
      if (!active || bypassRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    },
    { capture: true }
  );
  return dataRouter ? (
    <DirtyRouteBlocker active={active} bypassRef={bypassRef} />
  ) : null;
}

function ProductEditorActionMenu({
  product,
  user,
  basicsSaving,
  onLifecycle,
  onDelete,
}) {
  const [open, setOpen] = useState(false),
    wrapperRef = useRef(null),
    triggerRef = useRef(null),
    menuRef = useRef(null);
  const actions = [];

  if (product.status === "draft") {
    actions.push({
      key: "activate",
      label: "Activate",
      icon: "check-circle",
      tone: "is-positive",
      disabled: basicsSaving,
    });
  } else if (product.status === "active") {
    actions.push({
      key: "draft",
      label: "Return to Draft",
      icon: "transactions",
    });
  } else if (product.status === "archived") {
    actions.push({
      key: "restore",
      label: "Restore to Draft",
      icon: "transactions",
    });
  }

  if (product.status !== "archived") {
    actions.push({
      key: "archive",
      label: "Archive",
      icon: "inventory",
      tone: "is-warning",
    });
  }
  if (user?.role === "admin" && product.status !== "active") {
    actions.push({
      key: "delete",
      label: "Delete product",
      icon: "trash",
      tone: "is-danger",
    });
  }

  useEffect(() => {
    if (!open) return undefined;
    const focusFrame = window.requestAnimationFrame(() => {
      menuRef.current
        ?.querySelector('[role="menuitem"]:not(:disabled)')
        ?.focus();
    });
    const closeForOutsideInteraction = (event) => {
      if (!wrapperRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeForOutsideInteraction);
    document.addEventListener("focusin", closeForOutsideInteraction);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("pointerdown", closeForOutsideInteraction);
      document.removeEventListener("focusin", closeForOutsideInteraction);
    };
  }, [open]);

  function launch(action) {
    setOpen(false);
    // ConfirmActionDialog captures the currently focused opener. Put focus on
    // the persistent trigger before the selected menu item unmounts so Cancel
    // and Escape can return to a real control.
    triggerRef.current?.focus();
    if (action.key === "delete") onDelete();
    else onLifecycle(action.key);
  }

  function handleMenuKeyDown(event) {
    const items = Array.from(
        event.currentTarget.querySelectorAll('[role="menuitem"]:not(:disabled)')
      ),
      currentIndex = items.indexOf(document.activeElement);
    let nextIndex = null;

    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    } else if (event.key === "ArrowUp") {
      nextIndex =
        currentIndex < 0
          ? items.length - 1
          : (currentIndex - 1 + items.length) % items.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = items.length - 1;
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }

    if (nextIndex === null || !items.length) return;
    event.preventDefault();
    items[nextIndex].focus();
  }

  if (!actions.length) return null;

  return (
    <div className="product-editor-action-menu" ref={wrapperRef}>
      <button
        ref={triggerRef}
        type="button"
        className="product-editor-action-menu-trigger"
        aria-label="Product actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "product-editor-actions-menu" : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <AdminIcon name="more-vertical" />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id="product-editor-actions-menu"
          className="admin-menu product-editor-action-menu-panel"
          role="menu"
          aria-label="Product actions"
          onKeyDown={handleMenuKeyDown}
        >
          {actions.map((action, index) => (
            <div
              key={action.key}
              className="product-editor-action-menu-entry"
              role="none"
            >
              {action.key === "delete" && index > 0 ? (
                <span className="admin-menu-separator" role="separator" />
              ) : null}
              <button
                type="button"
                role="menuitem"
                className={action.tone ?? ""}
                disabled={action.disabled}
                onClick={() => launch(action)}
              >
                <AdminIcon name={action.icon} />
                <span>{action.label}</span>
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function AdminProductEditorPage({
  productId: productIdProp,
  mode = "route",
  onClose,
}) {
  const params = useParams(),
    id = productIdProp ?? params.id,
    isDrawer = mode === "drawer",
    isNew = id === "new",
    navigate = useNavigate(),
    auth = useContext(AuthContext),
    user = auth?.user,
    /* Read through the context rather than useToast() so this page still
       renders without a provider, matching the other Admin surfaces. */
    toast = useContext(ToastContext),
    { subscribe } = useRealtime(),
    [remoteUpdateNotice, setRemoteUpdateNotice] = useState(false),
    [product, setProduct] = useState(null),
    [form, setForm] = useState(emptyProduct),
    [categories, setCategories] = useState([]),
    [brands, setBrands] = useState([]),
    [optionTypes, setOptionTypes] = useState([]),
    [variants, setVariants] = useState([]),
    [quickFacts, setQuickFacts] = useState([]),
    [completeLook, setCompleteLook] = useState([]),
    [setComponents, setSetComponents] = useState([]),
    [imageOrderDirty, setImageOrderDirty] = useState(false),
    /* Images chosen before they can be uploaded.

       This lives on the page, not inside ProductImageManager, and that is
       the whole trick: creating a product navigates /new -> /:id, which
       remounts the manager (it is keyed on product.id). State held in the
       manager would die exactly when the product came into existence,
       taking the merchant's files with it. Held here it simply persists. */
    [stagedImages, setStagedImages] = useState([]),
    [error, setError] = useState(""),
    [errorDetails, setErrorDetails] = useState(null),
    [activationErrors, setActivationErrors] = useState([]),
    [conflict, setConflict] = useState(false),
    [conflictOrigin, setConflictOrigin] = useState(null),
    [conflictReloadFocusRequest, setConflictReloadFocusRequest] =
      useState(null),
    [productImageFocusRequest, setProductImageFocusRequest] = useState(null),
    [productImageAnnouncement, setProductImageAnnouncement] = useState(null),
    [message, setMessage] = useState(""),
    [messageTone, setMessageTone] = useState("success"),
    [pendingAction, setPendingAction] = useState(null),
    [pendingDelete, setPendingDelete] = useState(null),
    [stockAllocations, setStockAllocations] = useState({}),
    [removeAllForm, setRemoveAllForm] = useState({
      productSku: "",
      productSalePriceCents: null,
      productLowStockThreshold: null,
    }),
    [basicsSaving, setBasicsSaving] = useState(false),
    [baselines, setBaselines] = useState({
      basics: snapshot(basicsPayload(emptyProduct)),
      facts: snapshot([]),
      configuration: snapshot({ optionTypes: [], variants: [] }),
      activeVariants: snapshot([]),
      completeLook: snapshot([]),
      setConfiguration: snapshot({
        setType: "none",
        groups: [],
        pricing: null,
      }),
    }),
    [editorRevision, setEditorRevision] = useState(0),
    [initialLoading, setInitialLoading] = useState(!isNew),
    [initialLoadRevision, setInitialLoadRevision] = useState(0),
    [showBackToTop, setShowBackToTop] = useState(false),
    [mediaModalOpen, setMediaModalOpen] = useState(false),
    [optionsModalOpen, setOptionsModalOpen] = useState(false),
    [variantsModalOpen, setVariantsModalOpen] = useState(false),
    completeLookEditorRef = useRef(null),
    productImageManagerRef = useRef(null),
    conflictReloadButtonRef = useRef(null),
    conflictReloadTokenRef = useRef(0),
    productImageFocusTokenRef = useRef(0),
    productImageAnnouncementTokenRef = useRef(0);
  const bypassNavigationRef = useRef(false);

  function applyProduct(data, preserveEdits = false) {
    setProduct(data);
    if (preserveEdits) {
      setOptionTypes((current) =>
        mergeRetainedOptions(current, data.optionTypes)
      );
      setVariants((current) => mergeRetainedVariants(current, data.variants));
    } else {
      const nextForm = formFromProduct(data),
        nextFacts = initializeQuickFacts(data.quickFacts),
        nextLook = data.completeLook,
        nextSetComponents =
          data.customSetGroups ??
          (data.setComponents ?? []).map((component, index) => ({
            id: crypto.randomUUID(),
            name: `Included item ${index + 1}`,
            requiredQuantity: component.requiredQuantity,
            legacyFixed: true,
            choices: [
              {
                ...component,
                effectivePriceCents:
                  component.salePriceCents ?? component.regularPriceCents,
              },
            ],
          }));
      setForm(nextForm);
      setOptionTypes(data.optionTypes);
      setVariants(data.variants);
      setQuickFacts(nextFacts);
      setCompleteLook(nextLook);
      setSetComponents(nextSetComponents);
      setImageOrderDirty(false);
      setStockAllocations({});
      setRemoveAllForm({
        productSku: data.simpleSku ?? "",
        productSalePriceCents: data.simpleSalePriceCents ?? null,
        productLowStockThreshold: data.simpleLowStockThreshold ?? null,
      });
      setBaselines({
        basics: snapshot(basicsPayload(nextForm)),
        facts: snapshot(prepareQuickFacts(nextFacts)),
        configuration: snapshot(
          configurationPayload(data, data.optionTypes, data.variants, {})
        ),
        activeVariants: snapshot(data.variants.map(variantEditablePayload)),
        completeLook: snapshot(nextLook.map((item) => item.id)),
        setConfiguration: snapshot(
          setConfigurationPayload(nextForm, nextSetComponents)
        ),
      });
      setEditorRevision((current) => current + 1);
    }
  }

  function invalidateConflictReloadFocus() {
    conflictReloadTokenRef.current += 1;
    setConflictReloadFocusRequest(null);
  }

  function invalidateProductImageFocus() {
    productImageFocusTokenRef.current += 1;
    setProductImageFocusRequest(null);
  }

  async function load({
    preserveEdits = false,
    keepConflict = false,
    conflictReloadToken = null,
    imageSuccessMessage = "",
  } = {}) {
    if (conflictReloadToken === null) invalidateConflictReloadFocus();
    invalidateProductImageFocus();
    if (!imageSuccessMessage) setProductImageAnnouncement(null);
    const [categoryData, brandData] = await Promise.all([
      listCategories(),
      listBrands(),
    ]);
    setCategories(categoryData.categories);
    setBrands(brandData.brands);
    if (!isNew) {
      const productData = await getProduct(id);
      if (imageSuccessMessage) {
        const token = productImageAnnouncementTokenRef.current + 1;
        productImageAnnouncementTokenRef.current = token;
        setProductImageAnnouncement({ token, message: imageSuccessMessage });
      }
      applyProduct(productData.product, preserveEdits);
    }
    if (!keepConflict) {
      setConflict(false);
      setConflictOrigin(null);
      setError("");
      setErrorDetails(null);
    }
  }

  useEffect(() => {
    let active = true;
    void Promise.all([
      listCategories(),
      listBrands(),
      ...(isNew ? [] : [getProduct(id)]),
    ]).then(
      (results) => {
        if (!active) return;
        setCategories(results[0].categories);
        setBrands(results[1].brands);
        if (!isNew) {
          applyProduct(results[2].product);
        }
        setInitialLoading(false);
      },
      (requestError) => {
        if (!active) return;
        setError(requestError.message);
        setInitialLoading(false);
      }
    );
    return () => {
      active = false;
    };
  }, [id, isNew, initialLoadRevision]);

  // A push for THIS product never overwrites the open form -- Gate 2 left
  // this page unwired for exactly that reason. Instead it raises a small
  // notice; reloadPreservingEdits() (used below) is the one, already-tested
  // path that reloads a product without discarding unsaved edits, so this
  // reuses it rather than adding a second merge strategy.
  useEffect(() => {
    if (isNew) return undefined;
    return subscribe("product.updated", (event) => {
      if (event.entityId === id) setRemoteUpdateNotice(true);
    });
  }, [subscribe, id, isNew]);

  useEffect(() => {
    const updateVisibility = () => setShowBackToTop(window.scrollY > 480);
    updateVisibility();
    window.addEventListener("scroll", updateVisibility, { passive: true });
    return () => window.removeEventListener("scroll", updateVisibility);
  }, []);

  useEffect(() => {
    const request = conflictReloadFocusRequest;
    if (!request || request.token !== conflictReloadTokenRef.current) return;
    if (request.target === "complete-look-save") {
      completeLookEditorRef.current?.focusSave();
    } else if (request.target === "image-control") {
      productImageManagerRef.current?.focusImageControl(request.focusRequest);
    } else {
      conflictReloadButtonRef.current?.focus();
    }
  }, [conflictReloadFocusRequest]);

  useEffect(() => {
    const request = productImageFocusRequest;
    if (!request || request.token !== productImageFocusTokenRef.current) return;
    productImageManagerRef.current?.focusImageControl(request.focusRequest);
  }, [productImageFocusRequest]);

  async function reloadProductImages(options = {}) {
    await load({ preserveEdits: true, ...options });
    if (options.imageFocusRequest) {
      const token = productImageFocusTokenRef.current + 1;
      productImageFocusTokenRef.current = token;
      setProductImageFocusRequest({
        token,
        focusRequest: options.imageFocusRequest,
      });
    }
  }

  /* The editor's status region already speaks every `message` below, so
     each toast here is announce:false -- the same sentence, made glanceable
     rather than said twice.

     Every toast this page raises uses the save key, so the several stages of
     one Save (a failed section, then the partial-save summary) collapse into
     the single card that describes where the save actually ended up, instead
     of stacking a contradictory pair. */
  const toastKey = `product:${id}:feedback`;
  const showToast = (options) =>
    toast?.showToast?.({ key: toastKey, announce: false, ...options });

  /* One place to set the status message and its toast, so the two can never
     disagree about what happened. */
  function report(tone, text) {
    setMessageTone(tone === "success" ? "success" : "warning");
    setMessage(text);
    showToast({ tone, message: text });
  }

  function handleError(
    requestError,
    activation = false,
    origin = null,
    action = "save the product"
  ) {
    const versionConflict = isVersionConflict(requestError);
    setError(requestError.message);
    setErrorDetails(requestError.details);
    setConflict(versionConflict);
    setConflictOrigin(versionConflict ? origin : null);
    if (!versionConflict || origin !== "complete-look") {
      invalidateConflictReloadFocus();
    }
    const activationIssues = activation
      ? activationMessages(requestError)
      : [];
    if (activation) setActivationErrors(activationIssues);
    const firstIssue = requestError.details?.fields?.[0];
    if (firstIssue) {
      const key = `${firstIssue.entity || "product"}:${firstIssue.entityId || ""}:${firstIssue.field}`;
      window.setTimeout(() => {
        const target = document.querySelector(`[data-error-key="${key}"]`);
        target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
        target?.focus?.();
      }, 0);
    }
    /* The summary toast for a failed mutation. It is deliberately only a
       summary: the activation list, the field errors, the scroll-into-view
       and the focus move above are untouched and remain the thing that says
       *which* field is wrong. */
    if (activationIssues.length) {
      showToast({
        tone: "warning",
        message: "Couldn't activate product. Complete the required fields.",
      });
    } else if (versionConflict) {
      showToast({
        tone: "warning",
        message: `Couldn't ${action}. Someone else changed this product first — reload the latest version and try again.`,
      });
    } else if (firstIssue) {
      showToast({
        tone: "warning",
        message: `Couldn't ${action}. Check the highlighted fields.`,
      });
    } else {
      showToast(mutationErrorToast(action, requestError));
    }
  }

  const activeImageCount = (product?.images ?? []).filter(
    (image) => !image.archivedAt
  ).length;
  const stagedRemaining = remainingCapacity(activeImageCount, stagedImages);

  /* Previews are object URLs, and the browser holds the blob until they are
     revoked. Removing an entry and finishing an upload both revoke as they
     go; this covers the last case -- leaving the page with files still in
     the queue. The ref keeps the effect out of the render loop, so it runs
     on unmount only rather than on every queue change. */
  const stagedImagesRef = useRef(stagedImages);
  stagedImagesRef.current = stagedImages;
  useEffect(
    () => () => {
      for (const entry of stagedImagesRef.current) revokePreview(entry);
    },
    []
  );

  function pickStagedImages(files) {
    if (!files.length) return;
    setStagedImages((current) => {
      /* The cap is the product's real one (6) and staged files count toward
         it, so the merchant is stopped here rather than after the product
         has already been created. */
      const room = remainingCapacity(activeImageCount, current);
      const accepted = files.slice(0, room).map(createStagedImage);
      /* Anything past the cap is refused outright -- and its preview is
         never created, so there is nothing to revoke. */
      return [...current, ...accepted];
    });
  }

  function changeStagedAltText(clientId, altText) {
    setStagedImages((current) => markEntry(current, clientId, { altText }));
  }

  function removeStagedImage(clientId) {
    setStagedImages((current) => {
      const entry = current.find((item) => item.clientId === clientId);
      if (entry) revokePreview(entry);
      return current.filter((item) => item.clientId !== clientId);
    });
  }

  /**
   * Sends staged files to a product that now exists.
   *
   * Sequential on purpose: each upload returns the next expectedVersion, so
   * they cannot be parallelised without losing the optimistic-concurrency
   * chain. Every entry is marked in place -- an entry is removed only once
   * the server has confirmed it, which is what keeps a failed file on screen
   * and retryable instead of silently gone.
   */
  async function flushStagedImages(productId, startVersion, only = null) {
    const queue = stagedImages.filter(
      (entry) =>
        entry.state !== UPLOADED &&
        (!only || only.includes(entry.clientId)) &&
        /* Not `!entry.error`: an entry that failed *uploading* carries an
           error and is precisely what we are here to send again. Only a
           file that failed validation is permanently unsendable. */
        !entry.permanent
    );
    let version = startVersion;
    let uploaded = 0;
    let failed = 0;
    for (const entry of queue) {
      setStagedImages((current) =>
        markEntry(current, entry.clientId, { state: UPLOADING, error: "" })
      );
      try {
        const result = await uploadProductImage(productId, {
          file: entry.file,
          altText: entry.altText,
          expectedVersion: version,
        });
        version = result.productVersion;
        uploaded += 1;
        setStagedImages((current) =>
          markEntry(current, entry.clientId, { state: UPLOADED, error: "" })
        );
      } catch (uploadError) {
        failed += 1;
        /* Stays in the queue, carrying its reason, ready to retry. */
        setStagedImages((current) =>
          markEntry(current, entry.clientId, {
            state: FAILED,
            error: uploadError.message || "Upload failed.",
          })
        );
      }
    }
    /* Only confirmed successes leave. */
    setStagedImages((current) => pruneUploaded(current));
    return { uploaded, failed, version };
  }

  /**
   * Retry never re-creates the product: by the time anything can fail this
   * way the product exists, so this uploads against the id we already have.
   */
  async function retryStagedImages(clientIds) {
    if (!product || basicsSaving) return;
    const retryable = clientIds.filter((clientId) => {
      const entry = stagedImages.find((item) => item.clientId === clientId);
      return entry && !entry.permanent;
    });
    /* A file rejected for type or size can never succeed; leave its reason
       on screen rather than pretending a retry might help. */
    if (!retryable.length) return;
    setBasicsSaving(true);
    setStagedImages((current) =>
      retryable.reduce(
        (list, clientId) => markEntry(list, clientId, { error: "" }),
        current
      )
    );
    try {
      const result = await flushStagedImages(
        product.id,
        Number(product.version),
        retryable
      );
      setProduct((current) => ({ ...current, version: result.version }));
      if (result.failed) {
        report(
          "warning",
          partialUploadMessage(result.uploaded, result.failed, false)
        );
      } else {
        report(
          "success",
          result.uploaded === 1
            ? "Image uploaded."
            : `${result.uploaded} images uploaded.`
        );
      }
      await load();
    } finally {
      setBasicsSaving(false);
    }
  }

  async function basics(event) {
    event.preventDefault();
    if (basicsSaving) return;
    setBasicsSaving(true);
    invalidateConflictReloadFocus();
    setMessage("");
    setError("");
    setErrorDetails(null);
    setConflict(false);
    setConflictOrigin(null);
    let savedSections = 0;
    let workingVersion = Number(product?.version);
    let workingVariants = [...variants];
    const workingBaselines = { ...baselines };
    try {
      if (isNew) {
        /* Create first. If this throws we fall to the catch with nothing
           created and, critically, the staged queue untouched -- the
           merchant's files are still on screen to try again with. */
        const created = (await createProduct(form)).product;
        /* From here the Draft exists and is never rolled back, whatever the
           uploads do. */
        const result = await flushStagedImages(
          created.id,
          Number(created.version)
        );
        bypassNavigationRef.current = true;
        navigate(`/admin/products/${created.id}`, { replace: true });
        if (result.failed) {
          /* Deliberately not a success message: some of what the merchant
             asked for did not happen, and saying otherwise would lose their
             files in a green banner. */
          report(
            "warning",
            partialUploadMessage(result.uploaded, result.failed, true)
          );
        } else if (result.uploaded) {
          report(
            "success",
            result.uploaded === 1
              ? "Draft created and 1 image uploaded."
              : `Draft created and ${result.uploaded} images uploaded.`
          );
        } else {
          /* Create with no staged images had no terminal feedback at all --
             the navigation to the new Draft was the only signal. */
          report("success", "Draft created.");
        }
        return;
      }
      const basicFields = basicsPayload(form),
        basicsDirty = snapshot(basicFields) !== workingBaselines.basics,
        factsPayload = prepareQuickFacts(quickFacts),
        factsDirty = snapshot(factsPayload) !== workingBaselines.facts,
        configuration = configurationPayload(
          product,
          optionTypes,
          variants,
          stockAllocations
        ),
        configurationDirty =
          product.status === "draft" &&
          snapshot(configuration) !== workingBaselines.configuration,
        activeVariantsDirty =
          product.status === "active" &&
          snapshot(variants.map(variantEditablePayload)) !==
            workingBaselines.activeVariants,
        completeLookIds = completeLook.map((item) => item.id),
        completeLookDirty =
          snapshot(completeLookIds) !== workingBaselines.completeLook,
        setConfiguration = setConfigurationPayload(form, setComponents),
        setConfigurationDirty =
          product.status === "draft" &&
          snapshot(setConfiguration) !== workingBaselines.setConfiguration;

      if (basicsDirty) {
        const response = await updateProduct(id, {
          ...basicFields,
          version: workingVersion,
        });
        workingVersion = response.product.version;
        workingBaselines.basics = snapshot(basicFields);
        setProduct((current) => ({ ...current, ...response.product }));
        savedSections += 1;
        if (variants.length) {
          const refreshed = (await getProduct(id)).product;
          workingVersion = refreshed.version;
          workingVariants = mergeRetainedVariants(variants, refreshed.variants);
          setVariants(workingVariants);
        }
      }
      if (factsDirty) {
        const response = await saveQuickFacts(id, {
          version: workingVersion,
          quickFacts: factsPayload,
        });
        workingVersion = response.version;
        workingBaselines.facts = snapshot(factsPayload);
        savedSections += 1;
      }
      if (configurationDirty) {
        const latestConfiguration = configurationPayload(
          product,
          optionTypes,
          workingVariants,
          stockAllocations
        );
        const response = await saveConfiguration(id, {
          version: workingVersion,
          ...latestConfiguration,
        });
        workingVersion = response.version;
        const refreshed = (await getProduct(id)).product;
        workingVersion = refreshed.version;
        workingVariants = mergeRetainedVariants(
          workingVariants,
          refreshed.variants
        );
        setOptionTypes(refreshed.optionTypes);
        setVariants(workingVariants);
        workingBaselines.configuration = snapshot(
          configurationPayload(
            refreshed,
            refreshed.optionTypes,
            workingVariants,
            stockAllocations
          )
        );
        workingBaselines.activeVariants = snapshot(
          workingVariants.map(variantEditablePayload)
        );
        savedSections += 1;
      }
      if (activeVariantsDirty) {
        const baselineVariants = new Map(
          JSON.parse(workingBaselines.activeVariants).map((variant) => [
            variant.id,
            variant,
          ])
        );
        for (const localVariant of workingVariants) {
          const payload = configurationVariantPayload(localVariant),
            editablePayload = variantEditablePayload(localVariant);
          if (
            snapshot(editablePayload) ===
            snapshot(baselineVariants.get(payload.id))
          )
            continue;
          const response = await updateProductVariant(id, localVariant.id, {
            ...payload,
            version: localVariant.version,
            productVersion: workingVersion,
          });
          workingVersion = response.productVersion;
          workingVariants = workingVariants.map((variant) =>
            variant.id === localVariant.id
              ? { ...variant, ...response.variant }
              : variant
          );
          setVariants(workingVariants);
          workingBaselines.activeVariants = snapshot(
            workingVariants.map(variantEditablePayload)
          );
          savedSections += 1;
        }
      }
      if (setConfigurationDirty) {
        const response = await saveSetConfiguration(id, {
          version: workingVersion,
          ...setConfiguration,
        });
        workingVersion = response.version;
        workingBaselines.setConfiguration = snapshot(setConfiguration);
        setProduct((current) => ({
          ...current,
          setType: response.setType,
          version: response.version,
        }));
        if (response.setType !== "custom") setSetComponents([]);
        savedSections += 1;
      }
      if (imageOrderDirty) {
        const response =
          await productImageManagerRef.current.saveOrder(workingVersion);
        workingVersion = response.productVersion;
        savedSections += 1;
      }
      if (completeLookDirty) {
        const response = await saveCompleteLook(id, {
          version: workingVersion,
          relatedProductIds: completeLookIds,
        });
        workingVersion = response.version;
        workingBaselines.completeLook = snapshot(completeLookIds);
        savedSections += 1;
      }
      setProduct((current) => ({ ...current, version: workingVersion }));
      setBaselines(workingBaselines);
      if (product.status === "draft") {
        try {
          const readiness = await getProductActivationIssues(id),
            issues = readiness.issues ?? [];
          setActivationErrors(issues.map(({ message }) => message));
          if (issues.length) {
            report(
              "warning",
              "Draft saved. Fix the issues below before activation."
            );
          } else {
            report("success", "All changes saved.");
          }
        } catch {
          setActivationErrors([]);
          /* The readiness check is already part of this flow, so its failure
             belongs in the same terminal toast rather than being swallowed. */
          report(
            "warning",
            "Draft saved. Activation readiness could not be checked."
          );
        }
      } else {
        report("success", "All changes saved.");
      }
    } catch (requestError) {
      handleError(requestError, false, null, "save the product");
      if (savedSections) {
        setProduct((current) => ({ ...current, version: workingVersion }));
        /* Shares handleError's key, so this replaces the flat failure toast
           it just raised rather than stacking beside it: the truthful
           terminal outcome is "partly saved", not "failed". */
        report(
          "warning",
          "Some changes were saved. Fix the error below; remaining changes are still unsaved."
        );
      }
      setBaselines(workingBaselines);
    } finally {
      setBasicsSaving(false);
    }
  }

  function changeOptionTypes(nextTypes) {
    const activeValueIds = new Set(
      nextTypes
        .filter((type) => type.isActive !== false)
        .flatMap((type) =>
          type.values
            .filter((value) => value.isActive !== false)
            .map((value) => value.id)
        )
    );
    setVariants((current) =>
      current.map((variant) =>
        variant.isActive === false || variant.isDefault
          ? variant
          : {
              ...variant,
              optionValueIds: variant.optionValueIds.filter((valueId) =>
                activeValueIds.has(valueId)
              ),
            }
      )
    );
    setOptionTypes(nextTypes);
  }

  function changeSetType(nextType) {
    if (
      form.setType === "custom" &&
      nextType !== "custom" &&
      setComponents.length &&
      !window.confirm(
        "Change Set & Bundles type? Saving this change will permanently remove the selected Items in this Set."
      )
    )
      return;
    if (form.setType !== "custom" && nextType === "custom") {
      setForm((current) => ({
        ...current,
        setType: nextType,
        basePriceCents: null,
        simpleSku: "",
        simpleSalePriceCents: null,
        simpleLowStockThreshold: null,
        customSetPricing: {
          mode: "automatic",
          discountBasisPoints: null,
          manualPriceCents: null,
        },
      }));
      return;
    }
    setForm((current) => ({ ...current, setType: nextType }));
  }

  function changeSetComponents(update) {
    setSetComponents(update);
  }

  function changeBasePrice(basePriceCents) {
    setForm((current) => ({ ...current, basePriceCents }));
  }

  async function transition() {
    const action = pendingAction;
    setPendingAction(null);
    invalidateConflictReloadFocus();
    setError("");
    setErrorDetails(null);
    setConflict(false);
    setConflictOrigin(null);
    setActivationErrors([]);
    setMessage("");
    if (action === "activate") setBasicsSaving(true);
    try {
      const activationEdits =
        action === "activate"
          ? {
              ...(basicsDirty ? { basics: basicsPayload(form) } : {}),
              ...(factsDirty
                ? { quickFacts: prepareQuickFacts(quickFacts) }
                : {}),
              ...(configurationDirty
                ? {
                    configuration: configurationPayload(
                      product,
                      optionTypes,
                      variants,
                      stockAllocations
                    ),
                  }
                : {}),
              ...(setConfigurationDirty
                ? {
                    setConfiguration: setConfigurationPayload(
                      form,
                      setComponents
                    ),
                  }
                : {}),
              ...(imageOrderDirty
                ? { imageIds: productImageManagerRef.current.imageIds() }
                : {}),
              ...(completeLookDirty
                ? { completeLookIds: completeLook.map((item) => item.id) }
                : {}),
            }
          : undefined;
      await transitionProduct(id, action, product.version, activationEdits);
      await load();
      report(
        "success",
        action === "activate"
          ? "Changes saved and product activated."
          : `Product ${action} completed.`
      );
    } catch (requestError) {
      handleError(
        requestError,
        action === "activate",
        null,
        action === "activate" ? "activate product" : `${action} the product`
      );
    } finally {
      if (action === "activate") setBasicsSaving(false);
    }
  }

  async function confirmDelete() {
    const pending = pendingDelete;
    setPendingDelete(null);
    invalidateConflictReloadFocus();
    setError("");
    setErrorDetails(null);
    setConflict(false);
    setConflictOrigin(null);
    try {
      if (pending.kind === "removeAllVariants") {
        setPendingDelete(pending);
        await removeAllVariants();
        return;
      }
      if (pending.kind === "product") {
        const result = await deleteProduct(id, product.version),
          writeOffMessage = result.writtenOffInventoryQuantity
            ? ` ${result.writtenOffInventoryQuantity} unit(s) were written off.`
            : "";
        const deleted = `Product ${product.name} was permanently deleted.${writeOffMessage}`;
        bypassNavigationRef.current = true;
        /* Raised before navigating away: the provider lives above the routes,
           so the toast survives onto the Products list. The list's own notice
           is the inline half of the same outcome, so this is announce:false
           like every other toast on this page. */
        showToast({ tone: "success", message: deleted });
        navigate("/admin/products", {
          replace: true,
          state: { message: deleted },
        });
        return;
      }
      if (pending.kind === "optionType") {
        if (!pending.type.createdAt) {
          changeOptionTypes(
            optionTypes.filter((_type, index) => index !== pending.typeIndex)
          );
        } else {
          await deleteProductOptionType(id, pending.type.id, product.version);
          await load();
        }
        report(
          "success",
          `Option type ${pending.type.name || "Draft"} permanently deleted.`
        );
        return;
      }
      if (pending.kind === "optionValue") {
        if (!pending.value.createdAt) {
          changeOptionTypes(
            optionTypes.map((type, index) =>
              index === pending.typeIndex
                ? {
                    ...type,
                    values: type.values.filter(
                      (_value, valueIndex) => valueIndex !== pending.valueIndex
                    ),
                  }
                : type
            )
          );
        } else {
          await deleteProductOptionValue(
            id,
            pending.type.id,
            pending.value.id,
            product.version
          );
          await load();
        }
        report(
          "success",
          `Option value ${pending.value.value || "Draft"} permanently deleted.`
        );
        return;
      }
      if (!Number.isInteger(pending.variant.version)) {
        setVariants((current) =>
          current.filter((_variant, index) => index !== pending.index)
        );
        /* Never persisted, so this is a local removal rather than a
           mutation: it is stated in the status region only. Toasting it
           would be the same class of noise as toasting a field edit. */
        setMessageTone("success");
        setMessage(
          `Unsaved Variation ${pending.variant.sku || "Draft"} removed.`
        );
        return;
      }
      const result = await deleteProductVariant(id, pending.variant.id, {
        productVersion: product.version,
        version: pending.variant.version,
      });
      const writeOffMessage = result.writtenOffInventoryQuantity
        ? ` ${result.writtenOffInventoryQuantity} unit(s) were written off.`
        : "";
      await load();
      report(
        "success",
        `Variation ${pending.variant.sku} was permanently deleted.${writeOffMessage}`
      );
    } catch (requestError) {
      handleError(requestError, false, null, "delete that item");
    }
  }

  async function removeAllVariants() {
    const result = await removeAllProductVariants(id, {
      version: product.version,
      productSku: removeAllForm.productSku,
      productSalePriceCents: removeAllForm.productSalePriceCents,
      productLowStockThreshold: removeAllForm.productLowStockThreshold,
      confirmRemoval: true,
    });
    setPendingDelete(null);
    await load();
    report(
      "success",
      `${result.removedVariantCount} variation(s) removed. ${result.transferredQuantity} unit(s) were combined into product stock.`
    );
  }

  async function reloadPreservingEdits() {
    setRemoteUpdateNotice(false);
    const restoreCompleteLookFocus = conflictOrigin === "complete-look",
      restoreImageFocus = conflictOrigin?.type === "image",
      restoreScopedFocus = restoreCompleteLookFocus || restoreImageFocus,
      origin = conflictOrigin,
      token = restoreScopedFocus ? conflictReloadTokenRef.current + 1 : null;
    if (restoreScopedFocus) {
      conflictReloadTokenRef.current = token;
      setConflictReloadFocusRequest(null);
    }
    try {
      await load({ preserveEdits: true, conflictReloadToken: token });
      const reloaded =
        "Latest version loaded. Your unsaved form edits were preserved.";
      setMessageTone("success");
      setMessage(reloaded);
      /* Nothing was mutated: this is a refresh the user asked for. */
      showToast({ tone: "info", message: reloaded });
      if (restoreScopedFocus && token === conflictReloadTokenRef.current) {
        setConflictReloadFocusRequest({
          token,
          target: restoreCompleteLookFocus
            ? "complete-look-save"
            : "image-control",
          focusRequest: restoreImageFocus ? origin.focusRequest : null,
        });
      }
    } catch (requestError) {
      setError(requestError.message);
      if (restoreScopedFocus && token === conflictReloadTokenRef.current) {
        setConflictReloadFocusRequest({ token, target: "reload" });
      }
    }
  }

  /* Gallery order used to flush on the page's global Save button. Media
     management now lives in its own modal, so the flush point moves to
     closing that modal instead -- the underlying saveOrder call and its
     conflict handling are untouched. The global Save button keeps its
     imageOrderDirty branch as a safety net for the rare case a save is
     already in flight when the modal is dismissed. */
  async function closeMediaModal() {
    if (imageOrderDirty && product) {
      try {
        const result = await productImageManagerRef.current.saveOrder(
          Number(product.version)
        );
        setProduct((current) => ({
          ...current,
          version: result.productVersion,
        }));
      } catch (requestError) {
        handleError(
          requestError,
          false,
          { type: "image", focusRequest: { kind: "stable" } },
          "save the image order"
        );
        return;
      }
      report("success", "Image order saved.");
    }
    setMediaModalOpen(false);
  }

  const hasActiveVariants = variants.some(
      (variant) => variant.isActive !== false
    ),
    hasRetainedVariants = Boolean(product?.variants?.length),
    showProductInventory = variants.length === 0 && form.setType !== "custom",
    needsStockAllocation = Boolean(
      product?.sellableMode === "simple" &&
      product?.variants?.length === 0 &&
      hasActiveVariants
    ),
    allocatedStock = variants
      .filter((variant) => variant.isActive !== false)
      .reduce((sum, variant) => {
        const quantity = stockAllocations[variant.id];
        return (
          sum + (Number.isInteger(quantity) && quantity >= 0 ? quantity : 0)
        );
      }, 0),
    /* Converting a Simple product must conserve its stock exactly. A product
       that never held stock has nothing to conserve, so each new Variation
       takes its own starting stock. */
    stockAllocationIncomplete =
      needsStockAllocation &&
      (product?.onHandQuantity ?? 0) > 0 &&
      allocatedStock !== product.onHandQuantity,
    configurationBasePriceMessage =
      hasActiveVariants &&
      variants.some((variant) => variant.isRegularPriceOverridden === false) &&
      (!Number.isInteger(form.basePriceCents) || form.basePriceCents <= 0)
        ? "Enter a valid Base price before saving Variations."
        : "";
  const validationIssues = Array.isArray(errorDetails?.fields)
    ? errorDetails.fields
    : [];
  const basicsDirty = snapshot(basicsPayload(form)) !== baselines.basics,
    factsDirty =
      Boolean(product) &&
      snapshot(prepareQuickFacts(quickFacts)) !== baselines.facts,
    configurationDirty =
      Boolean(product) &&
      product.status === "draft" &&
      snapshot(
        configurationPayload(product, optionTypes, variants, stockAllocations)
      ) !== baselines.configuration,
    activeVariantsDirty =
      Boolean(product) &&
      product.status === "active" &&
      snapshot(variants.map(variantEditablePayload)) !==
        baselines.activeVariants,
    completeLookDirty =
      Boolean(product) &&
      snapshot(completeLook.map((item) => item.id)) !== baselines.completeLook,
    setConfigurationDirty =
      Boolean(product) &&
      product.status === "draft" &&
      snapshot(setConfigurationPayload(form, setComponents)) !==
        baselines.setConfiguration,
    hasDirtyChanges =
      basicsDirty ||
      factsDirty ||
      configurationDirty ||
      activeVariantsDirty ||
      setConfigurationDirty ||
      completeLookDirty ||
      imageOrderDirty ||
      /* Files picked but not yet on the server are unsaved work like any
         other -- leaving with them in the queue loses them, so the guard
         has to know about them. */
      hasUnsavedStagedWork(stagedImages);

  /* Drawer-only: X, Escape, backdrop and Cancel all route through here.
     Same guard message as DirtyRouteBlocker's route-level check below, so
     the two surfaces never disagree about what "unsaved" means. */
  function handleDrawerClose() {
    if (
      hasDirtyChanges &&
      !window.confirm("You have unsaved changes. Leave without saving?")
    )
      return;
    bypassNavigationRef.current = true;
    onClose?.();
  }

  if (!isNew && !product) {
    const loadingContent = (
      <>
        {initialLoading ? <p>Loading product and images…</p> : null}
        {!initialLoading && error ? (
          <>
            <p role="alert">{error}</p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setError("");
                setInitialLoading(true);
                setInitialLoadRevision((current) => current + 1);
              }}
            >
              Retry loading product
            </button>
          </>
        ) : null}
      </>
    );
    return isDrawer ? (
      <AdminDrawer
        title="Edit product"
        className="is-wide product-editor-drawer"
        onClose={handleDrawerClose}
      >
        <section className="panel">{loadingContent}</section>
      </AdminDrawer>
    ) : (
      <section className="panel">{loadingContent}</section>
    );
  }

  const saveButton = (
    <button
      type="submit"
      form="product-basics-form"
      className="product-editor-primary-action"
      disabled={basicsSaving || !hasDirtyChanges}
      aria-busy={basicsSaving}
    >
      {basicsSaving ? "Saving…" : "Save"}
    </button>
  );

  const editorBody = (
    <>
      <UnsavedChangesGuard
        active={hasDirtyChanges}
        bypassRef={bypassNavigationRef}
      />
      {isDrawer ? null : (
        <Link className="admin-back-link" to="/admin/products">
          <AdminIcon name="chevron" className="admin-back-link-icon" />
          Back to products
        </Link>
      )}
      {isDrawer ? null : (
        <div className="product-editor-header">
          <div className="product-editor-identity">
            {/* Before the product exists there is nothing to photograph, so the
                thumbnail slot holds a neutral pale-plum tile of the same size
                rather than collapsing and pulling the header out of line. */}
            {product ? (
              <ProductThumbnail
                image={product.images?.find((image) => !image.archivedAt)}
                productName={product.name}
                size="header"
                lazy={false}
              />
            ) : (
              <span
                className="product-editor-thumb-placeholder"
                role="img"
                aria-label="No product image yet"
              >
                <span aria-hidden="true">✦</span>
              </span>
            )}
            <div className="product-editor-identity-text">
              <h2>{isNew ? "New product" : product.name}</h2>
              <div className="product-editor-identity-meta">
                {product ? (
                  <CatalogStatusBadge status={product.status} />
                ) : (
                  <span className="status-badge status-draft">Draft</span>
                )}
                {product ? null : (
                  <p className="product-editor-meta-note">
                    Not saved yet — Save creates the draft.
                  </p>
                )}
              </div>
            </div>
          </div>
          <div className="product-editor-header-actions">
            {saveButton}
            {product ? (
              <>
                <Link
                  className="button-link secondary product-editor-back-action"
                  to="/admin/products"
                >
                  Back to Products →
                </Link>
                <ProductEditorActionMenu
                  product={product}
                  user={user}
                  basicsSaving={basicsSaving}
                  onLifecycle={setPendingAction}
                  onDelete={() => setPendingDelete({ kind: "product" })}
                />
              </>
            ) : (
              <Link
                className="button-link secondary product-editor-back-action"
                to="/admin/products"
              >
                Back to Products →
              </Link>
            )}
          </div>
        </div>
      )}
      <div
        className="status-region"
        role="status"
        aria-label="Product update status"
        aria-live="polite"
        aria-atomic="true"
      >
        {message ? (
          <p
            className={
              messageTone === "warning" ? "warning-message" : "success-message"
            }
          >
            {message}
          </p>
        ) : null}
      </div>
      {remoteUpdateNotice ? (
        <div className="warning-message" role="status">
          <p>
            This product was updated elsewhere. Refreshing keeps your unsaved
            edits.
          </p>
          <button className="secondary" onClick={reloadPreservingEdits}>
            Refresh latest data
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="form-error" role="alert">
          <p>{error}</p>
          {conflict ? (
            <button
              ref={conflictReloadButtonRef}
              className="secondary"
              onClick={reloadPreservingEdits}
            >
              Reload latest version
            </button>
          ) : null}
        </div>
      ) : null}
      {activationErrors.length ? (
        <section className="activation-errors" role="alert">
          <h3>Complete these fields before activation</h3>
          <ul>
            {activationErrors.map((item, index) => (
              <li key={`${item}-${index}`}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {mediaModalOpen ? (
        <AdminModal
          title="Manage product media"
          size="wide"
          className="dialog-media"
          busy={basicsSaving}
          onClose={() => void closeMediaModal()}
        >
          {stagedImages.length || !product ? (
            <StagedImageQueue
              entries={stagedImages}
              remaining={stagedRemaining}
              busy={basicsSaving}
              productExists={Boolean(product)}
              onPick={pickStagedImages}
              onAltTextChange={changeStagedAltText}
              onRemove={removeStagedImage}
              onRetry={(clientId) => void retryStagedImages([clientId])}
              onRetryAll={() =>
                void retryStagedImages(
                  failedEntries(stagedImages).map((entry) => entry.clientId)
                )
              }
            />
          ) : null}
          {product ? (
            <ProductImageManager
              ref={productImageManagerRef}
              key={product.id}
              product={product}
              onChanged={reloadProductImages}
              onOrderDirtyChange={setImageOrderDirty}
              successAnnouncement={productImageAnnouncement}
              onDone={() => void closeMediaModal()}
              onConflict={(requestError, focusRequest) =>
                handleError(requestError, false, {
                  type: "image",
                  focusRequest,
                })
              }
            />
          ) : null}
        </AdminModal>
      ) : null}
      {/* Existing products keep two columns. For a new product, the two form
          cards participate in the desktop grid individually so Description
          and details can span beneath both columns without duplicating the
          form or any of its state. */}
      <div
        className={`product-editor-grid${
          isNew && !isDrawer ? " is-new-product" : ""
        }`}
      >
        <ProductBasicsForm
          key={`basics-${editorRevision}`}
          form={form}
          setForm={setForm}
          categories={categories}
          brands={brands}
          onSubmit={basics}
          showProductInventory={showProductInventory}
          showBasePrice={form.setType !== "custom" && variants.length === 0}
          setTypeLocked={Boolean(product && product.status !== "draft")}
          onSetTypeChange={changeSetType}
          onBasePriceChange={changeBasePrice}
          issues={validationIssues}
        />
        <div className="product-editor-column">
          {/* Media is a launcher and nothing else: one row of icon, name,
              count and button. The gallery, the upload area and the ordering
              list all live in the modal, so image work never costs the
              editor page vertical space it has to be scrolled past. On a
              product that does not exist yet the manager cannot run (every
              call it makes is keyed to a product id), so the staged queue
              inside the modal stands in for it. */}
          <section
            className="editor-card product-media-launcher"
            aria-labelledby="product-media-heading"
          >
            <div className="product-media-launcher-summary">
              {product ? (
                <ProductThumbnail
                  image={product.images?.find((image) => !image.archivedAt)}
                  productName={product.name}
                  size="list"
                  lazy={false}
                />
              ) : (
                <span className="editor-card-icon" aria-hidden="true">
                  ▦
                </span>
              )}
              <div className="product-media-launcher-text">
                <h2 id="product-media-heading">Product media</h2>
                <p className="product-media-launcher-count">
                  {imageOrderDirty
                    ? "Unsaved gallery order"
                    : activeImageCount + stagedImages.length === 0
                      ? "No images yet"
                      : `${activeImageCount + stagedImages.length} image${
                          activeImageCount + stagedImages.length === 1
                            ? ""
                            : "s"
                        }`}
                </p>
              </div>
            </div>
            <button
              type="button"
              className="quiet-action"
              onClick={() => setMediaModalOpen(true)}
            >
              Manage media
            </button>
          </section>
          {/* Before the draft exists, Options and Variants cannot be edited --
              every call they make is keyed to a product id. Rather than
              leaving the right column with a single lonely card and a large
              gap, the two launchers are shown as deliberate, non-interactive
              empty states that say when they become available. Nothing about
              when they actually unlock has changed. */}
          {product ? null : (
            <div className="product-config-launchers">
              <section
                className="editor-card product-config-launcher is-launcher-empty"
                aria-labelledby="product-options-pending-heading"
              >
                <div className="editor-card-head">
                  <span className="editor-card-icon" aria-hidden="true">
                    ⚙
                  </span>
                  <div className="editor-card-heading">
                    <h2 id="product-options-pending-heading">
                      Product options
                    </h2>
                    <p className="editor-card-subtitle">
                      Manage product options like size, flavor, etc.
                    </p>
                  </div>
                </div>
                <p className="product-config-launcher-empty">
                  Available once this product is saved as a draft.
                </p>
              </section>
              <section
                className="editor-card product-config-launcher is-launcher-empty"
                aria-labelledby="product-variants-pending-heading"
              >
                <div className="editor-card-head">
                  <span className="editor-card-icon" aria-hidden="true">
                    ⧉
                  </span>
                  <div className="editor-card-heading">
                    <h2 id="product-variants-pending-heading">
                      Product variants
                    </h2>
                    <p className="editor-card-subtitle">
                      Manage product variants and their inventory.
                    </p>
                  </div>
                </div>
                <p className="product-config-launcher-empty">
                  Available once this product is saved as a draft.
                </p>
              </section>
            </div>
          )}
          {product ? (
            <>
              {form.setType === "custom" ? (
                <ProductSetEditor
                  productId={product.id}
                  items={setComponents}
                  setItems={changeSetComponents}
                  pricing={form.customSetPricing}
                  setPricing={(customSetPricing) =>
                    setForm((current) => ({ ...current, customSetPricing }))
                  }
                  issues={validationIssues}
                  readOnly={product.status !== "draft"}
                />
              ) : null}
              {/* Quick Facts is deliberately absent from this editor. The data
              and its whole server path are untouched -- quickFacts state is
              still loaded, still diffed and still sent on save, and the
              storefront product page still renders it -- only the editing
              surface is gone, as specified. */}
              {form.setType === "none" ? (
                <div className="product-config-launchers">
                  <section
                    className="editor-card product-config-launcher"
                    aria-labelledby="product-options-heading"
                  >
                    <div className="editor-card-head">
                      <span className="editor-card-icon" aria-hidden="true">
                        ⚙
                      </span>
                      <div className="editor-card-heading">
                        <h2 id="product-options-heading">Product options</h2>
                        <p className="editor-card-subtitle">
                          Manage product options like size, flavor, etc.
                        </p>
                      </div>
                    </div>
                    <p className="product-config-launcher-count">
                      {
                        optionTypes.filter((type) => type.isActive !== false)
                          .length
                      }{" "}
                      option type
                      {optionTypes.filter((type) => type.isActive !== false)
                        .length === 1
                        ? ""
                        : "s"}
                    </p>
                    <button
                      type="button"
                      className="quiet-action quiet-action-block"
                      onClick={() => setOptionsModalOpen(true)}
                    >
                      <span>Manage options</span>
                      <span aria-hidden="true">›</span>
                    </button>
                  </section>
                  <section
                    className="editor-card product-config-launcher"
                    aria-labelledby="product-variants-heading"
                  >
                    <div className="editor-card-head">
                      <span className="editor-card-icon" aria-hidden="true">
                        ⧉
                      </span>
                      <div className="editor-card-heading">
                        <h2 id="product-variants-heading">Product variants</h2>
                        <p className="editor-card-subtitle">
                          Manage product variants and their inventory.
                        </p>
                      </div>
                    </div>
                    <p className="product-config-launcher-count">
                      {
                        variants.filter((variant) => variant.isActive !== false)
                          .length
                      }{" "}
                      variant
                      {variants.filter((variant) => variant.isActive !== false)
                        .length === 1
                        ? ""
                        : "s"}
                    </p>
                    <button
                      type="button"
                      className="quiet-action quiet-action-block"
                      onClick={() => setVariantsModalOpen(true)}
                    >
                      <span>Manage variants</span>
                      <span aria-hidden="true">›</span>
                    </button>
                  </section>
                  {optionsModalOpen ? (
                    <AdminModal
                      title="Product options"
                      size="wide"
                      className="product-options-dialog"
                      onClose={() => setOptionsModalOpen(false)}
                    >
                      {product.status !== "draft" ? (
                        <p className="modal-notice">
                          Return to Draft to add, archive, or reactivate
                          Options.
                        </p>
                      ) : null}
                      <ProductOptionsEditor
                        optionTypes={optionTypes}
                        setOptionTypes={changeOptionTypes}
                        readOnly={product.status !== "draft"}
                        canDelete={user?.role === "admin"}
                        onRequestDeleteType={(type, typeIndex) =>
                          setPendingDelete({
                            kind: "optionType",
                            type,
                            typeIndex,
                          })
                        }
                        onRequestDeleteValue={(
                          type,
                          value,
                          typeIndex,
                          valueIndex
                        ) =>
                          setPendingDelete({
                            kind: "optionValue",
                            type,
                            value,
                            typeIndex,
                            valueIndex,
                          })
                        }
                        issues={validationIssues}
                      />
                    </AdminModal>
                  ) : null}
                  {variantsModalOpen ? (
                    <AdminModal
                      title="Product variants"
                      size="wide"
                      className="product-variants-dialog"
                      onClose={() => setVariantsModalOpen(false)}
                    >
                      {product.status !== "draft" ? (
                        <p className="modal-notice">
                          Variation prices, SKU, sale price, threshold, image,
                          and selections can be edited while Active. Return to
                          Draft to add, archive, or reactivate Variations.
                        </p>
                      ) : null}
                      <ProductVariantEditor
                        optionTypes={optionTypes}
                        variants={variants}
                        images={product.images}
                        setVariants={setVariants}
                        basePriceCents={form.basePriceCents}
                        onBasePriceChange={(basePriceCents) => {
                          if (
                            basePriceCents === null &&
                            variants.some(
                              (variant) =>
                                variant.isActive !== false &&
                                variant.isRegularPriceOverridden === false
                            ) &&
                            !window.confirm(
                              "Clear the automatic pricing basis? Current Automatic Variation prices will be preserved as Manual prices."
                            )
                          )
                            return;
                          changeBasePrice(basePriceCents);
                          if (basePriceCents === null)
                            setVariants((current) =>
                              current.map((variant) => ({
                                ...variant,
                                isRegularPriceOverridden: true,
                              }))
                            );
                        }}
                        structureReadOnly={product.status !== "draft"}
                        readOnly={product.status === "archived"}
                        canDelete={
                          user?.role === "admin" &&
                          (product.status !== "active" ||
                            variants.some(
                              (variant) => variant.isActive === false
                            ))
                        }
                        onRequestDelete={(variant, index) =>
                          setPendingDelete({ kind: "variant", variant, index })
                        }
                        stockAllocations={
                          needsStockAllocation ? stockAllocations : null
                        }
                        onStockAllocationChange={(variantId, quantity) =>
                          setStockAllocations((current) => ({
                            ...current,
                            [variantId]: quantity,
                          }))
                        }
                        sourceStockQuantity={product.onHandQuantity ?? 0}
                        issues={validationIssues}
                      />
                      {product.status === "draft" && hasRetainedVariants ? (
                        <section
                          className="modal-danger-zone"
                          aria-labelledby="remove-all-variants-heading"
                        >
                          <h3 id="remove-all-variants-heading">
                            Remove all Variations
                          </h3>
                          <p className="modal-section-hint">
                            Use this when the product should no longer have
                            Variations. Existing Options will remain.
                          </p>
                          <div className="form-columns-3">
                            <label className="variant-field is-required">
                              <span className="field-label">Product SKU</span>
                              <input
                                required
                                maxLength="64"
                                value={removeAllForm.productSku}
                                onChange={(event) =>
                                  setRemoveAllForm((current) => ({
                                    ...current,
                                    productSku: event.target.value,
                                  }))
                                }
                              />
                            </label>
                            <label className="variant-field">
                              <span className="field-label">
                                Product sale price (USD, optional)
                              </span>
                              <CurrencyInput
                                label="Product sale price (USD, optional)"
                                optional
                                value={removeAllForm.productSalePriceCents}
                                onChange={(productSalePriceCents) =>
                                  setRemoveAllForm((current) => ({
                                    ...current,
                                    productSalePriceCents,
                                  }))
                                }
                              />
                            </label>
                            <label className="variant-field">
                              <span className="field-label">
                                Low-stock threshold (optional)
                              </span>
                              <input
                                type="number"
                                min="0"
                                value={
                                  removeAllForm.productLowStockThreshold ?? ""
                                }
                                onChange={(event) =>
                                  setRemoveAllForm((current) => ({
                                    ...current,
                                    productLowStockThreshold:
                                      event.target.value === ""
                                        ? null
                                        : Number(event.target.value),
                                  }))
                                }
                              />
                            </label>
                          </div>
                          <button
                            type="button"
                            className="danger"
                            disabled={!removeAllForm.productSku.trim()}
                            onClick={() =>
                              setPendingDelete({ kind: "removeAllVariants" })
                            }
                          >
                            Remove all Variations
                          </button>
                        </section>
                      ) : null}
                      {product.status === "draft" &&
                      (configurationBasePriceMessage ||
                        stockAllocationIncomplete) ? (
                        <p id="configuration-help" role="status">
                          {configurationBasePriceMessage ||
                            `Assign all ${product.onHandQuantity ?? 0} units across the new Variations before saving.`}
                        </p>
                      ) : null}
                    </AdminModal>
                  ) : null}
                </div>
              ) : form.setType === "ready" ? (
                <section className="panel">
                  <h2>Options and Variations</h2>
                  <p>
                    A Ready Set is sold as one Product SKU and cannot have
                    active Options or Variations.
                  </p>
                </section>
              ) : null}
              <CompleteLookEditor
                ref={completeLookEditorRef}
                key={`look-${editorRevision}`}
                product={product}
                categoryId={form.categoryId}
                brandId={form.brandId}
                selected={completeLook}
                setSelected={setCompleteLook}
              />
            </>
          ) : null}
        </div>
      </div>
      {pendingAction ? (
        <ConfirmActionDialog
          title={
            pendingAction === "draft"
              ? "Return product to Draft?"
              : `${pendingAction[0].toUpperCase() + pendingAction.slice(1)} product?`
          }
          message="This audited status change affects catalog availability."
          confirmLabel="Continue"
          danger={pendingAction === "archive"}
          onConfirm={transition}
          onCancel={() => setPendingAction(null)}
        />
      ) : null}
      {showBackToTop ? (
        <button
          type="button"
          className="product-editor-back-to-top"
          aria-label="Back to top"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
        >
          <span aria-hidden="true">↑</span>
        </button>
      ) : null}
      {pendingDelete ? (
        <ConfirmActionDialog
          title={
            pendingDelete.kind === "product"
              ? `Permanently delete ${product.name}?`
              : pendingDelete.kind === "removeAllVariants"
                ? "Remove all Variations?"
                : pendingDelete.kind === "variant"
                  ? `Permanently delete Variation ${pendingDelete.variant.sku || "Draft"}?`
                  : pendingDelete.kind === "optionType"
                    ? `Permanently delete option type ${pendingDelete.type.name || "Draft"}?`
                    : `Permanently delete option value ${pendingDelete.value.value || "Draft"}?`
          }
          message={
            pendingDelete.kind === "product"
              ? "This cannot be undone. Live catalog data and owned images will be removed, while historical business and inventory records remain. Current on-hand stock may be written off; reservations must be resolved first."
              : pendingDelete.kind === "removeAllVariants"
                ? "All Variation stock will be combined back into the product. Your Options will remain so you can either create new Variations or remove/archive the Options to use this as a normal product."
                : pendingDelete.kind === "variant"
                  ? "This cannot be undone. Historical business and inventory records remain. The assigned gallery image will remain. Current on-hand stock may be written off; reservations must be resolved first."
                  : pendingDelete.kind === "optionType"
                    ? pendingDelete.type.createdAt
                      ? `This permanently removes the archived Option and its ${pendingDelete.type.values.length} archived value(s). It will be blocked if a retained Variation still uses it.`
                      : "This removes the unsaved Option and its values from this form."
                    : pendingDelete.value.createdAt
                      ? "This permanently removes the archived value. It will be blocked if a retained Variation still uses it."
                      : "This removes the unsaved value from this form."
          }
          confirmLabel={
            pendingDelete.kind === "removeAllVariants"
              ? "Remove all Variations"
              : (pendingDelete.kind === "optionType" &&
                    !pendingDelete.type.createdAt) ||
                  (pendingDelete.kind === "optionValue" &&
                    !pendingDelete.value.createdAt)
                ? "Remove"
                : "Delete permanently"
          }
          danger
          onConfirm={confirmDelete}
          onCancel={() => setPendingDelete(null)}
        />
      ) : null}
    </>
  );

  if (isDrawer) {
    const drawerPrimaryImage = product?.images?.find(
      (image) => !image.archivedAt
    );
    return (
      <AdminDrawer
        title={
          isNew ? (
            "New product"
          ) : (
            <span className="product-editor-drawer-title">
              {/* Reuses the same non-archived-image lookup as the full-page
                  header's own thumbnail slot -- no separate fetch or state.
                  aria-hidden because this image is decorative here: the
                  dialog's accessible name (via aria-labelledby) must stay
                  just the product name, not the thumbnail's alt text too. */}
              {drawerPrimaryImage ? (
                <span className="product-editor-drawer-thumb" aria-hidden="true">
                  <ProductThumbnail
                    image={drawerPrimaryImage}
                    productName={product.name}
                    size="list"
                    lazy={false}
                  />
                </span>
              ) : null}
              <span className="product-editor-drawer-title-text">
                {product.name}
              </span>
            </span>
          )
        }
        className="is-wide product-editor-drawer"
        busy={basicsSaving}
        onClose={handleDrawerClose}
        headerActions={
          product ? (
            <>
              <CatalogStatusBadge status={product.status} />
              <ProductEditorActionMenu
                product={product}
                user={user}
                basicsSaving={basicsSaving}
                onLifecycle={setPendingAction}
                onDelete={() => setPendingDelete({ kind: "product" })}
              />
            </>
          ) : null
        }
        footer={
          <>
            <button
              type="button"
              className="secondary"
              disabled={basicsSaving}
              onClick={handleDrawerClose}
            >
              Cancel
            </button>
            {saveButton}
          </>
        }
      >
        <div className="editor-stack">{editorBody}</div>
      </AdminDrawer>
    );
  }

  return <div className="editor-stack">{editorBody}</div>;
}
