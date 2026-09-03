import { useContext, useEffect, useRef, useState } from "react";
import {
  Link,
  UNSAFE_DataRouterContext,
  useBeforeUnload,
  useBlocker,
  useNavigate,
  useParams,
} from "react-router-dom";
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
import QuickFactsEditor from "../components/QuickFactsEditor.jsx";
import {
  createProduct,
  deleteProductOptionType,
  deleteProductOptionValue,
  deleteProduct,
  deleteProductVariant,
  getProduct,
  getProductActivationIssues,
  getSimilarProducts,
  listBrands,
  listCategories,
  removeAllProductVariants,
  saveCompleteLook,
  saveConfiguration,
  saveQuickFacts,
  saveSetConfiguration,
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
    [quickFacts, setQuickFacts] = useState([]),
    [completeLook, setCompleteLook] = useState([]),
    [setComponents, setSetComponents] = useState([]),
    [imageOrderDirty, setImageOrderDirty] = useState(false),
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
        const created = (await createProduct(form)).product;
        bypassNavigationRef.current = true;
        navigate(`/admin/products/${created.id}`, { replace: true });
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
            setMessageTone("warning");
            setMessage("Draft saved. Fix the issues below before activation.");
          } else {
            setMessageTone("success");
            setMessage("All changes saved.");
          }
        } catch {
          setActivationErrors([]);
          setMessageTone("warning");
          setMessage("Draft saved. Activation readiness could not be checked.");
        }
      } else {
        setMessageTone("success");
        setMessage("All changes saved.");
      }
    } catch (requestError) {
      handleError(requestError);
      if (savedSections)
        setProduct((current) => ({ ...current, version: workingVersion }));
      if (savedSections) setMessageTone("warning");
      if (savedSections)
        setMessage(
          "Some changes were saved. Fix the error below; remaining changes are still unsaved."
        );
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
      setMessageTone("success");
      setMessage(
        action === "activate"
          ? "Changes saved and product activated."
          : `Product ${action} completed.`
      );
    } catch (requestError) {
      handleError(requestError, action === "activate");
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
        bypassNavigationRef.current = true;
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
      imageOrderDirty;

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
      <UnsavedChangesGuard
        active={hasDirtyChanges}
        bypassRef={bypassNavigationRef}
      />
      <div className="section-heading product-editor-header">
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
            disabled={basicsSaving || !hasDirtyChanges}
            aria-busy={basicsSaving}
          >
            {basicsSaving ? "Saving…" : "Save"}
          </button>
          {product ? (
            <>
              {product.status === "draft" ? (
                <button
                  type="button"
                  disabled={basicsSaving}
                  onClick={() => setPendingAction("activate")}
                >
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
              <Link className="button-link secondary" to="/admin/products">
                Back to Products →
              </Link>
            </>
          ) : (
            <Link className="button-link secondary" to="/admin/products">
              Back to Products →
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
        showProductInventory={showProductInventory}
        showBasePrice={form.setType !== "custom" && variants.length === 0}
        setTypeLocked={Boolean(product && product.status !== "draft")}
        onSetTypeChange={changeSetType}
        onBasePriceChange={changeBasePrice}
        issues={validationIssues}
      />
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
          <QuickFactsEditor
            key={`facts-${editorRevision}`}
            items={quickFacts}
            setItems={setQuickFacts}
          />
          {form.setType === "none" ? (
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
                    variants.some((variant) => variant.isActive === false))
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
                <section aria-labelledby="remove-all-variants-heading">
                  <h3 id="remove-all-variants-heading">
                    Remove all Variations
                  </h3>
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
              {product.status === "draft" &&
              (configurationBasePriceMessage || stockAllocationIncomplete) ? (
                <p id="configuration-help" role="status">
                  {configurationBasePriceMessage ||
                    `Assign all ${product.onHandQuantity ?? 0} units across the new Variations before saving.`}
                </p>
              ) : null}
            </section>
          ) : form.setType === "ready" ? (
            <section className="panel">
              <h2>Options and Variations</h2>
              <p>
                A Ready Set is sold as one Product SKU and cannot have active
                Options or Variations.
              </p>
            </section>
          ) : null}
          <ProductImageManager
            ref={productImageManagerRef}
            key={product.id}
            product={product}
            onChanged={reloadProductImages}
            onOrderDirtyChange={setImageOrderDirty}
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
            selected={completeLook}
            setSelected={setCompleteLook}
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
    </div>
  );
}
