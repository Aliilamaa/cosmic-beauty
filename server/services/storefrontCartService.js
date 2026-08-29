import { AppError } from "../utils/appError.js";
import { slugify } from "../utils/catalogValidation.js";
import { PUBLIC_AVAILABLE_QUANTITY_SQL } from "../utils/storefrontAvailabilitySql.js";

const MAX_LINES = 50;
const MAX_QUANTITY = 99;
const MAX_SELECTIONS = 5;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(message = "Invalid cart.") {
  throw new AppError(400, message, "INVALID_CART");
}

function exactKeys(value, keys) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function parseItems(input) {
  if (!exactKeys(input, ["items"]) || !Array.isArray(input.items)) fail();
  if (input.items.length > MAX_LINES)
    fail("Cart may contain at most 50 items.");
  const identities = new Set();
  return input.items.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail();
    const keys = Object.keys(item);
    if (!keys.every((key) => ["slug", "quantity", "selections"].includes(key)))
      fail();
    if (!keys.includes("slug") || !keys.includes("quantity")) fail();
    if (
      typeof item.slug !== "string" ||
      item.slug.length > 160 ||
      !SLUG_PATTERN.test(item.slug)
    )
      fail();
    if (
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > MAX_QUANTITY
    )
      fail();
    const selections = item.selections ?? [];
    if (!Array.isArray(selections) || selections.length > MAX_SELECTIONS)
      fail();
    const typeIds = new Set();
    const canonical = selections
      .map((selection) => {
        if (!exactKeys(selection, ["optionTypeId", "optionValueId"])) fail();
        if (
          !UUID_PATTERN.test(selection.optionTypeId) ||
          !UUID_PATTERN.test(selection.optionValueId)
        )
          fail();
        const optionTypeId = selection.optionTypeId.toLowerCase();
        if (typeIds.has(optionTypeId))
          fail("Cart item contains duplicate Options.");
        typeIds.add(optionTypeId);
        return {
          optionTypeId,
          optionValueId: selection.optionValueId.toLowerCase(),
        };
      })
      .sort((a, b) => a.optionTypeId.localeCompare(b.optionTypeId));
    const identity = `${item.slug}:${canonical.map((value) => `${value.optionTypeId}=${value.optionValueId}`).join(",")}`;
    if (identities.has(identity)) fail("Cart contains duplicate items.");
    identities.add(identity);
    return { slug: item.slug, quantity: item.quantity, selections: canonical };
  });
}

function parseCheckout(input) {
  if (!exactKeys(input, ["items", "customer", "deliveryArea", "paymentMethod"]))
    throw new AppError(400, "Invalid checkout.", "INVALID_CHECKOUT");
  const items = parseItems({ items: input.items });
  if (
    !exactKeys(input.customer, [
      "fullName",
      "phone",
      "email",
      "address",
      "area",
      "notes",
    ])
  )
    throw new AppError(400, "Invalid checkout.", "INVALID_CHECKOUT");
  for (const value of Object.values(input.customer))
    if (typeof value !== "string")
      throw new AppError(400, "Invalid checkout.", "INVALID_CHECKOUT");
  if (![null, "beirut", "outside_beirut"].includes(input.deliveryArea))
    throw new AppError(400, "Invalid checkout.", "INVALID_CHECKOUT");
  if (![null, "cash_on_delivery", "whish"].includes(input.paymentMethod))
    throw new AppError(400, "Invalid checkout.", "INVALID_CHECKOUT");
  return {
    items,
    customer: input.customer,
    deliveryArea: input.deliveryArea,
    paymentMethod: input.paymentMethod,
  };
}

function image(row) {
  return row.primary_image_id
    ? {
        id: row.primary_image_id,
        version: row.primary_image_version,
        altText: row.primary_image_alt_text,
      }
    : null;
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
  const views = new Map();
  function view(row) {
    if (views.has(row.id)) return views.get(row.id);
    const parent = row.parent_id ? byId.get(row.parent_id) : null;
    const parentView = parent ? view(parent) : null;
    const result = {
      id: row.id,
      name: row.name,
      slug: parentView
        ? `${parentView.slug}-${slugify(row.name)}`
        : slugify(row.name),
      parentSlug: parentView?.slug ?? null,
      displayOrder: row.display_order,
    };
    views.set(row.id, result);
    return result;
  }
  return rows.map(view);
}

function unavailable(
  index,
  item,
  message = "This item is no longer available.",
  code = "CART_ITEM_UNAVAILABLE",
  product = null
) {
  return {
    index,
    reference: item,
    status: "unavailable",
    code,
    message,
    product,
    selections: [],
    regularPriceCents: null,
    salePriceCents: null,
    unitPriceCents: null,
    lineTotalCents: null,
  };
}

function checkedTotal(price, quantity) {
  const total = BigInt(price) * BigInt(quantity);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) fail("Cart total is too large.");
  return Number(total);
}

async function validateCartOnClient(client, items) {
  const brandsResult = await client.query(
    "SELECT id,name FROM catalog_brands WHERE is_active ORDER BY normalized_name"
  );
  const resolvedBrandSlugs = brandSlugs(brandsResult.rows);
  const rows = [];
  for (const [index, item] of items.entries()) {
    const productResult = await client.query(
      `SELECT product.id,product.slug,product.name,product.brand_id,brand.name brand_name,
              product.sellable_mode,product.set_type,product.base_price_cents,
              product.simple_sale_price_cents,
              image.id primary_image_id,image.version primary_image_version,image.alt_text primary_image_alt_text,
              (${PUBLIC_AVAILABLE_QUANTITY_SQL})::integer available_quantity
         FROM catalog_products product
         LEFT JOIN catalog_brands brand ON brand.id=product.brand_id
         LEFT JOIN LATERAL (SELECT product_image.id,product_image.version,product_image.alt_text
           FROM product_images product_image WHERE product_image.product_id=product.id
             AND product_image.archived_at IS NULL AND product_image.purged_at IS NULL
           ORDER BY product_image.display_order,product_image.created_at LIMIT 1) image ON true
        WHERE product.slug=$1 AND product.status='active'`,
      [item.slug]
    );
    if (!productResult.rowCount) {
      rows.push(unavailable(index, item));
      continue;
    }
    const product = productResult.rows[0];
    const presentation = {
      slug: product.slug,
      name: product.name,
      brand: product.brand_name
        ? {
            name: product.brand_name,
            slug: resolvedBrandSlugs.get(product.brand_id),
          }
        : null,
      sellableMode: product.sellable_mode,
      setType: product.set_type,
      primaryImage: image(product),
    };
    let regularPrice = product.base_price_cents;
    let salePrice = product.simple_sale_price_cents;
    let availableQuantity = Number(product.available_quantity ?? 0);
    let selectedLabels = [];
    if (product.sellable_mode === "configurable") {
      if (!item.selections.length) {
        rows.push(
          unavailable(
            index,
            item,
            "Choose all product Options before adding this item.",
            "CART_VARIATION_INVALID",
            presentation
          )
        );
        continue;
      }
      const typeIds = item.selections.map(({ optionTypeId }) => optionTypeId);
      const valueIds = item.selections.map(
        ({ optionValueId }) => optionValueId
      );
      const variantResult = await client.query(
        `SELECT variant.regular_price_cents,variant.sale_price_cents,
                COALESCE(level.available_quantity,0)::integer available_quantity,
                COALESCE(variant_image.id,primary_image.id) primary_image_id,
                COALESCE(variant_image.version,primary_image.version) primary_image_version,
                COALESCE(variant_image.alt_text,primary_image.alt_text) primary_image_alt_text,
                json_agg(json_build_object('optionTypeId',type.id,'optionName',type.name,
                  'optionValueId',value.id,'value',value.value) ORDER BY type.display_order) selections
           FROM product_variants variant
           LEFT JOIN inventory_levels level ON level.variant_id=variant.id
           JOIN variant_option_values assignment ON assignment.variant_id=variant.id
           JOIN product_option_types type ON type.id=assignment.option_type_id AND type.is_active
           JOIN product_option_values value ON value.id=assignment.option_value_id AND value.is_active
           LEFT JOIN product_images variant_image ON variant_image.id=variant.gallery_image_id
             AND variant_image.archived_at IS NULL AND variant_image.purged_at IS NULL
           LEFT JOIN LATERAL (SELECT product_image.id,product_image.version,product_image.alt_text
             FROM product_images product_image WHERE product_image.product_id=variant.product_id
               AND product_image.archived_at IS NULL AND product_image.purged_at IS NULL
             ORDER BY product_image.display_order,product_image.created_at LIMIT 1) primary_image ON true
          WHERE variant.product_id=$1 AND variant.is_active
            AND NOT EXISTS (SELECT 1 FROM unnest($2::uuid[],$3::uuid[]) requested(type_id,value_id)
              WHERE NOT EXISTS (SELECT 1 FROM variant_option_values match
                WHERE match.variant_id=variant.id AND match.option_type_id=requested.type_id
                  AND match.option_value_id=requested.value_id))
          GROUP BY variant.id,level.available_quantity,variant_image.id,variant_image.version,
                   variant_image.alt_text,primary_image.id,primary_image.version,primary_image.alt_text
          HAVING count(*)=$4 AND count(*)=(SELECT count(*) FROM product_option_types
            WHERE product_id=$1 AND is_active)`,
        [product.id, typeIds, valueIds, item.selections.length]
      );
      if (variantResult.rowCount !== 1) {
        rows.push(
          unavailable(
            index,
            item,
            "Selected product Options are no longer available.",
            "CART_VARIATION_INVALID",
            presentation
          )
        );
        continue;
      }
      const variant = variantResult.rows[0];
      regularPrice = variant.regular_price_cents;
      salePrice = variant.sale_price_cents;
      availableQuantity = variant.available_quantity;
      selectedLabels = variant.selections;
      presentation.primaryImage = image(variant);
    } else if (item.selections.length) {
      rows.push(
        unavailable(
          index,
          item,
          "This product does not use Options.",
          "CART_VARIATION_INVALID",
          presentation
        )
      );
      continue;
    }
    if (availableQuantity < item.quantity) {
      rows.push(
        unavailable(
          index,
          item,
          "Requested quantity is no longer available.",
          "CART_QUANTITY_UNAVAILABLE",
          presentation
        )
      );
      continue;
    }
    const unitPrice = salePrice ?? regularPrice;
    if (
      !Number.isSafeInteger(regularPrice) ||
      !Number.isSafeInteger(unitPrice) ||
      unitPrice <= 0
    )
      fail("Cart price is invalid.");
    rows.push({
      index,
      reference: item,
      status: "valid",
      code: null,
      message: null,
      product: presentation,
      selections: selectedLabels,
      regularPriceCents: regularPrice,
      salePriceCents: salePrice,
      unitPriceCents: unitPrice,
      lineTotalCents: checkedTotal(unitPrice, item.quantity),
    });
  }
  const subtotalCents = rows.reduce(
    (total, row) =>
      row.status === "valid" ? total + row.lineTotalCents : total,
    0
  );
  if (!Number.isSafeInteger(subtotalCents)) fail("Cart total is too large.");
  return {
    items: rows,
    subtotalCents,
    allPurchasable:
      rows.length > 0 && rows.every((row) => row.status === "valid"),
  };
}

function checkoutFields(customer, deliveryArea, paymentMethod) {
  const values = {
    fullName: customer.fullName.trim(),
    phone: customer.phone.replace(/[\s-]/g, ""),
    email: customer.email.trim().toLowerCase(),
    address: customer.address.trim(),
    area: customer.area.trim(),
    notes: customer.notes.trim(),
  };
  const fieldErrors = {};
  if (values.fullName.length < 2 || values.fullName.length > 120)
    fieldErrors.fullName =
      "Full Name must contain between 2 and 120 characters.";
  if (!/^\d{7,8}$/.test(values.phone))
    fieldErrors.phone = "Enter a valid Lebanon phone number.";
  if (values.email.length > 254 || !EMAIL_PATTERN.test(values.email))
    fieldErrors.email = "Enter a valid Email.";
  if (values.address.length < 5 || values.address.length > 500)
    fieldErrors.address =
      "Delivery Address must contain between 5 and 500 characters.";
  if (values.area.length < 2 || values.area.length > 120)
    fieldErrors.area = "Area/Region must contain between 2 and 120 characters.";
  if (values.notes.length > 500)
    fieldErrors.notes = "Delivery Notes must be 500 characters or fewer.";
  if (!deliveryArea) fieldErrors.deliveryArea = "Select a delivery area.";
  if (!paymentMethod) fieldErrors.paymentMethod = "Select a payment method.";
  return { values, fieldErrors };
}

export function createStorefrontCartService({ pool }) {
  async function inSnapshot(work) {
    const client = await pool.connect();
    try {
      await client.query(
        "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
      );
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function context(client) {
    const categories = await client.query(
      "SELECT id,name,parent_id,display_order FROM catalog_categories WHERE is_active ORDER BY parent_id NULLS FIRST,display_order,normalized_name"
    );
    const brands = await client.query(
      "SELECT id,name FROM catalog_brands WHERE is_active ORDER BY normalized_name"
    );
    const store = await client.query(
      "SELECT support_email,business_phone,instagram_url,beirut_delivery_fee_cents,outside_beirut_delivery_fee_cents FROM store_details WHERE id=1"
    );
    const slugs = brandSlugs(brands.rows);
    return {
      navigation: {
        categories: categoryViews(categories.rows).map(
          ({ id: _id, ...item }) => item
        ),
        brands: brands.rows.map((brand) => ({
          name: brand.name,
          slug: slugs.get(brand.id),
        })),
      },
      storeDetails: store.rows[0]
        ? {
            supportEmail: store.rows[0].support_email,
            businessPhone: store.rows[0].business_phone,
            instagramUrl: store.rows[0].instagram_url,
          }
        : null,
      fees: store.rows[0] ?? null,
    };
  }

  async function validateCart(input) {
    const items = parseItems(input);
    return inSnapshot(async (client) => {
      const cart = await validateCartOnClient(client, items);
      const page = await context(client);
      return {
        ...cart,
        navigation: page.navigation,
        storeDetails: page.storeDetails,
      };
    });
  }

  async function validateCheckout(input) {
    const parsed = parseCheckout(input);
    return inSnapshot(async (client) => {
      const cart = await validateCartOnClient(client, parsed.items);
      const page = await context(client);
      const { values, fieldErrors } = checkoutFields(
        parsed.customer,
        parsed.deliveryArea,
        parsed.paymentMethod
      );
      const deliveryOptions = page.fees
        ? [
            {
              id: "beirut",
              label: "Inside Beirut",
              feeCents: page.fees.beirut_delivery_fee_cents,
            },
            {
              id: "outside_beirut",
              label: "Outside Beirut",
              feeCents: page.fees.outside_beirut_delivery_fee_cents,
            },
          ]
        : [];
      if (!page.fees)
        fieldErrors.deliveryArea = "Delivery is temporarily unavailable.";
      const selected = deliveryOptions.find(
        ({ id }) => id === parsed.deliveryArea
      );
      const deliveryFeeCents = selected?.feeCents ?? null;
      const totalCents =
        deliveryFeeCents === null
          ? null
          : checkedTotal(1, cart.subtotalCents + deliveryFeeCents);
      const readyToPlace =
        cart.allPurchasable &&
        !Object.keys(fieldErrors).length &&
        totalCents !== null;
      return {
        ...cart,
        customer: values,
        deliveryOptions,
        selectedDeliveryArea: parsed.deliveryArea,
        deliveryFeeCents,
        totalCents,
        fieldErrors,
        readyToPlace,
        navigation: page.navigation,
        storeDetails: page.storeDetails,
      };
    });
  }
  return { validateCart, validateCheckout };
}
