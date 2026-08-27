import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import CatalogStatusBadge from "../components/CatalogStatusBadge.jsx";
import CompleteLookEditor from "../components/CompleteLookEditor.jsx";
import ConfirmActionDialog from "../components/ConfirmActionDialog.jsx";
import ProductBasicsForm from "../components/ProductBasicsForm.jsx";
import ProductImageManager from "../components/ProductImageManager.jsx";
import ProductOptionsEditor from "../components/ProductOptionsEditor.jsx";
import ProductVariantEditor from "../components/ProductVariantEditor.jsx";
import QuickFactsEditor from "../components/QuickFactsEditor.jsx";
import {
  createProduct,
  getProduct,
  getSimilarProducts,
  listBrands,
  listCategories,
  saveCompleteLook,
  saveConfiguration,
  saveQuickFacts,
  transitionProduct,
  updateProduct,
} from "../services/catalogApi.js";
import { emptyProduct } from "../utils/catalogForm.js";
import { isVersionConflict } from "../services/api.js";

function createDefaultVariant(source = {}) {
  return {
    id: crypto.randomUUID(),
    sku: source.sku || "",
    regularPriceCents: source.regularPriceCents ?? null,
    calculatedRegularPriceCents:
      source.calculatedRegularPriceCents ?? source.regularPriceCents ?? null,
    isRegularPriceOverridden: source.isRegularPriceOverridden ?? false,
    salePriceCents: source.salePriceCents ?? null,
    lowStockThreshold: source.lowStockThreshold ?? null,
    galleryImageId: source.galleryImageId ?? null,
    isDefault: true,
    isActive: true,
    version: source.version ?? null,
    optionValueIds: [],
  };
}

function configurationVariantPayload(variant) {
  const { version } = variant,
    payload = { ...variant };
  delete payload.version;
  delete payload.calculatedRegularPriceCents;
  return Number.isInteger(version) && version > 0
    ? { ...payload, version }
    : payload;
}

function formFromProduct(product) {
  return {
    name: product.name,
    slug: product.slug,
    brandId: product.brandId || "",
    categoryId: product.categoryId || "",
    description: product.description || "",
    ingredients: product.ingredients || "",
    howToUse: product.howToUse || "",
    warnings: product.warnings || "",
    basePriceCents: product.basePriceCents ?? null,
    isFeatured: product.isFeatured,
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

export default function AdminProductEditorPage() {
  const { id } = useParams(),
    isNew = id === "new",
    navigate = useNavigate(),
    [product, setProduct] = useState(null),
    [form, setForm] = useState(emptyProduct),
    [categories, setCategories] = useState([]),
    [brands, setBrands] = useState([]),
    [optionTypes, setOptionTypes] = useState([]),
    [variants, setVariants] = useState([]),
    [similar, setSimilar] = useState([]),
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
    [pendingAction, setPendingAction] = useState(null),
    [editorRevision, setEditorRevision] = useState(0),
    [initialLoading, setInitialLoading] = useState(!isNew),
    [initialLoadRevision, setInitialLoadRevision] = useState(0),
    [completeLookFocusRequest, setCompleteLookFocusRequest] = useState(0),
    completeLookEditorRef = useRef(null),
    productImageManagerRef = useRef(null),
    conflictReloadButtonRef = useRef(null),
    conflictReloadTokenRef = useRef(0),
    productImageFocusTokenRef = useRef(0),
    productImageAnnouncementTokenRef = useRef(0);

  function applyProduct(data, preserveEdits = false) {
    setProduct(data);
    if (preserveEdits) {
      setOptionTypes((current) =>
        mergeRetainedOptions(current, data.optionTypes)
      );
      setVariants((current) => mergeRetainedVariants(current, data.variants));
    } else {
      setForm(formFromProduct(data));
      setOptionTypes(data.optionTypes);
      const activeTypes = data.optionTypes.filter((type) => type.isActive),
        activeVariants = data.variants.filter((variant) => variant.isActive);
      setVariants(
        activeTypes.length === 0 && activeVariants.length === 0
          ? [...data.variants, createDefaultVariant()]
          : data.variants
      );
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
      const [productData, similarData] = await Promise.all([
        getProduct(id),
        getSimilarProducts(id),
      ]);
      if (imageSuccessMessage) {
        const token = productImageAnnouncementTokenRef.current + 1;
        productImageAnnouncementTokenRef.current = token;
        setProductImageAnnouncement({ token, message: imageSuccessMessage });
      }
      applyProduct(productData.product, preserveEdits);
      setSimilar(similarData.products);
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
      ...(isNew ? [] : [getProduct(id), getSimilarProducts(id)]),
    ]).then(
      (results) => {
        if (!active) return;
        setCategories(results[0].categories);
        setBrands(results[1].brands);
        if (!isNew) {
          applyProduct(results[2].product);
          setSimilar(results[3].products);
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

  useEffect(() => {
    if (completeLookFocusRequest > 0)
      completeLookEditorRef.current?.focusSave();
  }, [completeLookFocusRequest]);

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

  function handleError(requestError, activation = false, origin = null) {
    const versionConflict = isVersionConflict(requestError);
    setError(requestError.message);
    setErrorDetails(requestError.details);
    setConflict(versionConflict);
    setConflictOrigin(versionConflict ? origin : null);
    if (!versionConflict || origin !== "complete-look") {
      invalidateConflictReloadFocus();
    }
    if (activation) setActivationErrors(activationMessages(requestError));
  }

  async function basics(event) {
    event.preventDefault();
    invalidateConflictReloadFocus();
    setError("");
    setErrorDetails(null);
    setConflict(false);
    setConflictOrigin(null);
    try {
      if (isNew) {
        const created = (await createProduct(form)).product;
        navigate(`/admin/products/${created.id}`, { replace: true });
      } else {
        await updateProduct(id, { ...form, version: product.version });
        setMessage("Product basics saved.");
        await load();
      }
    } catch (requestError) {
      handleError(requestError);
    }
  }

  async function operation(callback, messageText, origin = null) {
    let mutationCompleted = false;
    invalidateConflictReloadFocus();
    setError("");
    setErrorDetails(null);
    setConflict(false);
    setConflictOrigin(null);
    try {
      await callback();
      mutationCompleted = true;
      setMessage(messageText);
      await load();
      return true;
    } catch (requestError) {
      handleError(requestError, false, mutationCompleted ? null : origin);
      return false;
    }
  }

  async function updateCompleteLook(ids) {
    setMessage("");
    const succeeded = await operation(
      () =>
        saveCompleteLook(id, {
          version: product.version,
          relatedProductIds: ids,
        }),
      "Complete the Look saved.",
      "complete-look"
    );
    if (succeeded) setCompleteLookFocusRequest((current) => current + 1);
    return succeeded;
  }

  function changeOptionTypes(nextTypes) {
    const hadVisibleOptions = optionTypes.some(
        (type) => type.isActive !== false
      ),
      hasVisibleOptions = nextTypes.some((type) => type.isActive !== false);
    if (!hadVisibleOptions && hasVisibleOptions) {
      setVariants((current) =>
        current.map((variant) =>
          variant.isActive !== false && variant.isDefault
            ? { ...variant, isActive: false }
            : variant
        )
      );
    } else if (hadVisibleOptions && !hasVisibleOptions) {
      setVariants((current) => {
        const managedDefault =
          current.find((variant) => variant.isDefault) ||
          current.find((variant) => variant.isActive !== false);
        return managedDefault
          ? current.map((variant) => ({
              ...variant,
              isActive: variant.id === managedDefault.id,
              isDefault: variant.id === managedDefault.id,
              optionValueIds:
                variant.id === managedDefault.id ? [] : variant.optionValueIds,
            }))
          : [
              ...current.map((variant) => ({ ...variant, isActive: false })),
              createDefaultVariant(),
            ];
      });
    } else if (hasVisibleOptions) {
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
          variant.isActive === false
            ? variant
            : {
                ...variant,
                isDefault: false,
                optionValueIds: variant.optionValueIds.filter((valueId) =>
                  activeValueIds.has(valueId)
                ),
              }
        )
      );
    }
    setOptionTypes(nextTypes);
  }

  async function configure() {
    await operation(
      () =>
        saveConfiguration(id, {
          version: product.version,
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
        }),
      "Options and variants saved."
    );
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
    try {
      await transitionProduct(id, action, product.version);
      setMessage(`Product ${action} completed.`);
      await load();
    } catch (requestError) {
      handleError(requestError, action === "activate");
    }
  }

  async function reloadPreservingEdits() {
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
      setMessage(
        "Latest version loaded. Your unsaved form edits were preserved."
      );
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

  const hasActiveVariants = variants.some(
      (variant) => variant.isActive !== false
    ),
    configurationBasePriceMessage =
      hasActiveVariants &&
      (!Number.isInteger(form.basePriceCents) || form.basePriceCents <= 0)
        ? "Enter and save a valid Base price in Product basics before saving sellable variants."
        : hasActiveVariants && product?.basePriceCents !== form.basePriceCents
          ? "Save the changed Base price in Product basics before saving options and variants."
          : "";

  if (!isNew && !product)
    return (
      <section className="panel">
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
      </section>
    );

  return (
    <div className="editor-stack">
      <div className="section-heading">
        <div>
          <h2>{isNew ? "New product" : product.name}</h2>
          {product ? <CatalogStatusBadge status={product.status} /> : null}
        </div>
        {product ? (
          <div className="button-row">
            {product.status === "draft" ? (
              <button onClick={() => setPendingAction("activate")}>
                Activate
              </button>
            ) : null}
            {product.status !== "archived" ? (
              <button
                className="danger"
                onClick={() => setPendingAction("archive")}
              >
                Archive
              </button>
            ) : (
              <button onClick={() => setPendingAction("restore")}>
                Restore to Draft
              </button>
            )}
          </div>
        ) : null}
      </div>
      <div
        className="status-region"
        role="status"
        aria-label="Product update status"
        aria-live="polite"
        aria-atomic="true"
      >
        {message ? <p className="success-message">{message}</p> : null}
      </div>
      {error ? (
        <div className="form-error" role="alert">
          <p>{error}</p>
          {Array.isArray(errorDetails?.variants) &&
          errorDetails.variants.length ? (
            <ul>
              {errorDetails.variants.map((variant) => (
                <li key={variant.id || variant.sku}>
                  Pricing conflict for SKU {variant.sku || "unavailable"}
                </li>
              ))}
            </ul>
          ) : null}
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
      <ProductBasicsForm
        key={`basics-${editorRevision}`}
        form={form}
        setForm={setForm}
        categories={categories}
        brands={brands}
        onSubmit={basics}
        submitLabel={isNew ? "Create Draft product" : "Save basics"}
      />
      {product ? (
        <>
          <QuickFactsEditor
            key={`facts-${editorRevision}`}
            facts={product.quickFacts}
            onSave={(facts) =>
              operation(
                () =>
                  saveQuickFacts(id, {
                    version: product.version,
                    quickFacts: facts,
                  }),
                "Quick Facts saved."
              )
            }
          />
          <section className="panel">
            <h2>Options and variants</h2>
            {product.status !== "draft" ? (
              <p>
                Restore this product to Draft before editing its option
                structure.
              </p>
            ) : (
              <>
                <ProductOptionsEditor
                  optionTypes={optionTypes}
                  setOptionTypes={changeOptionTypes}
                />
                <ProductVariantEditor
                  optionTypes={optionTypes}
                  variants={variants}
                  images={product.images}
                  setVariants={setVariants}
                  basePriceCents={form.basePriceCents}
                />
                {configurationBasePriceMessage ? (
                  <p id="configuration-base-price-help" role="status">
                    {configurationBasePriceMessage}
                  </p>
                ) : null}
                <button
                  onClick={configure}
                  aria-describedby={
                    configurationBasePriceMessage
                      ? "configuration-base-price-help"
                      : undefined
                  }
                  disabled={Boolean(configurationBasePriceMessage)}
                >
                  Save options and variants
                </button>
              </>
            )}
          </section>
          <ProductImageManager
            ref={productImageManagerRef}
            key={`${product.id}-${product.version}`}
            product={product}
            onChanged={reloadProductImages}
            successAnnouncement={productImageAnnouncement}
            onConflict={(requestError, focusRequest) =>
              handleError(requestError, false, {
                type: "image",
                focusRequest,
              })
            }
          />
          <CompleteLookEditor
            ref={completeLookEditorRef}
            key={`look-${editorRevision}`}
            product={product}
            onSave={updateCompleteLook}
          />
          <section className="panel">
            <h2>Similar Products preview</h2>
            <p>
              Automatic ranking returns at most six products. Stock is not
              considered.
            </p>
            <ol>
              {similar.map((item) => (
                <li key={item.id}>
                  {item.name} — {item.brandName} / {item.categoryName}
                </li>
              ))}
            </ol>
            {similar.length === 0 ? (
              <p>No active similar products yet.</p>
            ) : null}
          </section>
        </>
      ) : null}
      {pendingAction ? (
        <ConfirmActionDialog
          title={`${pendingAction[0].toUpperCase() + pendingAction.slice(1)} product?`}
          message="This audited status change affects catalog availability."
          confirmLabel="Continue"
          danger={pendingAction === "archive"}
          onConfirm={transition}
          onCancel={() => setPendingAction(null)}
        />
      ) : null}
    </div>
  );
}
