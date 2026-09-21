import { AppError } from "../utils/appError.js";
import { PUBLIC_AVAILABLE_QUANTITY_SQL } from "../utils/storefrontAvailabilitySql.js";
import { priceCustomSet } from "../utils/customSetPricing.js";
import {
  publicBrandSlugs,
  publicCategoryViews,
  publicStoreDetails,
} from "../utils/storefrontProjections.js";

const MAX_LINES = 50;
const MAX_QUANTITY = 99;
const MAX_SELECTIONS = 5;
const MAX_COMPONENT_SELECTIONS = 20;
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
    if (
      !keys.every((key) =>
        ["slug", "quantity", "selections", "componentSelections"].includes(key)
      )
    )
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
    const componentSelections = item.componentSelections ?? [];
    if (
      !Array.isArray(componentSelections) ||
      componentSelections.length > MAX_COMPONENT_SELECTIONS
    )
      fail();
    const groupIds = new Set();
    const canonicalComponents = componentSelections
      .map((selection) => {
        if (
          !exactKeys(selection, ["groupId", "sku"]) ||
          !UUID_PATTERN.test(selection.groupId)
        )
          fail();
        const groupId = selection.groupId.toLowerCase();
        if (groupIds.has(groupId))
          fail("Cart item contains duplicate Custom Set groups.");
        groupIds.add(groupId);
        return {
          groupId,
          sku:
            typeof selection.sku === "string"
              ? selection.sku.trim().toUpperCase()
              : "",
        };
      })
      .sort((a, b) => a.groupId.localeCompare(b.groupId));
    if (canonicalComponents.some(({ sku }) => !sku || sku.length > 64)) fail();
    const identity = `${item.slug}:${canonical.map((value) => `${value.optionTypeId}=${value.optionValueId}`).join(",")}:${canonicalComponents.map((value) => `${value.groupId}=${value.sku}`).join(",")}`;
    if (identities.has(identity)) fail("Cart contains duplicate items.");
    identities.add(identity);
    return {
      slug: item.slug,
      quantity: item.quantity,
      selections: canonical,
      componentSelections: canonicalComponents,
    };
  });
}

export function parseCheckout(input) {
  /* `notes` is gone from the Checkout contract. The orders.delivery_notes
     column and every historical value in it are untouched -- what changed is
     that a NEW Checkout no longer offers, carries or accepts the field, and
     exactKeys makes sending it a 400 rather than a silently ignored extra. */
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
    componentSelections: [],
    regularPriceCents: null,
    salePriceCents: null,
    unitPriceCents: null,
    lineTotalCents: null,
    effectiveQuantity: null,
    quantityAdjusted: false,
    canIncrement: false,
  };
}

function checkedTotal(price, quantity) {
  const total = BigInt(price) * BigInt(quantity);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) fail("Cart total is too large.");
  return Number(total);
}

export async function validateCartOnClient(client, items) {
  const brandsResult = await client.query(
    "SELECT id,name FROM catalog_brands WHERE is_active ORDER BY normalized_name"
  );
  const resolvedBrandSlugs = publicBrandSlugs(brandsResult.rows);
  const rows = [];
  for (const [index, item] of items.entries()) {
    const productResult = await client.query(
      `SELECT product.id,product.slug,product.name,product.brand_id,brand.name brand_name,
              product.sellable_mode,product.set_type,product.base_price_cents,
              product.simple_sale_price_cents,product.custom_set_pricing_mode,
              product.custom_set_discount_basis_points,product.custom_set_manual_price_cents,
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
    let selectedComponents = [];
    let customSetPricing = null;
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
    } else if (product.set_type === "custom") {
      if (item.selections.length) {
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
      const choices = await client.query(
        `SELECT group_row.id group_id,group_row.name group_name,group_row.required_quantity,
                choice.component_sku,registry.product_id,registry.variant_id,
                COALESCE(simple_product.name,variant_product.name) product_name,
                COALESCE(variant.sale_price_cents,variant.regular_price_cents,
                         simple_product.simple_sale_price_cents,simple_product.base_price_cents) effective_price_cents,
                CASE WHEN registry.product_id IS NOT NULL THEN simple_product.status='active' AND simple_product.sellable_mode='simple' AND simple_product.set_type<>'custom'
                     ELSE variant.is_active AND variant_product.status='active' AND variant_product.sellable_mode='configurable' END eligible,
                CASE WHEN registry.product_id IS NOT NULL THEN COALESCE(simple_level.available_quantity,0)
                     ELSE COALESCE(variant_level.available_quantity,0) END available_quantity
           FROM custom_set_component_groups group_row
           JOIN custom_set_group_choices choice ON choice.group_id=group_row.id
           JOIN catalog_skus registry ON registry.sku=choice.component_sku
           LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
           LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=simple_product.id
           LEFT JOIN product_variants variant ON variant.id=registry.variant_id
           LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=variant.id
           LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
          WHERE group_row.custom_set_product_id=$1
          ORDER BY group_row.display_order,choice.display_order`,
        [product.id]
      );
      const groups = new Map();
      for (const choice of choices.rows) {
        if (!groups.has(choice.group_id)) groups.set(choice.group_id, []);
        groups.get(choice.group_id).push(choice);
      }
      if (!groups.size || item.componentSelections.length !== groups.size) {
        rows.push(
          unavailable(
            index,
            item,
            "Complete every Custom Set choice before adding this item.",
            "CART_SET_SELECTION_INVALID",
            presentation
          )
        );
        continue;
      }
      const requiredBySku = new Map();
      let componentTotal = 0;
      let invalidSelection = false;
      for (const selection of item.componentSelections) {
        const choice = groups
          .get(selection.groupId)
          ?.find((row) => row.component_sku === selection.sku);
        if (
          !choice ||
          !choice.eligible ||
          !Number.isSafeInteger(choice.effective_price_cents) ||
          choice.effective_price_cents <= 0
        ) {
          invalidSelection = true;
          break;
        }
        requiredBySku.set(
          choice.component_sku,
          (requiredBySku.get(choice.component_sku) ?? 0) +
            choice.required_quantity
        );
        componentTotal +=
          choice.effective_price_cents * choice.required_quantity;
        selectedComponents.push({
          groupId: choice.group_id,
          groupName: choice.group_name,
          sku: choice.component_sku,
          productName: choice.product_name,
          requiredQuantity: choice.required_quantity,
          effectivePriceCents: choice.effective_price_cents,
        });
      }
      if (invalidSelection) {
        rows.push(
          unavailable(
            index,
            item,
            "A selected Custom Set choice is no longer available.",
            "CART_SET_SELECTION_INVALID",
            presentation
          )
        );
        continue;
      }
      availableQuantity = Math.min(
        ...selectedComponents.map((choice) => {
          const row = choices.rows.find(
            (candidate) =>
              candidate.group_id === choice.groupId &&
              candidate.component_sku === choice.sku
          );
          return Math.floor(
            Number(row.available_quantity) / requiredBySku.get(choice.sku)
          );
        })
      );
      const pricingInput = {
        mode: product.custom_set_pricing_mode,
        discountBasisPoints: product.custom_set_discount_basis_points,
        manualPriceCents: product.custom_set_manual_price_cents,
      };
      const priced = priceCustomSet(componentTotal, pricingInput);
      regularPrice = componentTotal;
      salePrice = pricingInput.mode === "automatic" ? null : priced;
      customSetPricing = {
        ...pricingInput,
        componentTotalCents: componentTotal,
        unitPriceCents: priced,
      };
    } else if (item.selections.length || item.componentSelections.length) {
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
    if (availableQuantity <= 0) {
      rows.push(
        unavailable(
          index,
          item,
          "Sold Out.",
          "CART_QUANTITY_UNAVAILABLE",
          presentation
        )
      );
      continue;
    }
    /* A requested quantity above what's on hand is refused outright rather
       than silently reduced to the real count: any server-computed number
       handed back for this line (a corrected quantity, or a line total
       computed from one) would itself disclose the exact stock figure to an
       unauthenticated caller who simply asks for more than anyone could
       have. The customer picks a smaller quantity themselves; nothing here
       tells them, or anyone else, what the ceiling actually is beyond the
       plain yes/no canIncrement already exposes one unit at a time. */
    if (item.quantity > availableQuantity) {
      rows.push(
        unavailable(
          index,
          item,
          "The requested quantity isn't available. Update it in your Cart.",
          "CART_QUANTITY_EXCEEDS_AVAILABLE",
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
      componentSelections: selectedComponents,
      customSetPricing,
      regularPriceCents: regularPrice,
      salePriceCents: salePrice,
      unitPriceCents: unitPrice,
      lineTotalCents: checkedTotal(unitPrice, item.quantity),
      effectiveQuantity: item.quantity,
      quantityAdjusted: false,
      canIncrement:
        item.quantity < availableQuantity && item.quantity < MAX_QUANTITY,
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

const LEBANON_PHONE_PATTERN = /^\d{7,8}$/;

/**
 * The single normalization rule for Lebanon phone numbers. Checkout, Order
 * placement and Track Order all use it so a number stored at Checkout always
 * matches the same number typed into Track Order.
 */
export function normalizeLebanonPhone(value) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/[\s-]/g, "");
  return LEBANON_PHONE_PATTERN.test(normalized) ? normalized : null;
}

export function checkoutFields(customer, deliveryArea, paymentMethod) {
  const values = {
    fullName: customer.fullName.trim(),
    phone: customer.phone.replace(/[\s-]/g, ""),
    email: customer.email.trim().toLowerCase(),
    address: customer.address.trim(),
    area: customer.area.trim(),
  };
  const fieldErrors = {};
  if (values.fullName.length < 2 || values.fullName.length > 120)
    fieldErrors.fullName =
      "Full Name must contain between 2 and 120 characters.";
  if (!LEBANON_PHONE_PATTERN.test(values.phone))
    fieldErrors.phone = "Enter a valid Lebanon phone number.";
  if (values.email.length > 254 || !EMAIL_PATTERN.test(values.email))
    fieldErrors.email = "Enter a valid Email.";
  if (values.address.length < 5 || values.address.length > 500)
    fieldErrors.address =
      "Delivery Address must contain between 5 and 500 characters.";
  if (values.area.length < 2 || values.area.length > 120)
    fieldErrors.area = "Area/Region must contain between 2 and 120 characters.";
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
    const slugs = publicBrandSlugs(brands.rows);
    return {
      navigation: {
        categories: publicCategoryViews(categories.rows).map(
          ({ id: _id, ...item }) => item
        ),
        brands: brands.rows.map((brand) => ({
          name: brand.name,
          slug: slugs.get(brand.id),
        })),
      },
      storeDetails: publicStoreDetails(store.rows[0]),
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
