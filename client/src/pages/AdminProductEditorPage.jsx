import { useContext, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import CatalogStatusBadge from "../components/CatalogStatusBadge.jsx";
import CompleteLookEditor from "../components/CompleteLookEditor.jsx";
import ConfirmActionDialog from "../components/ConfirmActionDialog.jsx";
import CurrencyInput from "../components/CurrencyInput.jsx";
import ProductBasicsForm from "../components/ProductBasicsForm.jsx";
import ProductImageManager from "../components/ProductImageManager.jsx";
import ProductOptionsEditor from "../components/ProductOptionsEditor.jsx";
import ProductThumbnail from "../components/ProductThumbnail.jsx";
import ProductVariantEditor from "../components/ProductVariantEditor.jsx";
import QuickFactsEditor from "../components/QuickFactsEditor.jsx";
import {
  createProduct,
  deleteProductOptionType,
  deleteProductOptionValue,
  deleteProduct,
  deleteProductVariant,
  getProduct,
  getSimilarProducts,
  listBrands,
  listCategories,
  removeAllProductVariants,
  saveCompleteLook,
  saveConfiguration,
  saveQuickFacts,
  transitionProduct,
  updateProduct,
  updateProductVariant,
} from "../services/catalogApi.js";
import { emptyProduct } from "../utils/catalogForm.js";
import { isVersionConflict } from "../services/api.js";
import { AuthContext } from "../hooks/useAuth.js";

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
    brandId: product.brandId || "",
    categoryId: product.categoryId || "",
    description: product.description || "",
    ingredients: product.ingredients || "",
    howToUse: product.howToUse || "",
    warnings: product.warnings || "",
    basePriceCents: product.basePriceCents ?? null,
    sellableMode: product.variants?.length ? "configurable" : "simple",
    simpleSku: product.simpleSku ?? "",
    simpleSalePriceCents: product.simpleSalePriceCents ?? null,
    simpleLowStockThreshold: product.simpleLowStockThreshold ?? null,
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
    auth = useContext(AuthContext),
    user = auth?.user,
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
    [pendingDelete, setPendingDelete] = useState(null),
    [stockAllocations, setStockAllocations] = useState({}),
    [removeAllForm, setRemoveAllForm] = useState({
      productSku: "",
      productSalePriceCents: null,
      productLowStockThreshold: null,
    }),
    [basicsSaving, setBasicsSaving] = useState(false),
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
      setVariants(data.variants);
      setStockAllocations({});
      setRemoveAllForm({
        productSku: data.simpleSku ?? "",
        productSalePriceCents: data.simpleSalePriceCents ?? null,
        productLowStockThreshold: data.simpleLowStockThreshold ?? null,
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
    const firstIssue = requestError.details?.fields?.[0];
    if (firstIssue) {
      const key = `${firstIssue.entity || "product"}:${firstIssue.entityId || ""}:${firstIssue.field}`;
      window.setTimeout(() => {
        const target = document.querySelector(`[data-error-key="${key}"]`);
        target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
        target?.focus?.();
      }, 0);
    }
  }

  async function basics(event) {
    event.preventDefault();
    if (basicsSaving) return;
    setBasicsSaving(true);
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
    } finally {
      setBasicsSaving(false);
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
        }),
      "Options and Variations saved."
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
        navigate("/admin/products", {
          replace: true,
          state: {
            message: `Product ${product.name} was permanently deleted.${writeOffMessage}`,
          },
        });
        return;
      }
      if (pending.kind === "optionType") {
        if (!pending.type.createdAt) {
          setOptionTypes((current) =>
            current.filter((_type, index) => index !== pending.typeIndex)
          );
        } else {
          await deleteProductOptionType(id, pending.type.id, product.version);
          await load();
        }
        setMessage(
          `Option type ${pending.type.name || "Draft"} permanently deleted.`
        );
        return;
      }
      if (pending.kind === "optionValue") {
        if (!pending.value.createdAt) {
          setOptionTypes((current) =>
            current.map((type, index) =>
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
        setMessage(
          `Option value ${pending.value.value || "Draft"} permanently deleted.`
        );
        return;
      }
      if (!Number.isInteger(pending.variant.version)) {
        setVariants((current) =>
          current.filter((_variant, index) => index !== pending.index)
        );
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
      setMessage(
        `Variation ${pending.variant.sku} was permanently deleted.${writeOffMessage}`
      );
      await load();
    } catch (requestError) {
      handleError(requestError);
    }
  }

  async function saveVariant(variant) {
    const payload = configurationVariantPayload(variant);
    await operation(
      () =>
        updateProductVariant(id, variant.id, {
          ...payload,
          version: variant.version,
          productVersion: product.version,
        }),
      `Variation ${variant.sku} saved.`
    );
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
    setMessage(
      `${result.removedVariantCount} variation(s) removed. ${result.transferredQuantity} unit(s) were combined into product stock.`
    );
    await load();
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
    hasRetainedVariants = Boolean(product?.variants?.length),
    showProductInventory = variants.length === 0,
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
    stockAllocationIncomplete =
      needsStockAllocation && allocatedStock !== (product?.onHandQuantity ?? 0),
    configurationBasePriceMessage =
      hasActiveVariants &&
      (!Number.isInteger(form.basePriceCents) || form.basePriceCents <= 0)
        ? "Enter and save a valid Base price in Product basics before saving Variations."
        : hasActiveVariants && product?.basePriceCents !== form.basePriceCents
          ? "Save the changed Base price in Product basics before saving Options and Variations."
          : "";
  const validationIssues = Array.isArray(errorDetails?.fields)
    ? errorDetails.fields
    : [];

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
        <div className="product-editor-identity">
          <ProductThumbnail
            image={product?.images?.find((image) => !image.archivedAt)}
            productName={product?.name || "New product"}
            size="header"
            lazy={false}
          />
          <div>
            <h2>{isNew ? "New product" : product.name}</h2>
            {product ? <CatalogStatusBadge status={product.status} /> : null}
          </div>
        </div>
        <div className="button-row product-editor-header-actions">
          <button
            type="submit"
            form="product-basics-form"
            disabled={basicsSaving}
          >
            {basicsSaving ? "Saving…" : "Save"}
          </button>
          {product ? (
            <>
              {product.status === "draft" ? (
                <button onClick={() => setPendingAction("activate")}>
                  Activate
                </button>
              ) : null}
              {product.status === "active" ? (
                <button
                  className="secondary"
                  onClick={() => setPendingAction("draft")}
                >
                  Return to Draft
                </button>
              ) : null}
              <Link className="button-link secondary" to="/admin/products">
                ← Back to Products
              </Link>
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
              {user?.role === "admin" && product.status !== "active" ? (
                <button
                  className="danger"
                  onClick={() => setPendingDelete({ kind: "product" })}
                >
                  Delete product
                </button>
              ) : null}
            </>
          ) : (
            <Link className="button-link secondary" to="/admin/products">
              ← Back to Products
            </Link>
          )}
        </div>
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
        showProductInventory={showProductInventory}
        submitting={basicsSaving}
        issues={validationIssues}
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
            <h2>Options and Variations</h2>
            {product.status !== "draft" ? (
              <p>
                Variation prices, SKU, sale price, threshold, image, and
                selections can be edited while Active. Return to Draft to add,
                archive, or reactivate Options and Variations.
              </p>
            ) : null}
            <ProductOptionsEditor
              optionTypes={optionTypes}
              setOptionTypes={changeOptionTypes}
              readOnly={product.status !== "draft"}
              canDelete={user?.role === "admin"}
              onRequestDeleteType={(type, typeIndex) =>
                setPendingDelete({ kind: "optionType", type, typeIndex })
              }
              onRequestDeleteValue={(type, value, typeIndex, valueIndex) =>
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
            <ProductVariantEditor
              optionTypes={optionTypes}
              variants={variants}
              images={product.images}
              setVariants={setVariants}
              basePriceCents={form.basePriceCents}
              structureReadOnly={product.status !== "draft"}
              readOnly={product.status === "archived"}
              onSaveVariant={product.status === "active" ? saveVariant : null}
              canDelete={
                user?.role === "admin" &&
                (product.status !== "active" ||
                  variants.some((variant) => variant.isActive === false))
              }
              onRequestDelete={(variant, index) =>
                setPendingDelete({ kind: "variant", variant, index })
              }
              stockAllocations={needsStockAllocation ? stockAllocations : null}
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
              <section aria-labelledby="remove-all-variants-heading">
                <h3 id="remove-all-variants-heading">Remove all Variations</h3>
                <p>
                  Use this when the product should no longer have Variations.
                  Existing Options will remain.
                </p>
                <div className="form-columns">
                  <label>
                    Product SKU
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
                  <label>
                    Product sale price (USD, optional)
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
                  <label>
                    Low-stock threshold (optional)
                    <input
                      type="number"
                      min="0"
                      value={removeAllForm.productLowStockThreshold ?? ""}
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
            {product.status === "draft" ? (
              <>
                {configurationBasePriceMessage || stockAllocationIncomplete ? (
                  <p id="configuration-help" role="status">
                    {configurationBasePriceMessage ||
                      `Assign all ${product.onHandQuantity ?? 0} units across the new Variations before saving.`}
                  </p>
                ) : null}
                <button
                  onClick={configure}
                  aria-describedby={
                    configurationBasePriceMessage || stockAllocationIncomplete
                      ? "configuration-help"
                      : undefined
                  }
                  disabled={
                    Boolean(configurationBasePriceMessage) ||
                    stockAllocationIncomplete
                  }
                >
                  Save Options and Variations
                </button>
              </>
            ) : null}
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
    </div>
  );
}
