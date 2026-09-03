import FormField from "./FormField.jsx";
import CurrencyInput from "./CurrencyInput.jsx";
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
      className="panel stack-form"
      onSubmit={onSubmit}
    >
      <h2>Product basics</h2>
      <FormField
        label="Name"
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
      <div className="form-columns">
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
      <div className="form-columns">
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
            <CurrencyInput
              label="Base price (USD)"
              describedBy="base-price-help"
              optional
              value={form.basePriceCents}
              onChange={(basePriceCents) => {
                if (onBasePriceChange) onBasePriceChange(basePriceCents);
                else setForm({ ...form, basePriceCents });
              }}
            />
            <small id="base-price-help" className="block-muted">
              A skeletal Draft may leave this blank. A positive base price is
              required before a sellable item can be saved or the product
              activated.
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
          {setTypeLocked ? (
            <small className="block-muted">
              Return to Draft to change this.
            </small>
          ) : null}
        </FormField>
      </div>
      {showProductInventory ? (
        <div className="form-columns">
          <FormField
            label="Sale price (USD, optional)"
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
          <FormField label="Low-stock threshold (optional)">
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
          </FormField>
        </div>
      ) : null}
      <FormField label="Description">
        <textarea maxLength="10000" rows="5" {...field("description")} />
      </FormField>
      <FormField label="Ingredients (optional)">
        <textarea maxLength="10000" rows="3" {...field("ingredients")} />
      </FormField>
      <FormField label="How to Use (optional)">
        <textarea maxLength="10000" rows="3" {...field("howToUse")} />
      </FormField>
      <FormField label="Warnings (optional)">
        <textarea maxLength="10000" rows="3" {...field("warnings")} />
      </FormField>
      <label className="checkbox-field">
        <input
          type="checkbox"
          checked={form.isFeatured || false}
          onChange={(e) => setForm({ ...form, isFeatured: e.target.checked })}
        />{" "}
        Featured product
      </label>
    </form>
  );
}
