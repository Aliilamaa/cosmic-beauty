import { useLayoutEffect, useRef } from "react";
import FormField from "./FormField.jsx";
import CurrencyInput from "./CurrencyInput.jsx";
import {
  AdminBrandPicker,
  AdminCategoryPicker,
} from "./CatalogFilters.jsx";
import { centsToDollars } from "../utils/catalogForm.js";

/* The two left-column cards of the product editor. Both live inside one
   <form id="product-basics-form"> so the header's Save button keeps
   submitting them by id -- the grouping is visual, the submission is not
   split. No field, handler, validation binding or payload shape changed
   here; only the arrangement did. */

/* Small, dependency-free autosize: height tracks content exactly, so typing
   grows it and deleting shrinks it back toward the CSS min-height floor.
   Resetting to "auto" before measuring is required -- otherwise scrollHeight
   only ever reports the larger of the two, and the textarea can grow but
   never shrink. Runs on every value change, including the initial render, so
   existing content sizes correctly the moment Edit opens. */
function useAutosizeTextarea(ref, value) {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [ref, value]);
}

export default function ProductBasicsForm({
  form,
  setForm,
  categories,
  brands,
  onSubmit,
  showProductInventory = true,
  showBasePrice = true,
  setTypeLocked = false,
  onSetTypeChange,
  onBasePriceChange,
  issues = [],
}) {
  const categoriesById = new Map(
      categories.map((category) => [category.id, category])
    ),
    retainedCategoryIds = (() => {
      const retained = new Set();
      const seen = new Set();
      let current = categoriesById.get(form.categoryId);
      while (current && !seen.has(current.id)) {
        seen.add(current.id);
        retained.add(current.id);
        current = categoriesById.get(current.parentId);
      }
      return retained;
    })(),
    editorCategories = categories
      .filter(
        (category) => category.isActive || retainedCategoryIds.has(category.id)
      )
      .map((category) => ({
        ...category,
        name: category.isActive ? category.name : `${category.name} (Inactive)`,
        selectable: category.isActive,
      })),
    editorBrands = brands.filter(
      (brand) => brand.isActive || brand.id === form.brandId
    );
  const descriptionRef = useRef(null);
  useAutosizeTextarea(descriptionRef, form.description);
  function field(key) {
    return {
      value: form[key] ?? "",
      onChange: (e) => setForm({ ...form, [key]: e.target.value }),
    };
  }
  const issue = (key) =>
    issues.find((item) => item.entity === "product" && item.field === key) ??
    null;
  const inputErrorProps = (key) => {
    const current = issue(key);
    return {
      "aria-invalid": Boolean(current),
      "aria-describedby": current ? `product-${key}-error` : undefined,
      "data-error-key": `product::${key}`,
    };
  };
  return (
    <form
      id="product-basics-form"
      className="product-editor-column"
      onSubmit={onSubmit}
    >
      <section
        className="editor-card product-basics-card"
        aria-labelledby="product-basics-heading"
      >
        <div className="editor-card-head">
          <span className="editor-card-icon" aria-hidden="true">
            ▣
          </span>
          <div className="editor-card-heading">
            <h2 id="product-basics-heading">Product basics</h2>
            <p className="editor-card-subtitle">
              Set the essential information about your product.
            </p>
          </div>
        </div>
        <div className="editor-card-body">
          <FormField
            label="Name"
            required
            error={issue("name")?.message}
            errorId="product-name-error"
          >
            <input
              required
              maxLength="160"
              {...field("name")}
              {...inputErrorProps("name")}
            />
          </FormField>
          <div className="form-columns-2">
            <div className="form-field">
              <AdminBrandPicker
                brandId={form.brandId}
                onBrand={(brandId) => setForm({ ...form, brandId })}
                brands={editorBrands}
                emptyLabel="Select brand"
              />
            </div>
            <div className="form-field">
              <AdminCategoryPicker
                categoryId={form.categoryId}
                onCategory={(categoryId) => setForm({ ...form, categoryId })}
                categories={editorCategories}
                label="Category"
                emptyLabel="Select category"
                triggerProps={inputErrorProps("categoryId")}
              />
              {issue("categoryId") ? (
                <small id="product-categoryId-error" className="field-error">
                  {issue("categoryId").message}
                </small>
              ) : null}
            </div>
          </div>
          {/* SKU, base price and sale price on one row: the three figures a
              merchant checks together. Each is its own grid column, so they
              are the same width and their inputs share one baseline -- the
              old flex row sized them from content and bottom-aligned them. */}
          <div className="form-columns-3">
            {showProductInventory ? (
              <FormField
                label="Product SKU"
                error={issue("simpleSku")?.message}
                errorId="product-simpleSku-error"
              >
                <input
                  maxLength="64"
                  {...field("simpleSku")}
                  {...inputErrorProps("simpleSku")}
                />
              </FormField>
            ) : null}
            {showBasePrice ? (
              <FormField label="Base price (USD)">
                {/* Helper text intentionally removed: the validation that it
                    described is unchanged, only the guidance line is gone. */}
                <CurrencyInput
                  label="Base price (USD)"
                  optional
                  value={form.basePriceCents}
                  onChange={(basePriceCents) => {
                    if (onBasePriceChange) onBasePriceChange(basePriceCents);
                    else setForm({ ...form, basePriceCents });
                  }}
                />
              </FormField>
            ) : null}
            {showProductInventory ? (
              <FormField
                label="Sale price (USD)"
                error={issue("simpleSalePriceCents")?.message}
                errorId="product-simpleSalePriceCents-error"
              >
                <CurrencyInput
                  label="Sale price (USD, optional)"
                  optional
                  value={form.simpleSalePriceCents}
                  invalid={Boolean(issue("simpleSalePriceCents"))}
                  describedBy={
                    issue("simpleSalePriceCents")
                      ? "product-simpleSalePriceCents-error"
                      : undefined
                  }
                  errorKey="product::simpleSalePriceCents"
                  onChange={(simpleSalePriceCents) =>
                    setForm({ ...form, simpleSalePriceCents })
                  }
                />
              </FormField>
            ) : null}
          </div>
          {/* Low-stock threshold is no longer edited here -- Inventory owns
              threshold management. `form.simpleLowStockThreshold` stays in
              form state untouched (still initialized from the product, still
              sent unchanged on save), so removing this field cannot clear or
              alter a product's existing threshold. */}
          <div className="form-columns-2">
            <FormField
              label="Set & Bundles"
              error={issue("setType")?.message}
              errorId="product-setType-error"
            >
              <select
                value={form.setType ?? "none"}
                disabled={setTypeLocked}
                aria-invalid={Boolean(issue("setType"))}
                aria-describedby={
                  issue("setType") ? "product-setType-error" : undefined
                }
                data-error-key="product::setType"
                onChange={(event) => {
                  if (onSetTypeChange) onSetTypeChange(event.target.value);
                  else setForm({ ...form, setType: event.target.value });
                }}
              >
                <option value="none">Not a Set</option>
                <option value="custom">Custom Set</option>
                <option value="ready">Ready Set</option>
              </select>
              <small className="block-muted">
                {setTypeLocked
                  ? "Return to Draft to change this."
                  : "Group this product with other items as a set or bundle."}
              </small>
            </FormField>
            {/* A plain <label> has no label row and no hint row, which is
                what made it read as crooked/detached beside a FormField --
                the invisible spacer gives it the same three-row rhythm
                (label / control / hint) as its neighbour. */}
            <div className="form-field checkbox-field-aligned">
              <span aria-hidden="true">&nbsp;</span>
              {/* Text first, checkbox second -- the control reads
                  "Featured product [x]" left to right, so DOM order matches
                  visual order rather than being reversed in CSS. The input
                  is still inside the <label>, so its accessible name and its
                  click target are unchanged. */}
              <label className="checkbox-field">
                <span>Featured product</span>
                <input
                  type="checkbox"
                  checked={form.isFeatured || false}
                  onChange={(e) =>
                    setForm({ ...form, isFeatured: e.target.checked })
                  }
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      {/* Description and its companions: one grouped card rather than a
          fieldset buried at the foot of the basics form. */}
      <section
        className="editor-card product-details-card"
        aria-labelledby="product-details-heading"
      >
        <div className="editor-card-head">
          <span className="editor-card-icon" aria-hidden="true">
            ☰
          </span>
          <div className="editor-card-heading">
            <h2 id="product-details-heading">Description and details</h2>
            <p className="editor-card-subtitle">
              Provide a detailed description and additional information.
            </p>
          </div>
        </div>
        <div className="editor-card-body">
          {/* The counter is a sibling of the field, not a child of its
              <label>: nesting it would fold "Characters: 391" into the
              label's own text and break the association by name. */}
          <div className="editor-card-body">
            <FormField label="Description">
              <textarea
                ref={descriptionRef}
                className="product-description-field"
                maxLength="10000"
                rows="3"
                {...field("description")}
              />
            </FormField>
            <small className="editor-textarea-count">
              Characters: {(form.description ?? "").length}
            </small>
          </div>
          {/* Ingredients / How to Use / Warnings are no longer edited here --
              Description now carries the customer-facing text instead.
              `form.ingredients`/`howToUse`/`warnings` stay in form state
              untouched (still initialized from the product, still sent
              unchanged on save), so removing these fields cannot clear or
              alter a product's existing stored values. */}
        </div>
      </section>
    </form>
  );
}
