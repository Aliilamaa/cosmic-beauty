export default function CatalogFilters({
  search,
  onSearch,
  searchPlaceholder = "Name, slug, or SKU",
  status = "",
  onStatus,
  categoryId = "",
  onCategory,
  categories = [],
  brandId = "",
  onBrand,
  brands = [],
  featured = "",
  onFeatured,
  stockState = "",
  onStockState,
}) {
  return (
    <div className="catalog-filters">
      <label>
        Search
        <input
          type="search"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={searchPlaceholder}
        />
      </label>
      {onStatus ? (
        <label>
          Status
          <select value={status} onChange={(e) => onStatus(e.target.value)}>
            <option value="">Draft and Active (default)</option>
            <option value="draft">Draft</option>
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        </label>
      ) : null}
      {onCategory ? (
        <label>
          Category
          <select
            value={categoryId}
            onChange={(event) => onCategory(event.target.value)}
          >
            <option value="">All categories</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {onBrand ? (
        <label>
          Brand
          <select
            value={brandId}
            onChange={(event) => onBrand(event.target.value)}
          >
            <option value="">All brands</option>
            {brands.map((brand) => (
              <option key={brand.id} value={brand.id}>
                {brand.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {onFeatured ? (
        <label>
          Featured
          <select
            value={featured}
            onChange={(event) => onFeatured(event.target.value)}
          >
            <option value="">All products</option>
            <option value="true">Featured</option>
            <option value="false">Not featured</option>
          </select>
        </label>
      ) : null}
      {onStockState ? (
        <label>
          Stock
          <select
            value={stockState}
            onChange={(event) => onStockState(event.target.value)}
          >
            <option value="">All stock states</option>
            <option value="in_stock">Available</option>
            <option value="low_stock">Low stock</option>
            <option value="sold_out">Sold out</option>
          </select>
        </label>
      ) : null}
    </div>
  );
}
