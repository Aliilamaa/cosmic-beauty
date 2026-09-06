import FormField from "./FormField.jsx";
import CurrencyInput from "./CurrencyInput.jsx";

/* The two left-column cards of the product editor. Both live inside one
   <form id="product-basics-form"> so the header's Save button keeps
   submitting them by id -- the grouping is visual, the submission is not
   split. No field, handler, validation binding or payload shape changed
   here; only the arrangement did. */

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
  const categoryNames = new Map(
    categories.map((category) => [category.id, category.name])
  );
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
            <FormField label="Brand">
              <select {...field("brandId")}>
                <option value="">Select brand</option>
                {brands
                  .filter((b) => b.isActive || b.id === form.brandId)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </select>
            </FormField>
            <FormField label="Category">
              <select {...field("categoryId")}>
                <option value="">Select category</option>
                {categories
                  .filter((c) => c.isActive || c.id === form.categoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.parentId
                        ? `${categoryNames.get(c.parentId)} / ${c.name}`
                        : c.name}
                    </option>
                  ))}
              </select>
            </FormField>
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
          <div className="form-columns-2">
            {showProductInventory ? (
              <FormField label="Low-stock threshold">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={form.simpleLowStockThreshold ?? ""}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      simpleLowStockThreshold:
                        event.target.value === ""
                          ? null
                          : Number(event.target.value),
                    })
                  }
                />
                <small className="block-muted">
                  Get notified when stock is at or below this quantity.
                </small>
              </FormField>
            ) : null}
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
          </div>
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={form.isFeatured || false}
              onChange={(e) =>
                setForm({ ...form, isFeatured: e.target.checked })
              }
            />{" "}
            Featured product
          </label>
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
              <textarea maxLength="10000" rows="8" {...field("description")} />
            </FormField>
            <small className="editor-textarea-count">
              Characters: {(form.description ?? "").length}
            </small>
          </div>
          <FormField label="Ingredients (optional)">
            <textarea maxLength="10000" rows="4" {...field("ingredients")} />
          </FormField>
          <FormField label="How to Use (optional)">
            <textarea maxLength="10000" rows="4" {...field("howToUse")} />
          </FormField>
          <FormField label="Warnings (optional)">
            <textarea maxLength="10000" rows="4" {...field("warnings")} />
          </FormField>
        </div>
      </section>
    </form>
  );
}
