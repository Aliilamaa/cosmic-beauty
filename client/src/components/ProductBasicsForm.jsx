import FormField from "./FormField.jsx";
import CurrencyInput from "./CurrencyInput.jsx";
import { slugify } from "../utils/catalogForm.js";
export default function ProductBasicsForm({
  form,
  setForm,
  categories,
  brands,
  onSubmit,
  submitLabel = "Save basics",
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
  return (
    <form className="panel stack-form" onSubmit={onSubmit}>
      <h2>Product basics</h2>
      <FormField label="Name">
        <input
          required
          maxLength="160"
          {...field("name")}
          onBlur={() =>
            !form.slug && setForm({ ...form, slug: slugify(form.name) })
          }
        />
      </FormField>
      <FormField label="Public slug">
        <input required maxLength="200" {...field("slug")} />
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
      <FormField label="Base price (USD)">
        <CurrencyInput
          label="Base price (USD)"
          describedBy="base-price-help"
          optional
          value={form.basePriceCents}
          onChange={(basePriceCents) => setForm({ ...form, basePriceCents })}
        />
        <small id="base-price-help" className="block-muted">
          A skeletal Draft may leave this blank. A positive base price is
          required before variants can be saved or the product activated.
        </small>
      </FormField>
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
      <button>{submitLabel}</button>
    </form>
  );
}
