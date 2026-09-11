import { AppError } from "../utils/appError.js";
import { MAX_PRICE_CENTS } from "../utils/pricing.js";
import { PUBLIC_AVAILABLE_QUANTITY_SQL } from "../utils/storefrontAvailabilitySql.js";
import {
  publicBrandSlugs,
  publicCategoryViews,
  publicStoreDetails,
} from "../utils/storefrontProjections.js";
import {
  BRAND_LOGO_COLUMNS,
  BRAND_LOGO_JOIN,
} from "./catalogBrandProjection.js";
import {
  PUBLIC_MAXIMUM_PRICE_SQL,
  PUBLIC_MINIMUM_PRICE_SQL,
  PUBLIC_PRICING_JOIN_SQL,
  storefrontSqlForProductAlias,
} from "../utils/storefrontPricingSql.js";
import { createRecommendationService } from "./recommendationService.js";
import { categoryDescendantIdsSql } from "../utils/catalogCategorySql.js";

const HERO_SLIDE_LIMIT = 5;
const DISCOVERY_LIMIT = 10;
const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 48;
const SHOP_SORTS = new Set([
  "recommended",
  "newest",
  "price-asc",
  "price-desc",
  "name",
]);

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

/**
 * The absolute quantity a customer may put on one Cart line, for one selected
 * sellable. It is the same figure the Cart already returns as
 * effectiveQuantity + remainingQuantity, published here so the Product page
 * can refuse an impossible quantity before the basket is ever involved.
 *
 * Bounded by the basket's own per-line cap, so a well-stocked product never
 * publishes a warehouse total; below that cap it equals remaining stock,
 * which is exactly what the approved "N items remaining" UX already shows.
 * Deliberately absent from the listing projections, which stay stock-free.
 */
const MAX_LINE_QUANTITY = 99;
function quantityCeiling(availableQuantity) {
  const units = Number(availableQuantity);
  return Number.isFinite(units)
    ? Math.max(0, Math.min(MAX_LINE_QUANTITY, Math.floor(units)))
    : 0;
}

function shuffle(values, random) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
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
  const allowedKeys = new Set([
    "q",
    "category",
    "brand",
    "minPrice",
    "maxPrice",
    "sort",
    "page",
    "limit",
  ]);
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !allowedKeys.has(key))
  )
    invalidShopQuery("Unsupported storefront filter.");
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

export function productView(row, resolvedBrandSlugs) {
  const configurable = row.sellable_mode === "configurable";
  const customSet = row.set_type === "custom";
  const minimumRegularPriceCents = customSet
    ? row.minimum_price_cents
    : configurable
      ? row.minimum_regular_price_cents
      : row.base_price_cents;
  const maximumRegularPriceCents = customSet
    ? row.maximum_price_cents
    : configurable
      ? row.maximum_regular_price_cents
      : row.base_price_cents;
  const minimumPriceCents = customSet
    ? row.minimum_price_cents
    : configurable
      ? row.minimum_price_cents
      : (row.simple_sale_price_cents ?? row.base_price_cents);
  const maximumPriceCents = customSet
    ? row.maximum_price_cents
    : configurable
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
    customSetPricingMode: row.custom_set_pricing_mode ?? null,
    actionType: configurable || customSet ? "choose_options" : "add_to_cart",
    minimumRegularPriceCents,
    maximumRegularPriceCents,
    minimumPriceCents,
    maximumPriceCents,
    onSale:
      !customSet &&
      (row.has_sale === true || minimumPriceCents < minimumRegularPriceCents),
    // Availability is derived from the one authoritative computation in
    // PUBLIC_AVAILABLE_QUANTITY_SQL, which already understands simple
    // products, configurable variants, Ready Sets and Custom Sets.
    available: Number.isInteger(row.available_quantity)
      ? row.available_quantity > 0
      : null,
    // The basket ceiling for this row, on the same terms as product detail's
    // own maxQuantity (see quantityCeiling): capped at the basket's 99-unit
    // rule, never a warehouse total, no reserved/history data. Configurable
    // and Custom Set publish none -- their row figure is a rollup across
    // variants or components, not one purchasable quantity; each gets its
    // real ceiling only once a variant is matched or components are chosen,
    // which detail already handles and a browse card cannot.
    maxQuantity:
      configurable || customSet
        ? null
        : quantityCeiling(row.available_quantity),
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
                 product.sellable_mode,product.set_type,product.base_price_cents,product.custom_set_pricing_mode,
                 product.simple_sale_price_cents,product.is_featured,
                 product.first_published_at,
                 image.id primary_image_id,image.version primary_image_version,
                 image.alt_text primary_image_alt_text,
                 pricing.minimum_regular_price_cents,
                 pricing.maximum_regular_price_cents,
                 ${PUBLIC_MINIMUM_PRICE_SQL} minimum_price_cents,
                 ${PUBLIC_MAXIMUM_PRICE_SQL} maximum_price_cents,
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
          ${PUBLIC_PRICING_JOIN_SQL}
          WHERE product.status='active'
            AND (${PUBLIC_AVAILABLE_QUANTITY_SQL}) > 0
          ORDER BY product.first_published_at DESC,product.slug
        `),
        pool.query(`
          SELECT category.id,category.name,category.parent_id,category.image_id,
                 category.display_order,parent.name parent_name
          FROM catalog_categories category
          LEFT JOIN catalog_categories parent ON parent.id=category.parent_id
          WHERE category.is_active
          ORDER BY category.parent_id NULLS FIRST,category.display_order,
                   category.normalized_name
        `),
        pool.query(
          `SELECT brand.id,brand.name,${BRAND_LOGO_COLUMNS}
           FROM catalog_brands brand
           ${BRAND_LOGO_JOIN}
           WHERE brand.is_active
           ORDER BY brand.normalized_name`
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
    const resolvedBrandSlugs = publicBrandSlugs(representedBrands);
    const products = eligibleResult.rows.map((row) => ({
      ...productView(row, resolvedBrandSlugs),
      categoryId: row.category_id,
      categoryParentId: row.category_parent_id,
      isFeatured: row.is_featured,
      firstPublishedAt: row.first_published_at,
    }));
    // Featured is an Admin-controlled label, not a fixed-size merchandising
    // slot. Preserve the eligible query's deterministic order and return every
    // matching product so the landing carousel can render the complete set.
    const featuredProducts = products.filter((product) => product.isFeatured);
    const discoveryProducts = shuffle(products, random).slice(
      0,
      DISCOVERY_LIMIT
    );
    const heroSlides = products
      .filter((product) => product.primaryImage)
      .slice(0, HERO_SLIDE_LIMIT)
      .map(({ slug, name, primaryImage }) => ({ slug, name, primaryImage }));

    const categories = publicCategoryViews(categoryResult.rows);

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
      /* Logo-only tile data. `logo` follows the same three-field shape the
         admin Brand response already uses (id + altText, never a storage
         key), so the two surfaces stay recognisably the same feature. */
      brands: representedBrands.map((brand) => ({
        name: brand.name,
        slug: resolvedBrandSlugs.get(brand.id),
        logo: brand.logo_id
          ? { id: brand.logo_id, altText: brand.logo_alt_text }
          : null,
      })),
      featuredProducts: cleanFeatured,
      discoveryProducts: cleanDiscovery,
      heroSlides,
      storeDetails: publicStoreDetails(storeResult.rows[0]),
    };
  }

  async function getProducts(input) {
    const filters = parseShopFilters(input);
    const client = await pool.connect();
    try {
      await client.query(
        "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
      );
      const categoryResult = await client.query(`
          SELECT id,name,parent_id,display_order,image_id
          FROM catalog_categories
          WHERE is_active
          ORDER BY parent_id NULLS FIRST,display_order,normalized_name
        `);
      /* Every active brand, not the ones a filter would offer. This set only
         resolves identity -- name -> public slug, and the `brand` filter's
         slug -> id -- so it has to cover every brand a returned product can
         carry, including one whose products are all sold out (Shop lists
         those). The choice list customers see is the category-aware facet
         built further down, after the filter conditions exist. */
      const brandResult = await client.query(`
          SELECT brand.id,brand.name
          FROM catalog_brands brand
          WHERE brand.is_active
          ORDER BY brand.normalized_name
        `);
      const storeResult = await client.query(
        "SELECT support_email,business_phone,instagram_url FROM store_details WHERE id=1"
      );
      const priceRangeResult = await client.query(`
          SELECT min(${PUBLIC_MINIMUM_PRICE_SQL}) minimum_price_cents,
                 max(${PUBLIC_MAXIMUM_PRICE_SQL}) maximum_price_cents
          FROM catalog_products product
          ${PUBLIC_PRICING_JOIN_SQL}
          WHERE product.status='active'
            AND (${PUBLIC_AVAILABLE_QUANTITY_SQL}) > 0
        `);

      const internalCategories = publicCategoryViews(categoryResult.rows);
      const categoryBySlug = new Map(
        internalCategories.map((category) => [category.slug, category])
      );
      const resolvedBrandSlugs = publicBrandSlugs(brandResult.rows);
      const catalogBrands = brandResult.rows.map((brand) => ({
        id: brand.id,
        name: brand.name,
        slug: resolvedBrandSlugs.get(brand.id),
      }));
      const brandBySlug = new Map(
        catalogBrands.map((brand) => [brand.slug, brand])
      );
      const selectedCategory = filters.category
        ? categoryBySlug.get(filters.category)
        : null;
      const selectedBrand = filters.brand
        ? brandBySlug.get(filters.brand)
        : null;

      const values = [];
      const parameter = (value) => {
        values.push(value);
        return `$${values.length}`;
      };
      /* Shop is the one listing that shows sold-out products -- Landing,
         related products and recommendations all keep filtering to
         available>0 in their own queries, unchanged. The `available` flag
         still travels on every product (see productView) so the client can
         mark these, disable purchase, and keep them searchable/browsable. */
      const conditions = ["product.status='active'"];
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
          conditions.push(
            `product.category_id IN (${categoryDescendantIdsSql(categoryId, { activeOnly: true })})`
          );
        }
      }
      if (filters.minPriceCents !== null)
        conditions.push(
          `${PUBLIC_MAXIMUM_PRICE_SQL} >= ${parameter(filters.minPriceCents)}`
        );
      if (filters.maxPriceCents !== null)
        conditions.push(
          `${PUBLIC_MINIMUM_PRICE_SQL} <= ${parameter(filters.maxPriceCents)}`
        );

      /* The brand facet is everything above -- search, category (descendants
         included), price -- but deliberately not the brand predicate itself,
         which is why the snapshot is taken here and the brand condition is
         appended last. A facet that filtered by the chosen brand would list
         exactly one brand and strand the customer on it; this way switching
         between the brands valid for the current context stays possible.
         Eligibility is the listing's own rule (`status='active'` and nothing
         about stock), so the offered brands are precisely the brands the
         result set can contain. */
      const facetConditions = [...conditions];
      const facetValues = [...values];

      if (filters.brand) {
        if (!selectedBrand) conditions.push("false");
        else conditions.push(`product.brand_id=${parameter(selectedBrand.id)}`);
      }

      const brandFacetResult = await client.query(
        `SELECT DISTINCT brand.id,brand.name,brand.normalized_name
           FROM catalog_products product
           JOIN catalog_brands brand
             ON brand.id=product.brand_id AND brand.is_active
           ${PUBLIC_PRICING_JOIN_SQL}
          WHERE ${facetConditions.join(" AND ")}
          ORDER BY brand.normalized_name`,
        facetValues
      );

      const whereSql = conditions.join(" AND ");
      const orderSql = {
        recommended: "product.first_published_at DESC,product.slug",
        newest: "product.first_published_at DESC,product.slug",
        "price-asc": `${PUBLIC_MINIMUM_PRICE_SQL} ASC,product.slug`,
        "price-desc": `${PUBLIC_MINIMUM_PRICE_SQL} DESC,product.slug`,
        name: "product.normalized_name,product.slug",
      }[filters.sort];
      const countSql = `
      SELECT count(*)::integer total
      FROM catalog_products product
      LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
      ${PUBLIC_PRICING_JOIN_SQL}
      WHERE ${whereSql}
    `;
      const pageValues = [
        ...values,
        filters.limit,
        (filters.page - 1) * filters.limit,
      ];
      const pageSql = `
      SELECT product.slug,product.name,product.brand_id,brand.name brand_name,
             product.sellable_mode,product.set_type,product.base_price_cents,product.custom_set_pricing_mode,
             product.simple_sale_price_cents,
             image.id primary_image_id,image.version primary_image_version,
             image.alt_text primary_image_alt_text,
             pricing.minimum_regular_price_cents,
             pricing.maximum_regular_price_cents,
             ${PUBLIC_MINIMUM_PRICE_SQL} minimum_price_cents,
             ${PUBLIC_MAXIMUM_PRICE_SQL} maximum_price_cents,
             pricing.has_sale,
             (${PUBLIC_AVAILABLE_QUANTITY_SQL})::integer available_quantity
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
      ${PUBLIC_PRICING_JOIN_SQL}
      WHERE ${whereSql}
      ORDER BY ${orderSql}
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}
    `;
      const countResult = await client.query(countSql, values);
      const productResult = await client.query(pageSql, pageValues);
      const total = countResult.rows[0]?.total ?? 0;
      const result = {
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
          brands: brandFacetResult.rows.map((brand) => ({
            name: brand.name,
            slug: resolvedBrandSlugs.get(brand.id),
          })),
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
        notice: null,
        storeDetails: publicStoreDetails(storeResult.rows[0]),
      };
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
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
                product.simple_sale_price_cents,product.custom_set_pricing_mode,
                product.custom_set_discount_basis_points,product.custom_set_manual_price_cents,
                pricing.minimum_regular_price_cents,
                pricing.maximum_regular_price_cents,
                ${PUBLIC_MINIMUM_PRICE_SQL} minimum_price_cents,
                ${PUBLIC_MAXIMUM_PRICE_SQL} maximum_price_cents,
                pricing.has_sale,
                (${PUBLIC_AVAILABLE_QUANTITY_SQL})::integer available_quantity
           FROM catalog_products product
           LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
           ${PUBLIC_PRICING_JOIN_SQL}
          WHERE product.slug=$1 AND product.status='active'`,
        [slug.trim()]
      );
      /* Public state is the only thing that decides whether this page
         exists: product.status='active'. Stock decides what the page SAYS,
         not whether it is found.

         This query used to carry `AND (PUBLIC_AVAILABLE_QUANTITY_SQL) > 0`
         as well, which collapsed "sold out" into "no such product": the row
         came back empty, publicNotFound() raised a 404, and the storefront
         rendered "Product unavailable" for a live, listed product a customer
         had just clicked in Shop or Search. available_quantity is still
         SELECTed above and still crosses the boundary as the boolean
         `available`, so the page renders normally and shows SOLD OUT.

         The `> 0` filters on the landing, related and recommendation queries
         are deliberately left in place: those surfaces stay in-stock only. */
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
        client.query(`SELECT id,name,parent_id,display_order,image_id FROM catalog_categories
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
                 COALESCE(level.available_quantity,0) sellable_units,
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
          `SELECT group_row.id group_id,group_row.name group_name,group_row.required_quantity,
                 group_row.display_order group_order,choice.display_order choice_order,choice.component_sku,
                 component.name product_name,image.id primary_image_id,
                 image.version primary_image_version,image.alt_text primary_image_alt_text,
                 COALESCE(variant.sale_price_cents,variant.regular_price_cents,
                          simple.simple_sale_price_cents,simple.base_price_cents) effective_price_cents,
                 max(CASE WHEN registry.product_id IS NOT NULL THEN
                   CASE WHEN simple.status='active' AND simple.sellable_mode='simple' AND simple.set_type<>'custom' THEN COALESCE(simple_level.available_quantity,0) ELSE 0 END
                 ELSE CASE WHEN variant.is_active AND component.status='active' AND component.sellable_mode='configurable' THEN COALESCE(variant_level.available_quantity,0) ELSE 0 END END) available_quantity,
                 string_agg(type.name || ' = ' || value.value, ', '
                   ORDER BY type.display_order,value.display_order) selection_label
            FROM custom_set_component_groups group_row
            JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
            JOIN catalog_skus registry ON registry.sku=choice.component_sku
            LEFT JOIN catalog_products simple ON simple.id=registry.product_id
            LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=simple.id
            LEFT JOIN product_variants variant ON variant.id=registry.variant_id
            LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=variant.id
            JOIN catalog_products component ON component.id=COALESCE(simple.id,variant.product_id)
            LEFT JOIN variant_option_values assignment ON assignment.variant_id=variant.id
            LEFT JOIN product_option_types type ON type.id=assignment.option_type_id
            LEFT JOIN product_option_values value ON value.id=assignment.option_value_id
            LEFT JOIN LATERAL (
              SELECT product_image.id,product_image.version,product_image.alt_text
                FROM product_images product_image
               WHERE product_image.archived_at IS NULL AND product_image.purged_at IS NULL
                 AND (product_image.id=variant.gallery_image_id
                      OR product_image.product_id=component.id)
               ORDER BY COALESCE(product_image.id=variant.gallery_image_id,false) DESC,
                        product_image.display_order,product_image.created_at LIMIT 1
            ) image ON true
           WHERE group_row.custom_set_product_id=$1
           GROUP BY group_row.id,group_row.name,group_row.required_quantity,group_row.display_order,
                    choice.display_order,choice.component_sku,component.name,image.id,image.version,image.alt_text,
                    variant.sale_price_cents,variant.regular_price_cents,simple.simple_sale_price_cents,simple.base_price_cents,
                    simple_level.available_quantity,variant_level.available_quantity
           ORDER BY group_row.display_order,choice.display_order`,
          [row.id]
        ),
        client.query(
          `SELECT related.slug,related.name,related.brand_id,
                 brand.name brand_name,related.sellable_mode,related.set_type,
                 related.base_price_cents,related.simple_sale_price_cents,related.custom_set_pricing_mode,
                 image.id primary_image_id,image.version primary_image_version,
                 image.alt_text primary_image_alt_text,
                 pricing.minimum_regular_price_cents,
                 pricing.maximum_regular_price_cents,
                 ${storefrontSqlForProductAlias(PUBLIC_MINIMUM_PRICE_SQL, "related")} minimum_price_cents,
                 ${storefrontSqlForProductAlias(PUBLIC_MAXIMUM_PRICE_SQL, "related")} maximum_price_cents,pricing.has_sale,
                 (${storefrontSqlForProductAlias(PUBLIC_AVAILABLE_QUANTITY_SQL, "related")})::integer available_quantity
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
            ${storefrontSqlForProductAlias(PUBLIC_PRICING_JOIN_SQL, "related")}
           WHERE relation.product_id=$1 AND related.id<>$1
             AND related.status='active' AND (${storefrontSqlForProductAlias(PUBLIC_AVAILABLE_QUANTITY_SQL, "related")})>0
           ORDER BY relation.display_order`,
          [row.id]
        ),
        client.query(`SELECT support_email,business_phone,instagram_url
          FROM store_details WHERE id=1`),
      ]);

      const categoryList = publicCategoryViews(categoriesResult.rows);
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
      const resolvedBrandSlugs = publicBrandSlugs(brandsResult.rows);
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
            maxQuantity: quantityCeiling(variant.sellable_units),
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
                  candidate.simple_sale_price_cents,candidate.custom_set_pricing_mode,
                  image.id primary_image_id,image.version primary_image_version,
                  image.alt_text primary_image_alt_text,
                  pricing.minimum_regular_price_cents,
                  pricing.maximum_regular_price_cents,
                  ${storefrontSqlForProductAlias(PUBLIC_MINIMUM_PRICE_SQL, "candidate")} minimum_price_cents,
                  ${storefrontSqlForProductAlias(PUBLIC_MAXIMUM_PRICE_SQL, "candidate")} maximum_price_cents,pricing.has_sale,
                  (${storefrontSqlForProductAlias(PUBLIC_AVAILABLE_QUANTITY_SQL, "candidate")})::integer available_quantity
             FROM catalog_products candidate
             LEFT JOIN catalog_brands brand ON brand.id=candidate.brand_id
             LEFT JOIN LATERAL (SELECT product_image.id,product_image.version,product_image.alt_text
               FROM product_images product_image WHERE product_image.product_id=candidate.id
               AND product_image.archived_at IS NULL AND product_image.purged_at IS NULL
               ORDER BY product_image.display_order,product_image.created_at LIMIT 1) image ON true
             ${storefrontSqlForProductAlias(PUBLIC_PRICING_JOIN_SQL, "candidate")}
            WHERE candidate.id=ANY($1::uuid[]) AND candidate.status='active'
              AND (${storefrontSqlForProductAlias(PUBLIC_AVAILABLE_QUANTITY_SQL, "candidate")})>0`,
          [ranked.map(({ id }) => id)]
        );
        const rank = new Map(ranked.map(({ id }, index) => [id, index]));
        similarRows = similarResult.rows.sort(
          (a, b) => rank.get(a.id) - rank.get(b.id)
        );
      }
      await client.query("COMMIT");
      const customSetGroups = [];
      for (const item of componentsResult.rows) {
        let group = customSetGroups.find(({ id }) => id === item.group_id);
        if (!group) {
          group = {
            id: item.group_id,
            name: item.group_name,
            requiredQuantity: item.required_quantity,
            choices: [],
          };
          customSetGroups.push(group);
        }
        group.choices.push({
          sku: item.component_sku,
          productName: item.product_name,
          optionLabel: item.selection_label ?? null,
          displayName: item.selection_label
            ? `${item.product_name} — ${item.selection_label}`
            : item.product_name,
          effectivePriceCents: item.effective_price_cents,
          available:
            Number(item.available_quantity) >= Number(item.required_quantity),
          /* Sets this component can supply on its own: its physical stock
             divided by the units each Set consumes. The Set's ceiling is the
             smallest of these across the chosen components. */
          maxQuantity: quantityCeiling(
            Number(item.available_quantity) / Number(item.required_quantity)
          ),
          primaryImage: imageView(item),
        });
      }
      return {
        product: {
          ...baseView,
          description: row.description,
          ingredients: row.ingredients,
          howToUse: row.how_to_use,
          warnings: row.warnings,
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
          setComponents: [],
          /* The ceiling for the product itself. A Configurable parent has no
             inventory of its own -- its row figure is only the sum across
             Variations -- so it publishes none, and the selected Variation's
             own ceiling is the only one its page may use. A Custom Set's
             ceiling follows the components the customer actually chooses, so
             it is derived on the page from the choices below. */
          maxQuantity:
            row.sellable_mode === "configurable" || row.set_type === "custom"
              ? null
              : quantityCeiling(row.available_quantity),
          customSetGroups: row.set_type === "custom" ? customSetGroups : [],
          customSetPricing:
            row.set_type === "custom"
              ? {
                  mode: row.custom_set_pricing_mode,
                  discountBasisPoints: row.custom_set_discount_basis_points,
                  manualPriceCents: row.custom_set_manual_price_cents,
                }
              : null,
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
