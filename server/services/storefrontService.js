import { slugify } from "../utils/catalogValidation.js";
import { AppError } from "../utils/appError.js";
import { MAX_PRICE_CENTS } from "../utils/pricing.js";
import { PUBLIC_AVAILABLE_QUANTITY_SQL } from "../utils/storefrontAvailabilitySql.js";
import { createRecommendationService } from "./recommendationService.js";

const FEATURED_LIMIT = 5;
const DISCOVERY_LIMIT = 10;
const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 48;
const SHOP_SORTS = new Set([
  "recommended",
  "newest",
  "price-asc",
  "price-desc",
  "name",
  "best-selling",
]);

const PRICING_JOIN_SQL = `
  LEFT JOIN LATERAL (
    SELECT min(variant.regular_price_cents) minimum_regular_price_cents,
           max(variant.regular_price_cents) maximum_regular_price_cents,
           min(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) minimum_price_cents,
           max(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) maximum_price_cents,
           COALESCE(bool_or(variant.sale_price_cents IS NOT NULL),false) has_sale
    FROM product_variants variant
    WHERE variant.product_id=product.id AND variant.is_active
  ) pricing ON true
`;
const MINIMUM_PRICE_SQL = `CASE WHEN product.sellable_mode='configurable'
  THEN pricing.minimum_price_cents
  ELSE COALESCE(product.simple_sale_price_cents,product.base_price_cents) END`;
const MAXIMUM_PRICE_SQL = `CASE WHEN product.sellable_mode='configurable'
  THEN pricing.maximum_price_cents
  ELSE COALESCE(product.simple_sale_price_cents,product.base_price_cents) END`;

function imageView(row, prefix = "primary_image") {
  const id = row[`${prefix}_id`];
  return id
    ? {
        id,
        version: row[`${prefix}_version`],
        altText: row[`${prefix}_alt_text`],
      }
    : null;
}

function shuffle(values, random) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

function brandSlugs(rows) {
  const bases = rows.map((row) => slugify(row.name));
  const counts = new Map();
  for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
  return new Map(
    rows.map((row, index) => [
      row.id,
      counts.get(bases[index]) === 1
        ? bases[index]
        : `${bases[index]}-${String(row.id).slice(0, 8)}`,
    ])
  );
}

function categoryViews(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const resolved = new Map();
  function resolve(row, visiting = new Set()) {
    if (resolved.has(row.id)) return resolved.get(row.id);
    if (visiting.has(row.id)) return null;
    visiting.add(row.id);
    const parent = row.parent_id ? byId.get(row.parent_id) : null;
    const parentView = parent ? resolve(parent, visiting) : null;
    const view = {
      id: row.id,
      name: row.name,
      slug: parentView
        ? `${parentView.slug}-${slugify(row.name)}`
        : slugify(row.name),
      parentSlug: parentView?.slug ?? null,
      displayOrder: row.display_order,
    };
    visiting.delete(row.id);
    resolved.set(row.id, view);
    return view;
  }
  return rows.map((row) => resolve(row)).filter(Boolean);
}

function publicStoreDetails(row) {
  return row
    ? {
        supportEmail: row.support_email,
        businessPhone: row.business_phone,
        instagramUrl: row.instagram_url,
      }
    : null;
}

function galleryImageView(row) {
  return {
    id: row.id,
    version: row.version,
    altText: row.alt_text,
  };
}

function publicNotFound() {
  throw new AppError(404, "Product not found", "STOREFRONT_PRODUCT_NOT_FOUND");
}

function forProductAlias(sql, alias) {
  return sql.replace(/\bproduct\./g, `${alias}.`);
}

function invalidShopQuery(message) {
  throw new AppError(400, message, "INVALID_STOREFRONT_FILTER");
}

function singleQueryValue(value, name) {
  if (
    Array.isArray(value) ||
    (value !== undefined && typeof value !== "string")
  )
    invalidShopQuery(`Invalid ${name}.`);
  return value;
}

function positiveInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(value)) invalidShopQuery("Invalid pagination.");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum)
    invalidShopQuery("Invalid pagination.");
  return parsed;
}

function usdToCents(value, name) {
  if (value === undefined || value === "") return null;
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value))
    invalidShopQuery(`Invalid ${name}.`);
  const [dollars, fraction = ""] = value.split(".");
  const cents = BigInt(dollars) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents > BigInt(MAX_PRICE_CENTS)) invalidShopQuery(`Invalid ${name}.`);
  return Number(cents);
}

function parseShopFilters(input = {}) {
  const q = (singleQueryValue(input.q, "search") ?? "").trim();
  if (q.length > 100)
    invalidShopQuery("Search must be 100 characters or fewer.");
  const category = (singleQueryValue(input.category, "category") ?? "").trim();
  const brand = (singleQueryValue(input.brand, "brand") ?? "").trim();
  const minPriceRaw = singleQueryValue(input.minPrice, "minimum price");
  const maxPriceRaw = singleQueryValue(input.maxPrice, "maximum price");
  const minPriceCents = usdToCents(minPriceRaw, "minimum price");
  const maxPriceCents = usdToCents(maxPriceRaw, "maximum price");
  if (
    minPriceCents !== null &&
    maxPriceCents !== null &&
    minPriceCents > maxPriceCents
  )
    invalidShopQuery("Minimum price cannot exceed maximum price.");
  const requestedSort = (
    singleQueryValue(input.sort, "sort") ?? "recommended"
  ).trim();
  if (!SHOP_SORTS.has(requestedSort)) invalidShopQuery("Invalid sort.");
  return {
    q,
    category,
    brand,
    minPriceRaw: minPriceRaw || "",
    maxPriceRaw: maxPriceRaw || "",
    minPriceCents,
    maxPriceCents,
    sort: requestedSort,
    page: positiveInteger(singleQueryValue(input.page, "page"), 1),
    limit: positiveInteger(
      singleQueryValue(input.limit, "limit"),
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE
    ),
  };
}

function productView(row, resolvedBrandSlugs) {
  const configurable = row.sellable_mode === "configurable";
  const minimumRegularPriceCents = configurable
    ? row.minimum_regular_price_cents
    : row.base_price_cents;
  const maximumRegularPriceCents = configurable
    ? row.maximum_regular_price_cents
    : row.base_price_cents;
  const minimumPriceCents = configurable
    ? row.minimum_price_cents
    : (row.simple_sale_price_cents ?? row.base_price_cents);
  const maximumPriceCents = configurable
    ? row.maximum_price_cents
    : (row.simple_sale_price_cents ?? row.base_price_cents);
  return {
    slug: row.slug,
    name: row.name,
    brand: row.brand_name
      ? {
          name: row.brand_name,
          slug: resolvedBrandSlugs.get(row.brand_id),
        }
      : null,
    sellableMode: row.sellable_mode,
    setType: row.set_type,
    actionType: configurable ? "choose_options" : "add_to_cart",
    minimumRegularPriceCents,
    maximumRegularPriceCents,
    minimumPriceCents,
    maximumPriceCents,
    onSale:
      row.has_sale === true || minimumPriceCents < minimumRegularPriceCents,
    primaryImage: imageView(row),
  };
}

export function createStorefrontService({ pool, random = Math.random }) {
  async function getLanding() {
    const [eligibleResult, categoryResult, brandResult, storeResult] =
      await Promise.all([
        pool.query(`
          SELECT product.slug,product.name,product.brand_id,brand.name brand_name,
                 product.category_id,category.parent_id category_parent_id,
                 product.sellable_mode,product.set_type,product.base_price_cents,
                 product.simple_sale_price_cents,product.is_featured,
                 product.first_published_at,
                 image.id primary_image_id,image.version primary_image_version,
                 image.alt_text primary_image_alt_text,
                 pricing.minimum_regular_price_cents,
                 pricing.maximum_regular_price_cents,
                 pricing.minimum_price_cents,pricing.maximum_price_cents,
                 pricing.has_sale,
                 (${PUBLIC_AVAILABLE_QUANTITY_SQL})::integer available_quantity
          FROM catalog_products product
          LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
          LEFT JOIN catalog_categories category ON category.id=product.category_id
          LEFT JOIN LATERAL (
            SELECT product_image.id,product_image.version,product_image.alt_text
            FROM product_images product_image
            WHERE product_image.product_id=product.id
              AND product_image.archived_at IS NULL
            ORDER BY product_image.display_order,product_image.created_at
            LIMIT 1
          ) image ON true
          LEFT JOIN LATERAL (
            SELECT min(variant.regular_price_cents) minimum_regular_price_cents,
                   max(variant.regular_price_cents) maximum_regular_price_cents,
                   min(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) minimum_price_cents,
                   max(COALESCE(variant.sale_price_cents,variant.regular_price_cents)) maximum_price_cents,
                   COALESCE(bool_or(variant.sale_price_cents IS NOT NULL),false) has_sale
            FROM product_variants variant
            WHERE variant.product_id=product.id AND variant.is_active
          ) pricing ON true
          WHERE product.status='active'
            AND (${PUBLIC_AVAILABLE_QUANTITY_SQL}) > 0
          ORDER BY product.first_published_at DESC,product.slug
        `),
        pool.query(`
          SELECT category.id,category.name,category.parent_id,
                 category.display_order,parent.name parent_name
          FROM catalog_categories category
          LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
          WHERE category.is_active
          ORDER BY category.parent_id NULLS FIRST,category.display_order,
                   category.normalized_name
        `),
        pool.query(
          "SELECT id,name FROM catalog_brands WHERE is_active ORDER BY normalized_name"
        ),
        pool.query(
          "SELECT support_email,business_phone,instagram_url FROM store_details WHERE id=1"
        ),
      ]);

    const representedBrandIds = new Set(
      eligibleResult.rows.map((row) => row.brand_id).filter(Boolean)
    );
    const representedBrands = brandResult.rows.filter((row) =>
      representedBrandIds.has(row.id)
    );
    const resolvedBrandSlugs = brandSlugs(representedBrands);
    const products = eligibleResult.rows.map((row) => ({
      ...productView(row, resolvedBrandSlugs),
      categoryId: row.category_id,
      categoryParentId: row.category_parent_id,
      isFeatured: row.is_featured,
      firstPublishedAt: row.first_published_at,
    }));
    const featuredProducts = products
      .filter((product) => product.isFeatured)
      .slice(0, FEATURED_LIMIT);
    const discoveryProducts = shuffle(products, random).slice(
      0,
      DISCOVERY_LIMIT
    );
    const heroSlides = products
      .filter((product) => product.primaryImage)
      .slice(0, FEATURED_LIMIT)
      .map(({ slug, name, primaryImage }) => ({ slug, name, primaryImage }));

    const categoryRows = categoryResult.rows;
    const categoryById = new Map(categoryRows.map((row) => [row.id, row]));
    const categories = categoryViews(categoryRows).map((category) => {
      const representative = products.find((product) => {
        let current = categoryById.get(product.categoryId);
        while (current) {
          if (current.id === category.id) return Boolean(product.primaryImage);
          current = current.parent_id
            ? categoryById.get(current.parent_id)
            : null;
        }
        return false;
      });
      return {
        name: category.name,
        slug: category.slug,
        parentSlug: category.parentSlug,
        displayOrder: category.displayOrder,
        representativeImage: representative?.primaryImage ?? null,
      };
    });

    const cleanProduct = ({
      categoryId: _categoryId,
      categoryParentId: _categoryParentId,
      isFeatured: _isFeatured,
      firstPublishedAt: _firstPublishedAt,
      ...product
    }) => product;
    const cleanFeatured = featuredProducts.map(cleanProduct);
    const cleanDiscovery = discoveryProducts.map(cleanProduct);

    return {
      categories,
      brands: representedBrands.map((brand) => ({
        name: brand.name,
        slug: resolvedBrandSlugs.get(brand.id),
      })),
      featuredProducts: cleanFeatured,
      discoveryProducts: cleanDiscovery,
      heroSlides,
      storeDetails: publicStoreDetails(storeResult.rows[0]),
    };
  }

  async function getProducts(input) {
    const filters = parseShopFilters(input);
    const [categoryResult, brandResult, storeResult, priceRangeResult] =
      await Promise.all([
        pool.query(`
          SELECT id,name,parent_id,display_order
          FROM catalog_categories
          WHERE is_active
          ORDER BY parent_id NULLS FIRST,display_order,normalized_name
        `),
        pool.query(`
          SELECT brand.id,brand.name
          FROM catalog_brands brand
          WHERE brand.is_active AND EXISTS (
            SELECT 1 FROM catalog_products product
            WHERE product.brand_id=brand.id AND product.status='active'
              AND (${PUBLIC_AVAILABLE_QUANTITY_SQL}) > 0
          )
          ORDER BY brand.normalized_name
        `),
        pool.query(
          "SELECT support_email,business_phone,instagram_url FROM store_details WHERE id=1"
        ),
        pool.query(`
          SELECT min(${MINIMUM_PRICE_SQL}) minimum_price_cents,
                 max(${MAXIMUM_PRICE_SQL}) maximum_price_cents
          FROM catalog_products product
          ${PRICING_JOIN_SQL}
          WHERE product.status='active'
            AND (${PUBLIC_AVAILABLE_QUANTITY_SQL}) > 0
        `),
      ]);

    const internalCategories = categoryViews(categoryResult.rows);
    const categoryBySlug = new Map(
      internalCategories.map((category) => [category.slug, category])
    );
    const resolvedBrandSlugs = brandSlugs(brandResult.rows);
    const internalBrands = brandResult.rows.map((brand) => ({
      id: brand.id,
      name: brand.name,
      slug: resolvedBrandSlugs.get(brand.id),
    }));
    const brandBySlug = new Map(
      internalBrands.map((brand) => [brand.slug, brand])
    );
    const selectedCategory = filters.category
      ? categoryBySlug.get(filters.category)
      : null;
    const selectedBrand = filters.brand ? brandBySlug.get(filters.brand) : null;

    const values = [];
    const parameter = (value) => {
      values.push(value);
      return `$${values.length}`;
    };
    const conditions = [
      "product.status='active'",
      `(${PUBLIC_AVAILABLE_QUANTITY_SQL}) > 0`,
    ];
    if (filters.q) {
      const search = parameter(filters.q);
      conditions.push(`(
        position(lower(${search}) in lower(product.name)) > 0 OR
        position(lower(${search}) in lower(COALESCE(product.description,''))) > 0 OR
        position(lower(${search}) in lower(COALESCE(brand.name,''))) > 0 OR
        EXISTS (
          WITH RECURSIVE ancestors AS (
            SELECT id,name,parent_id FROM catalog_categories
            WHERE id=product.category_id AND is_active
            UNION ALL
            SELECT parent.id,parent.name,parent.parent_id
            FROM catalog_categories parent
            JOIN ancestors child ON child.parent_id=parent.id
            WHERE parent.is_active
          )
          SELECT 1 FROM ancestors
          WHERE position(lower(${search}) in lower(name)) > 0
        )
      )`);
    }
    if (filters.category) {
      if (!selectedCategory) conditions.push("false");
      else {
        const categoryId = parameter(selectedCategory.id);
        conditions.push(`product.category_id IN (
          WITH RECURSIVE descendants AS (
            SELECT id FROM catalog_categories WHERE id=${categoryId} AND is_active
            UNION ALL
            SELECT child.id FROM catalog_categories child
            JOIN descendants parent ON child.parent_id=parent.id
            WHERE child.is_active
          )
          SELECT id FROM descendants
        )`);
      }
    }
    if (filters.brand) {
      if (!selectedBrand) conditions.push("false");
      else conditions.push(`product.brand_id=${parameter(selectedBrand.id)}`);
    }
    if (filters.minPriceCents !== null)
      conditions.push(
        `${MAXIMUM_PRICE_SQL} >= ${parameter(filters.minPriceCents)}`
      );
    if (filters.maxPriceCents !== null)
      conditions.push(
        `${MINIMUM_PRICE_SQL} <= ${parameter(filters.maxPriceCents)}`
      );

    const whereSql = conditions.join(" AND ");
    const orderSql = {
      recommended: "product.first_published_at DESC,product.slug",
      newest: "product.first_published_at DESC,product.slug",
      "best-selling": "product.first_published_at DESC,product.slug",
      "price-asc": `${MINIMUM_PRICE_SQL} ASC,product.slug`,
      "price-desc": `${MINIMUM_PRICE_SQL} DESC,product.slug`,
      name: "product.normalized_name,product.slug",
    }[filters.sort];
    const countSql = `
      SELECT count(*)::integer total
      FROM catalog_products product
      LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
      ${PRICING_JOIN_SQL}
      WHERE ${whereSql}
    `;
    const pageValues = [
      ...values,
      filters.limit,
      (filters.page - 1) * filters.limit,
    ];
    const pageSql = `
      SELECT product.slug,product.name,product.brand_id,brand.name brand_name,
             product.sellable_mode,product.set_type,product.base_price_cents,
             product.simple_sale_price_cents,
             image.id primary_image_id,image.version primary_image_version,
             image.alt_text primary_image_alt_text,
             pricing.minimum_regular_price_cents,
             pricing.maximum_regular_price_cents,
             pricing.minimum_price_cents,pricing.maximum_price_cents,
             pricing.has_sale
      FROM catalog_products product
      LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
      LEFT JOIN LATERAL (
        SELECT product_image.id,product_image.version,product_image.alt_text
        FROM product_images product_image
        WHERE product_image.product_id=product.id
          AND product_image.archived_at IS NULL
        ORDER BY product_image.display_order,product_image.created_at
        LIMIT 1
      ) image ON true
      ${PRICING_JOIN_SQL}
      WHERE ${whereSql}
      ORDER BY ${orderSql}
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}
    `;
    const [countResult, productResult] = await Promise.all([
      pool.query(countSql, values),
      pool.query(pageSql, pageValues),
    ]);
    const total = countResult.rows[0]?.total ?? 0;
    return {
      products: productResult.rows.map((row) =>
        productView(row, resolvedBrandSlugs)
      ),
      pagination: {
        total,
        page: filters.page,
        limit: filters.limit,
        totalPages: total ? Math.ceil(total / filters.limit) : 0,
      },
      filters: {
        categories: internalCategories.map(
          ({ id: _id, ...category }) => category
        ),
        brands: internalBrands.map(({ id: _id, ...brand }) => brand),
        priceRange: {
          minimumPriceCents:
            priceRangeResult.rows[0]?.minimum_price_cents ?? null,
          maximumPriceCents:
            priceRangeResult.rows[0]?.maximum_price_cents ?? null,
        },
      },
      appliedFilters: {
        q: filters.q,
        category: filters.category
          ? {
              slug: filters.category,
              name: selectedCategory?.name ?? null,
            }
          : null,
        brand: filters.brand
          ? { slug: filters.brand, name: selectedBrand?.name ?? null }
          : null,
        minPrice: filters.minPriceRaw,
        maxPrice: filters.maxPriceRaw,
        sort: filters.sort,
      },
      notice:
        filters.sort === "best-selling"
          ? "Best Sellers ranking is coming soon. Showing recommended products."
          : null,
      storeDetails: publicStoreDetails(storeResult.rows[0]),
    };
  }

  async function getProduct(slug) {
    if (typeof slug !== "string" || !slug.trim() || slug.length > 160)
      publicNotFound();
    const client = await pool.connect();
    try {
      await client.query(
        "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
      );
      const productResult = await client.query(
        `SELECT product.id,product.slug,product.name,product.brand_id,
                brand.name brand_name,product.category_id,product.description,
                product.ingredients,product.how_to_use,product.warnings,
                product.sellable_mode,product.set_type,product.base_price_cents,
                product.simple_sale_price_cents,
                pricing.minimum_regular_price_cents,
                pricing.maximum_regular_price_cents,
                pricing.minimum_price_cents,pricing.maximum_price_cents,
                pricing.has_sale,
                (${PUBLIC_AVAILABLE_QUANTITY_SQL})::integer available_quantity
           FROM catalog_products product
           LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
           ${PRICING_JOIN_SQL}
          WHERE product.slug=$1 AND product.status='active'
            AND (${PUBLIC_AVAILABLE_QUANTITY_SQL}) > 0`,
        [slug.trim()]
      );
      if (!productResult.rowCount) publicNotFound();
      const row = productResult.rows[0];
      const [
        categoriesResult,
        brandsResult,
        factsResult,
        imagesResult,
        optionsResult,
        variantsResult,
        componentsResult,
        completeLookResult,
        storeResult,
      ] = await Promise.all([
        client.query(`SELECT id,name,parent_id,display_order FROM catalog_categories
          WHERE is_active ORDER BY parent_id NULLS FIRST,display_order,normalized_name`),
        client.query(`SELECT id,name FROM catalog_brands WHERE is_active
          ORDER BY normalized_name`),
        client.query(
          `SELECT label,value FROM product_quick_facts
          WHERE product_id=$1 ORDER BY display_order`,
          [row.id]
        ),
        client.query(
          `SELECT id,version,alt_text FROM product_images
          WHERE product_id=$1 AND archived_at IS NULL AND purged_at IS NULL
          ORDER BY display_order,created_at`,
          [row.id]
        ),
        client.query(
          `SELECT type.id type_id,type.name,type.display_order type_order,
                 value.id value_id,value.value,value.display_order value_order
            FROM product_option_types type
            JOIN product_option_values value ON value.option_type_id=type.id
           WHERE type.product_id=$1 AND type.is_active AND value.is_active
           ORDER BY type.display_order,type.normalized_name,
                    value.display_order,value.normalized_value`,
          [row.id]
        ),
        client.query(
          `SELECT variant.id,variant.regular_price_cents,variant.sale_price_cents,
                 variant.gallery_image_id image_id,
                 COALESCE(level.available_quantity,0)>0 available,
                 assignment.option_type_id,assignment.option_value_id
            FROM product_variants variant
            JOIN variant_option_values assignment ON assignment.variant_id=variant.id
            LEFT JOIN inventory_levels level ON level.variant_id=variant.id
           WHERE variant.product_id=$1 AND variant.is_active
           ORDER BY variant.created_at,variant.id,assignment.option_type_id`,
          [row.id]
        ),
        client.query(
          `SELECT relation.required_quantity,relation.display_order,
                 component.name product_name,image.id primary_image_id,
                 image.version primary_image_version,image.alt_text primary_image_alt_text,
                 string_agg(type.name || ' = ' || value.value, ', '
                   ORDER BY type.display_order,value.display_order) selection_label
            FROM product_set_components relation
            JOIN catalog_skus registry ON registry.sku=relation.component_sku
            LEFT JOIN catalog_products simple ON simple.id=registry.product_id
            LEFT JOIN product_variants variant ON variant.id=registry.variant_id
            JOIN catalog_products component ON component.id=COALESCE(simple.id,variant.product_id)
            LEFT JOIN variant_option_values assignment ON assignment.variant_id=variant.id
            LEFT JOIN product_option_types type ON type.id=assignment.option_type_id
            LEFT JOIN product_option_values value ON value.id=assignment.option_value_id
            LEFT JOIN LATERAL (
              SELECT product_image.id,product_image.version,product_image.alt_text
                FROM product_images product_image
               WHERE product_image.product_id=component.id
                 AND product_image.archived_at IS NULL AND product_image.purged_at IS NULL
               ORDER BY product_image.display_order,product_image.created_at LIMIT 1
            ) image ON true
           WHERE relation.set_product_id=$1
           GROUP BY relation.required_quantity,relation.display_order,component.name,
                    image.id,image.version,image.alt_text
           ORDER BY relation.display_order`,
          [row.id]
        ),
        client.query(
          `SELECT related.slug,related.name,related.brand_id,
                 brand.name brand_name,related.sellable_mode,related.set_type,
                 related.base_price_cents,related.simple_sale_price_cents,
                 image.id primary_image_id,image.version primary_image_version,
                 image.alt_text primary_image_alt_text,
                 pricing.minimum_regular_price_cents,
                 pricing.maximum_regular_price_cents,
                 pricing.minimum_price_cents,pricing.maximum_price_cents,pricing.has_sale
            FROM product_complete_look relation
            JOIN catalog_products related ON related.id=relation.related_product_id
            LEFT JOIN catalog_brands brand ON brand.id=related.brand_id
            LEFT JOIN LATERAL (
              SELECT product_image.id,product_image.version,product_image.alt_text
                FROM product_images product_image
               WHERE product_image.product_id=related.id
                 AND product_image.archived_at IS NULL AND product_image.purged_at IS NULL
               ORDER BY product_image.display_order,product_image.created_at LIMIT 1
            ) image ON true
            ${forProductAlias(PRICING_JOIN_SQL, "related")}
           WHERE relation.product_id=$1 AND related.id<>$1
             AND related.status='active' AND (${forProductAlias(PUBLIC_AVAILABLE_QUANTITY_SQL, "related")})>0
           ORDER BY relation.display_order`,
          [row.id]
        ),
        client.query(`SELECT support_email,business_phone,instagram_url
          FROM store_details WHERE id=1`),
      ]);

      const categoryList = categoryViews(categoriesResult.rows);
      const categoryById = new Map(
        categoryList.map((category) => [category.id, category])
      );
      const categoryRowsById = new Map(
        categoriesResult.rows.map((category) => [category.id, category])
      );
      const breadcrumb = [];
      let category = categoryRowsById.get(row.category_id);
      const visited = new Set();
      while (category && !visited.has(category.id)) {
        visited.add(category.id);
        const view = categoryById.get(category.id);
        if (view) breadcrumb.unshift({ name: view.name, slug: view.slug });
        category = category.parent_id
          ? categoryRowsById.get(category.parent_id)
          : null;
      }
      const resolvedBrandSlugs = brandSlugs(brandsResult.rows);
      const baseView = productView(row, resolvedBrandSlugs);
      const optionTypes = [];
      for (const option of optionsResult.rows) {
        let type = optionTypes.find(({ id }) => id === option.type_id);
        if (!type) {
          type = { id: option.type_id, name: option.name, values: [] };
          optionTypes.push(type);
        }
        type.values.push({ id: option.value_id, value: option.value });
      }
      const variantsByKey = new Map();
      for (const variant of variantsResult.rows) {
        const key = variant.id;
        let item = variantsByKey.get(key);
        if (!item) {
          item = {
            selections: {},
            regularPriceCents: variant.regular_price_cents,
            salePriceCents: variant.sale_price_cents,
            available: variant.available,
            imageId: variant.image_id,
          };
          variantsByKey.set(key, item);
        }
        item.selections[variant.option_type_id] = variant.option_value_id;
      }

      const recommendationService = createRecommendationService({
        pool: client,
      });
      const ranked = await recommendationService.getSimilarProducts(row.id, {
        publicOnly: true,
      });
      let similarRows = [];
      if (ranked.length) {
        const similarResult = await client.query(
          `SELECT candidate.id,candidate.slug,candidate.name,candidate.brand_id,brand.name brand_name,
                  candidate.sellable_mode,candidate.set_type,candidate.base_price_cents,
                  candidate.simple_sale_price_cents,
                  image.id primary_image_id,image.version primary_image_version,
                  image.alt_text primary_image_alt_text,
                  pricing.minimum_regular_price_cents,
                  pricing.maximum_regular_price_cents,
                  pricing.minimum_price_cents,pricing.maximum_price_cents,pricing.has_sale
             FROM catalog_products candidate
             LEFT JOIN catalog_brands brand ON brand.id=candidate.brand_id
             LEFT JOIN LATERAL (SELECT product_image.id,product_image.version,product_image.alt_text
               FROM product_images product_image WHERE product_image.product_id=candidate.id
               AND product_image.archived_at IS NULL AND product_image.purged_at IS NULL
               ORDER BY product_image.display_order,product_image.created_at LIMIT 1) image ON true
             ${forProductAlias(PRICING_JOIN_SQL, "candidate")}
            WHERE candidate.id=ANY($1::uuid[]) AND candidate.status='active'
              AND (${forProductAlias(PUBLIC_AVAILABLE_QUANTITY_SQL, "candidate")})>0`,
          [ranked.map(({ id }) => id)]
        );
        const rank = new Map(ranked.map(({ id }, index) => [id, index]));
        similarRows = similarResult.rows.sort(
          (a, b) => rank.get(a.id) - rank.get(b.id)
        );
      }
      await client.query("COMMIT");
      return {
        product: {
          ...baseView,
          description: row.description,
          ingredients: row.ingredients,
          howToUse: row.how_to_use,
          warnings: row.warnings,
          available: true,
          categoryBreadcrumb: breadcrumb,
          quickFacts: factsResult.rows.map(({ label, value }) => ({
            label,
            value,
          })),
          gallery: imagesResult.rows.map(galleryImageView),
          optionTypes: row.sellable_mode === "configurable" ? optionTypes : [],
          variations:
            row.sellable_mode === "configurable"
              ? [...variantsByKey.values()]
              : [],
          setComponents:
            row.set_type === "custom"
              ? componentsResult.rows.map((item) => ({
                  displayName: item.selection_label
                    ? `${item.product_name} — ${item.selection_label}`
                    : item.product_name,
                  requiredQuantity: item.required_quantity,
                  primaryImage: imageView(item),
                }))
              : [],
        },
        completeLook: completeLookResult.rows.map((item) =>
          productView(item, resolvedBrandSlugs)
        ),
        similarProducts: similarRows.map((item) =>
          productView(item, resolvedBrandSlugs)
        ),
        navigation: {
          categories: categoryList.map(({ id: _id, ...item }) => item),
          brands: brandsResult.rows.map((brand) => ({
            name: brand.name,
            slug: resolvedBrandSlugs.get(brand.id),
          })),
        },
        storeDetails: publicStoreDetails(storeResult.rows[0]),
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return { getLanding, getProducts, getProduct };
}
