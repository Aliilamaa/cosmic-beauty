import {
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createId } from "../utils/authTokens.js";
import { parseCatalogCsv } from "../utils/catalogCsv.js";
import {
  validateOptionType,
  validateProduct,
  validateSku,
  validateVariant,
} from "../utils/catalogValidation.js";
import { IMAGE_LIMITS, processProductImage } from "../utils/imageProcessing.js";
import { calculateVariantRegularPriceCents } from "../utils/pricing.js";
import { normalizeUsername } from "../utils/validation.js";
import { createCatalogBrandService } from "./catalogBrandService.js";
import { createCatalogCategoryService } from "./catalogCategoryService.js";
import { createCatalogImageCleanupService } from "./catalogImageCleanupService.js";
import { createCatalogImageService } from "./catalogImageService.js";
import { createCatalogProductService } from "./catalogProductService.js";
import { createInventoryService } from "./inventoryService.js";

const IMPORT_LOCK_ID = 2026082901;
const MAX_CENTS = 2_147_483_647;
const IMAGE_EXTENSIONS = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);
const FILES = Object.freeze({
  "products.csv": [
    "product_key",
    "sku",
    "product_name",
    "brand",
    "category_path",
    "base_price_usd",
    "sale_price_usd",
    "stock",
    "low_stock_threshold",
    "description",
    "ingredients",
    "how_to_use",
    "warnings",
    "featured",
    "set_type",
  ],
  "variations.csv": [
    "product_key",
    "variation_sku",
    "options_json",
    "pricing_mode",
    "regular_price_usd",
    "sale_price_usd",
    "stock",
    "low_stock_threshold",
  ],
  "set-components.csv": ["set_sku", "component_sku", "quantity"],
});

export class CatalogImportError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = "CatalogImportError";
    this.code = "CATALOG_IMPORT_INVALID";
    this.errors = errors;
  }
}

function normalized(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}
function required(value, name) {
  const result = String(value ?? "").trim();
  if (!result) throw new Error(`${name} is required`);
  return result;
}
function integer(value, name, { optional = false, minimum = 0 } = {}) {
  const text = String(value ?? "").trim();
  if (!text && optional) return null;
  if (!/^\d+$/.test(text) || Number(text) < minimum || Number(text) > MAX_CENTS)
    throw new Error(`${name} must be an integer of at least ${minimum}`);
  return Number(text);
}
export function parseUsdCents(
  value,
  name,
  { optional = false, allowZero = false } = {}
) {
  const text = String(value ?? "").trim();
  if (!text && optional) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match)
    throw new Error(
      `${name} must be a USD amount with at most two decimal places`
    );
  const cents =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (
    !Number.isSafeInteger(cents) ||
    cents > MAX_CENTS ||
    (!allowZero && cents < 1)
  )
    throw new Error(`${name} is outside the supported USD range`);
  return cents;
}
function boolean(value, name) {
  const text = normalized(value);
  if (text === "true") return true;
  if (text === "false" || text === "") return false;
  throw new Error(`${name} must be true or false`);
}
function checkHeaders(file, parsed) {
  const expected = FILES[file];
  if (
    parsed.headers.length !== expected.length ||
    parsed.headers.some((header, index) => header !== expected[index])
  )
    throw new CatalogImportError(
      `${file} headers must be exactly: ${expected.join(", ")}`
    );
}
function sortErrors(errors) {
  return errors.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.row - b.row ||
      a.message.localeCompare(b.message)
  );
}
function categoryIndex(categories) {
  const byId = new Map(categories.map((item) => [item.id, item]));
  const paths = new Map(),
    visiting = new Set(),
    errors = [];
  function pathFor(item) {
    if (paths.has(item.id)) return paths.get(item.id);
    if (visiting.has(item.id)) {
      errors.push(`Category '${item.name}' is part of a parent cycle`);
      return null;
    }
    visiting.add(item.id);
    let path = item.name;
    if (item.parentId) {
      const parent = byId.get(item.parentId);
      if (!parent) {
        errors.push(`Category '${item.name}' has a missing parent`);
        path = null;
      } else if (!parent.isActive) {
        errors.push(`Category '${item.name}' has an inactive ancestor`);
        path = null;
      } else {
        const parentPath = pathFor(parent);
        path = parentPath ? `${parentPath} / ${item.name}` : null;
      }
    }
    visiting.delete(item.id);
    paths.set(item.id, path);
    return path;
  }
  const result = new Map();
  for (const item of categories.filter((category) => category.isActive)) {
    const path = pathFor(item);
    if (!path) continue;
    const key = normalized(path);
    if (result.has(key))
      errors.push(`Duplicate active category path '${path}'`);
    else result.set(key, item);
  }
  if (errors.length)
    throw new CatalogImportError(
      "Catalog category hierarchy is invalid",
      errors.map((message) => ({ file: "database", row: 0, message }))
    );
  return result;
}
async function readTables(inputDirectory) {
  const result = {};
  for (const file of Object.keys(FILES)) {
    const filePath = path.join(inputDirectory, file),
      details = await stat(filePath);
    if (!details.isFile() || details.size > 5 * 1024 * 1024)
      throw new CatalogImportError(
        `${file} must be a file no larger than 5 MB`
      );
    const parsed = parseCatalogCsv(await readFile(filePath));
    checkHeaders(file, parsed);
    result[file] = parsed.rows;
  }
  return result;
}
function rowAttempt(errors, file, row, callback) {
  try {
    return callback();
  } catch (error) {
    errors.push({ file, row: row.rowNumber, message: error.message });
    return null;
  }
}
function buildConfiguration(product, rows, errors, makeId) {
  if (!rows.length) return null;
  const types = new Map(),
    combinations = new Set(),
    variants = [];
  for (const row of rows)
    rowAttempt(errors, "variations.csv", row, () => {
      const sku = validateSku(row.values.variation_sku, "Variation SKU");
      let options;
      try {
        options = JSON.parse(required(row.values.options_json, "options_json"));
      } catch {
        throw new Error("options_json must be a JSON object");
      }
      if (
        !options ||
        Array.isArray(options) ||
        typeof options !== "object" ||
        !Object.keys(options).length
      )
        throw new Error("options_json must contain at least one Option");
      const selected = [];
      for (const [rawName, rawDefinition] of Object.entries(options)) {
        const name = required(rawName, "Option name"),
          key = normalized(name);
        const definition =
          typeof rawDefinition === "string"
            ? { value: rawDefinition }
            : rawDefinition;
        if (
          !definition ||
          Array.isArray(definition) ||
          typeof definition !== "object"
        )
          throw new Error(`${name} must define a value`);
        const value = required(definition.value, `${name} value`),
          valueKey = normalized(value);
        const adjustment =
          parseUsdCents(
            definition.priceAdjustmentUsd ?? "",
            `${name} price adjustment`,
            { optional: true, allowZero: true }
          ) ?? 0;
        let type = types.get(key);
        if (!type) {
          type = {
            id: makeId(),
            name,
            isActive: true,
            values: [],
            byValue: new Map(),
          };
          types.set(key, type);
        }
        let optionValue = type.byValue.get(valueKey);
        if (!optionValue) {
          optionValue = {
            id: makeId(),
            value,
            priceAdjustmentCents: adjustment,
            isActive: true,
          };
          type.byValue.set(valueKey, optionValue);
          type.values.push(optionValue);
        } else if (optionValue.priceAdjustmentCents !== adjustment)
          throw new Error(
            `${name} = ${value} uses conflicting price adjustments`
          );
        selected.push([key, optionValue.id]);
      }
      const selectionKey = selected
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, id]) => `${key}:${id}`)
        .join("|");
      if (combinations.has(selectionKey))
        throw new Error("Variation option combination is duplicated");
      combinations.add(selectionKey);
      const mode = normalized(row.values.pricing_mode) || "automatic";
      if (!["automatic", "manual"].includes(mode))
        throw new Error("pricing_mode must be automatic or manual");
      const regularPriceCents = parseUsdCents(
        row.values.regular_price_usd,
        "regular_price_usd",
        { optional: mode === "automatic" }
      );
      const variant = validateVariant({
        id: makeId(),
        sku,
        regularPriceCents,
        isRegularPriceOverridden: mode === "manual",
        salePriceCents: parseUsdCents(
          row.values.sale_price_usd,
          "sale_price_usd",
          { optional: true }
        ),
        lowStockThreshold: integer(
          row.values.low_stock_threshold,
          "low_stock_threshold",
          { optional: true }
        ),
        isActive: true,
        isDefault: false,
        optionValueIds: selected.map(([, id]) => id),
      });
      variants.push({ ...variant, stock: integer(row.values.stock, "stock") });
    });
  const optionTypes = [...types.values()].map(
    ({ byValue: _ignored, ...type }) => validateOptionType(type)
  );
  if (optionTypes.length > 5)
    errors.push({
      file: "variations.csv",
      row: rows[0].rowNumber,
      message: "A product may have at most five Options",
    });
  if (variants.length > 500)
    errors.push({
      file: "variations.csv",
      row: rows[0].rowNumber,
      message: "A product may have at most 500 Variations",
    });
  const adjustmentsByValue = new Map(
    optionTypes.flatMap((type) =>
      type.values.map((value) => [value.id, value.priceAdjustmentCents])
    )
  );
  for (const [index, variant] of variants.entries()) {
    try {
      const effective = variant.isRegularPriceOverridden
        ? variant.regularPriceCents
        : calculateVariantRegularPriceCents(
            product.basePriceCents,
            variant.optionValueIds.map((id) => adjustmentsByValue.get(id))
          );
      if (
        variant.salePriceCents !== null &&
        variant.salePriceCents >= effective
      )
        throw new Error(
          `Sale price for ${variant.sku} must be lower than its regular price`
        );
    } catch (error) {
      errors.push({
        file: "variations.csv",
        row: rows[index]?.rowNumber ?? rows[0].rowNumber,
        message: error.message,
      });
    }
  }
  const typeKeys = new Set(types.keys());
  for (const [index, variant] of variants.entries())
    if (variant.optionValueIds.length !== typeKeys.size)
      errors.push({
        file: "variations.csv",
        row: rows[index]?.rowNumber ?? rows[0].rowNumber,
        message: `Variation ${variant.sku} must select one value for every Option`,
      });
  return { optionTypes, variants };
}

async function discoverImages(inputDirectory, products, validateImage, errors) {
  const imageDirectory = path.join(inputDirectory, "images");
  let entries;
  try {
    entries = await readdir(imageDirectory, { withFileTypes: true });
  } catch {
    errors.push({
      file: "images",
      row: 0,
      message: "images directory is required",
    });
    return;
  }
  const owners = new Map();
  for (const product of products) {
    owners.set(normalized(product.key), { product });
    if (product.sku) owners.set(normalized(product.sku), { product });
    for (const variant of product.configuration?.variants ?? [])
      owners.set(normalized(variant.sku), { product, variant });
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile()) continue;
    const extension = path.extname(entry.name).toLowerCase(),
      mime = IMAGE_EXTENSIONS.get(extension);
    if (!mime) {
      errors.push({
        file: `images/${entry.name}`,
        row: 0,
        message: "Unsupported image extension",
      });
      continue;
    }
    const match = /^(.*)-(\d+)$/.exec(path.basename(entry.name, extension));
    const owner = match && owners.get(normalized(match[1]));
    if (!owner) {
      errors.push({
        file: `images/${entry.name}`,
        row: 0,
        message: "Image name does not match a product_key or SKU",
      });
      continue;
    }
    const image = {
      path: path.join(imageDirectory, entry.name),
      name: entry.name,
      mime,
      ordinal: Number(match[2]),
      variant: owner.variant ?? null,
    };
    owner.product.images.push(image);
  }
  for (const product of products) {
    product.images.sort(
      (a, b) =>
        Number(Boolean(a.variant)) - Number(Boolean(b.variant)) ||
        a.ordinal - b.ordinal ||
        a.name.localeCompare(b.name)
    );
    if (product.images.length > 6)
      errors.push({
        file: "images",
        row: product.rowNumber,
        message: `${product.key} exceeds six images`,
      });
    for (const image of product.images)
      try {
        const details = await stat(image.path);
        if (!details.isFile() || details.size > IMAGE_LIMITS.incomingBytes)
          throw new Error("Product images must be no larger than 3 MB");
        await validateImage(await readFile(image.path), {
          declaredMimeType: image.mime,
        });
      } catch (error) {
        errors.push({
          file: `images/${image.name}`,
          row: 0,
          message: error.message,
        });
      }
  }
}

export async function planCatalogImport({
  inputDirectory,
  pool,
  validateImage = processProductImage,
  makeId = createId,
}) {
  const directory = path.resolve(inputDirectory);
  const info = await stat(directory).catch(() => null);
  if (!info?.isDirectory())
    throw new CatalogImportError(
      `Input directory does not exist: ${directory}`
    );
  const tables = await readTables(directory),
    errors = [];
  const [brands, categories] = await Promise.all([
    createCatalogBrandService({ pool }).listBrands(),
    createCatalogCategoryService({ pool }).listCategories(),
  ]);
  const brandsByName = new Map(
    brands
      .filter((item) => item.isActive)
      .map((item) => [normalized(item.name), item])
  );
  const categoriesByPath = categoryIndex(categories);
  const variationsByProduct = new Map();
  for (const row of tables["variations.csv"]) {
    const key = normalized(row.values.product_key);
    if (!variationsByProduct.has(key)) variationsByProduct.set(key, []);
    variationsByProduct.get(key).push(row);
  }
  const products = [],
    keys = new Set(),
    plannedSkus = new Map();
  for (const row of tables["products.csv"]) {
    const product = rowAttempt(errors, "products.csv", row, () => {
      const key = required(row.values.product_key, "product_key"),
        keyIndex = normalized(key);
      if (keys.has(keyIndex)) throw new Error(`Duplicate product_key '${key}'`);
      keys.add(keyIndex);
      const name = required(row.values.product_name, "product_name");
      const brand = brandsByName.get(
        normalized(required(row.values.brand, "brand"))
      );
      if (!brand)
        throw new Error(`Active brand '${row.values.brand}' was not found`);
      const category = categoriesByPath.get(
        normalized(required(row.values.category_path, "category_path"))
      );
      if (!category)
        throw new Error(
          `Active category path '${row.values.category_path}' was not found`
        );
      const setType = normalized(row.values.set_type) || "none";
      if (!["none", "ready", "custom"].includes(setType))
        throw new Error("set_type must be none, ready, or custom");
      const variationRows = variationsByProduct.get(keyIndex) ?? [],
        configurable = setType === "none" && variationRows.length > 0;
      if (setType !== "none" && variationRows.length)
        throw new Error("Ready and Custom Sets cannot contain Variations");
      const sku = configurable
        ? null
        : validateSku(required(row.values.sku, "sku"));
      if (configurable && String(row.values.sku).trim())
        throw new Error(
          "Configurable product sku must be blank; use variation_sku"
        );
      if (
        configurable &&
        (String(row.values.sale_price_usd).trim() ||
          String(row.values.low_stock_threshold).trim())
      )
        throw new Error(
          "Configurable product sale price and low-stock threshold must be blank; use Variation values"
        );
      const stock = integer(row.values.stock, "stock", {
        optional: configurable,
      });
      if (configurable && stock !== null)
        throw new Error(
          "Configurable product stock must be blank; use variation stock"
        );
      if (setType === "custom" && stock !== 0)
        throw new Error("Custom Set stock must be 0");
      const importedBasePriceCents = parseUsdCents(
          row.values.base_price_usd,
          "base_price_usd",
          { optional: configurable }
        ),
        importedSalePriceCents = configurable
          ? null
          : parseUsdCents(row.values.sale_price_usd, "sale_price_usd", {
              optional: true,
            });
      const input = validateProduct({
        name,
        brandId: brand.id,
        categoryId: category.id,
        description: row.values.description,
        ingredients: row.values.ingredients,
        howToUse: row.values.how_to_use,
        warnings: row.values.warnings,
        isFeatured: boolean(row.values.featured, "featured"),
        basePriceCents: setType === "custom" ? null : importedBasePriceCents,
        sellableMode: configurable ? "configurable" : "simple",
        setType,
        simpleSku: sku,
        simpleSalePriceCents:
          configurable || setType === "custom" ? null : importedSalePriceCents,
        simpleLowStockThreshold:
          configurable || setType === "custom"
            ? null
            : integer(row.values.low_stock_threshold, "low_stock_threshold", {
                optional: true,
              }),
      });
      if (
        setType === "custom" &&
        importedSalePriceCents !== null &&
        importedSalePriceCents >= importedBasePriceCents
      )
        throw new Error(
          "Custom Set sale price must be lower than its imported legacy price"
        );
      const configuration = configurable
        ? buildConfiguration(
            {
              key,
              basePriceCents: input.basePriceCents,
            },
            variationRows,
            errors,
            makeId
          )
        : null;
      return {
        key,
        rowNumber: row.rowNumber,
        sku,
        setType,
        stock: stock ?? 0,
        input,
        customSetManualPriceCents:
          setType === "custom"
            ? (importedSalePriceCents ?? importedBasePriceCents)
            : null,
        configuration,
        images: [],
        setComponents: [],
      };
    });
    if (product) products.push(product);
  }
  for (const key of variationsByProduct.keys())
    if (!keys.has(key))
      errors.push({
        file: "variations.csv",
        row: variationsByProduct.get(key)[0].rowNumber,
        message: `Unknown product_key '${variationsByProduct.get(key)[0].values.product_key}'`,
      });
  for (const product of products) {
    const sellables =
      product.configuration?.variants ??
      (product.sku ? [{ sku: product.sku, stock: product.stock }] : []);
    for (const sellable of sellables) {
      if (plannedSkus.has(sellable.sku))
        errors.push({
          file: "products.csv",
          row: product.rowNumber,
          message: `SKU '${sellable.sku}' is duplicated in the import`,
        });
      plannedSkus.set(sellable.sku, { product, stock: sellable.stock });
    }
  }
  const skuNames = [...plannedSkus.keys()];
  const existing = skuNames.length
    ? await pool.query(
        "SELECT sku FROM catalog_skus WHERE sku=ANY($1::varchar[]) ORDER BY sku",
        [skuNames]
      )
    : { rows: [] };
  for (const item of existing.rows)
    errors.push({
      file: "products.csv",
      row: plannedSkus.get(item.sku)?.product.rowNumber ?? 0,
      message: `SKU '${item.sku}' is already in use`,
    });
  const componentRows = tables["set-components.csv"];
  const componentSkus = [
    ...new Set(
      componentRows
        .map((row) => String(row.values.component_sku).trim().toUpperCase())
        .filter(Boolean)
    ),
  ];
  const external = componentSkus.length
    ? await pool.query(
        `SELECT registry.sku,COALESCE(simple_product.set_type,variant_product.set_type) set_type,
            CASE WHEN registry.product_id IS NOT NULL THEN simple_level.available_quantity ELSE variant_level.available_quantity END available_quantity
       FROM catalog_skus registry LEFT JOIN catalog_products simple_product ON simple_product.id=registry.product_id
       LEFT JOIN simple_inventory_levels simple_level ON simple_level.product_id=registry.product_id
       LEFT JOIN product_variants variant ON variant.id=registry.variant_id
       LEFT JOIN catalog_products variant_product ON variant_product.id=variant.product_id
       LEFT JOIN inventory_levels variant_level ON variant_level.variant_id=registry.variant_id
      WHERE registry.sku=ANY($1::varchar[])`,
        [componentSkus]
      )
    : { rows: [] };
  const available = new Map(
    external.rows.map((row) => [
      row.sku,
      { stock: Number(row.available_quantity ?? 0), setType: row.set_type },
    ])
  );
  for (const [sku, item] of plannedSkus)
    available.set(sku, { stock: item.stock, setType: item.product.setType });
  const productBySku = new Map(
    products.filter((item) => item.sku).map((item) => [item.sku, item])
  );
  for (const row of componentRows)
    rowAttempt(errors, "set-components.csv", row, () => {
      const setSku = validateSku(row.values.set_sku, "Set SKU"),
        componentSku = validateSku(row.values.component_sku, "Component SKU"),
        quantity = integer(row.values.quantity, "quantity", { minimum: 1 });
      const set = productBySku.get(setSku);
      if (!set || set.setType !== "custom")
        throw new Error(`Custom Set '${setSku}' was not found in products.csv`);
      if (set.setComponents.some((item) => item.sku === componentSku))
        throw new Error(
          `Component SKU '${componentSku}' is duplicated for ${setSku}`
        );
      const component = available.get(componentSku);
      if (!component)
        throw new Error(`Component SKU '${componentSku}' does not exist`);
      if (component.setType === "custom" || componentSku === setSku)
        throw new Error(
          "A Custom Set cannot contain itself or another Custom Set"
        );
      if (component.stock < quantity)
        throw new Error(
          `Component SKU '${componentSku}' has insufficient available stock`
        );
      set.setComponents.push({ sku: componentSku, requiredQuantity: quantity });
    });
  for (const product of products.filter((item) => item.setType === "custom"))
    if (product.setComponents.length < 2)
      errors.push({
        file: "set-components.csv",
        row: product.rowNumber,
        message: "A Custom Set must contain at least 2 different items.",
      });
  await discoverImages(directory, products, validateImage, errors);
  if (errors.length)
    throw new CatalogImportError(
      `Catalog import validation failed with ${errors.length} error(s)`,
      sortErrors(errors)
    );
  return {
    inputDirectory: directory,
    products,
    summary: {
      products: products.length,
      variations: products.reduce(
        (sum, item) => sum + (item.configuration?.variants.length ?? 0),
        0
      ),
      images: products.reduce((sum, item) => sum + item.images.length, 0),
      customSets: products.filter((item) => item.setType === "custom").length,
    },
  };
}

async function saveJournal(file, journal) {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(journal, null, 2)}\n`, {
    flag: "w",
  });
  await rename(temporary, file);
}
export function createCatalogImportService({
  pool,
  imageStorage,
  validateImage = processProductImage,
  productService = createCatalogProductService({ pool }),
  inventoryService = createInventoryService({ pool }),
  imageService = imageStorage
    ? createCatalogImageService({ pool, imageStorage })
    : null,
  cleanupService = imageStorage
    ? createCatalogImageCleanupService({ pool, imageStorage })
    : null,
}) {
  async function dryRun({ inputDirectory, expectedDatabase }) {
    const client = await pool.connect();
    let transactionStarted = false,
      database,
      before;
    const countsSql = `SELECT
      (SELECT count(*)::integer FROM catalog_products) products,
      (SELECT count(*)::integer FROM product_variants) variations,
      (SELECT count(*)::integer FROM simple_inventory_levels) simple_inventory_levels,
      (SELECT count(*)::integer FROM inventory_levels) variant_inventory_levels,
      (SELECT count(*)::integer FROM product_images) images`;
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      transactionStarted = true;
      const identity = await client.query(
        "SELECT current_database() database,current_user role,current_setting('transaction_read_only')::boolean read_only"
      );
      database = identity.rows[0];
      if (!expectedDatabase || database.database !== expectedDatabase)
        throw new CatalogImportError(
          `Refusing dry run against unexpected database '${database.database}'`
        );
      if (!database.read_only)
        throw new CatalogImportError("Dry-run transaction is not read only");
      before = (await client.query(countsSql)).rows[0];
      const transactionPool = {
        query: (...arguments_) => client.query(...arguments_),
      };
      const plan = await planCatalogImport({
        inputDirectory,
        pool: transactionPool,
        validateImage,
      });
      const afterPlanning = (await client.query(countsSql)).rows[0];
      if (JSON.stringify(before) !== JSON.stringify(afterPlanning))
        throw new CatalogImportError(
          "Catalog counts changed inside the read-only dry run"
        );
      await client.query("ROLLBACK");
      transactionStarted = false;
      const afterRollback = (await pool.query(countsSql)).rows[0];
      if (JSON.stringify(before) !== JSON.stringify(afterRollback))
        throw new CatalogImportError(
          "Catalog counts changed after the dry-run rollback"
        );
      return {
        ...plan.summary,
        simpleProducts: plan.products.filter(
          (item) => !item.configuration && item.setType === "none"
        ).length,
        configurableParents: plan.products.filter((item) => item.configuration)
          .length,
        readySets: plan.products.filter((item) => item.setType === "ready")
          .length,
        productsWithoutImages: plan.products.filter(
          (item) => item.images.length === 0
        ).length,
        draftProducts: plan.products.length,
        databaseSafety: {
          database: database.database,
          role: database.role,
          readOnly: database.read_only,
          rollbackConfirmed: true,
          countsBefore: before,
          countsAfter: afterRollback,
        },
      };
    } catch (error) {
      if (transactionStarted) {
        await client.query("ROLLBACK");
        transactionStarted = false;
      }
      const afterRollback = before
        ? (await pool.query(countsSql)).rows[0]
        : null;
      const countsEqual =
        before && JSON.stringify(before) === JSON.stringify(afterRollback);
      error.dryRunSafety = {
        database: database?.database ?? null,
        role: database?.role ?? null,
        readOnly: database?.read_only === true,
        rollbackConfirmed: true,
        countsBefore: before ?? null,
        countsAfter: afterRollback,
        countsEqual: Boolean(countsEqual),
      };
      if (before && !countsEqual)
        throw new CatalogImportError(
          "Catalog counts changed after failed dry-run rollback",
          [],
          { cause: error }
        );
      throw error;
    } finally {
      if (transactionStarted) await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  }
  async function cleanup(journal, actorUserId) {
    const failures = [];
    const ordered = [...journal.created].sort(
      (a, b) =>
        Number(b.setType === "custom") - Number(a.setType === "custom") ||
        b.order - a.order
    );
    for (const entry of ordered)
      try {
        const current = await productService.getProduct(entry.id);
        await productService.deleteProduct(
          entry.id,
          { version: current.version },
          actorUserId
        );
      } catch (error) {
        failures.push(`${entry.key}: ${error.message}`);
      }
    if (!failures.length && cleanupService) {
      const outcome = await cleanupService.runBatch(100);
      if (outcome.failures)
        failures.push(`${outcome.failures} image cleanup operation(s) failed`);
    }
    return failures;
  }
  async function importCatalog({ inputDirectory, actorUsername }) {
    if (!imageService)
      throw new CatalogImportError(
        "Image storage is required for a real import"
      );
    const lockClient = await pool.connect();
    let acquired = false,
      journalFile = path.join(
        path.resolve(inputDirectory),
        ".catalog-import-journal.json"
      ),
      journal;
    try {
      const lock = await lockClient.query(
        "SELECT pg_try_advisory_lock($1) acquired",
        [IMPORT_LOCK_ID]
      );
      acquired = lock.rows[0].acquired;
      if (!acquired)
        throw new CatalogImportError(
          "Another catalog import is already running"
        );
      const username = normalizeUsername(actorUsername);
      const actor = await lockClient.query(
        "SELECT id FROM admin_users WHERE username=$1 AND role='admin' AND is_active",
        [username]
      );
      if (!actor.rowCount)
        throw new CatalogImportError(
          "--actor-username must identify an active Admin"
        );
      const actorUserId = actor.rows[0].id;
      const stale = await readFile(journalFile, "utf8")
        .then(JSON.parse)
        .catch((error) =>
          error.code === "ENOENT" ? null : Promise.reject(error)
        );
      if (stale?.created?.length) {
        const failures = await cleanup(stale, actorUserId);
        if (failures.length)
          throw new CatalogImportError(
            "Previous import cleanup is incomplete",
            failures.map((message) => ({
              file: ".catalog-import-journal.json",
              row: 0,
              message,
            }))
          );
        await rm(journalFile, { force: true });
      }
      const plan = await planCatalogImport({
        inputDirectory,
        pool,
        validateImage,
      });
      journal = {
        version: 1,
        status: "running",
        createdAt: new Date().toISOString(),
        created: [],
      };
      await saveJournal(journalFile, journal);
      for (const [order, item] of plan.products.entries()) {
        let product = await productService.createProduct(
          item.input,
          actorUserId
        );
        journal.created.push({
          id: product.id,
          key: item.key,
          setType: item.setType,
          order,
        });
        await saveJournal(journalFile, journal);
        const imageIds = new Map(),
          temporaryDirectory = await mkdtemp(
            path.join(os.tmpdir(), "cosmic-catalog-import-")
          );
        try {
          for (const [imageOrder, image] of item.images.entries()) {
            const temporaryPath = path.join(
              temporaryDirectory,
              `cosmic-product-image-${createId()}.upload`
            );
            await copyFile(image.path, temporaryPath);
            const added = await imageService.addImage(
              product.id,
              {
                file: { path: temporaryPath, mimetype: image.mime },
                expectedVersion: product.version,
                altText: image.variant
                  ? `${item.input.name} ${image.variant.sku}`
                  : `${item.input.name} ${imageOrder + 1}`,
              },
              actorUserId
            );
            product.version = added.productVersion;
            if (image.variant && !imageIds.has(image.variant.id))
              imageIds.set(image.variant.id, added.image.id);
          }
        } finally {
          await rm(temporaryDirectory, { recursive: true, force: true });
        }
        if (item.configuration) {
          const result = await productService.replaceConfiguration(
            product.id,
            {
              version: product.version,
              optionTypes: item.configuration.optionTypes,
              variants: item.configuration.variants.map((variant) => ({
                ...variant,
                galleryImageId: imageIds.get(variant.id) ?? null,
              })),
            },
            actorUserId
          );
          product.version = result.version;
          for (const variant of item.configuration.variants)
            if (variant.stock > 0)
              await inventoryService.adjustInventory(
                variant.id,
                {
                  requestId: createId(),
                  quantityChange: variant.stock,
                  reason: "new_stock_received",
                  note: "Bulk catalog import",
                },
                actorUserId
              );
        } else if (item.stock > 0)
          await inventoryService.adjustInventory(
            product.id,
            {
              requestId: createId(),
              quantityChange: item.stock,
              reason: "new_stock_received",
              note: "Bulk catalog import",
            },
            actorUserId
          );
      }
      for (const item of plan.products.filter(
        (product) => product.setType === "custom"
      )) {
        const entry = journal.created.find(
            (created) => created.key === item.key
          ),
          current = await productService.getProduct(entry.id);
        await productService.replaceSetConfiguration(
          entry.id,
          {
            version: current.version,
            setType: "custom",
            groups: item.setComponents.map((component, index) => ({
              name: `Included item ${index + 1}`,
              requiredQuantity: component.requiredQuantity,
              choices: [{ sku: component.sku }],
            })),
            pricing: {
              mode: "manual",
              discountBasisPoints: null,
              manualPriceCents: item.customSetManualPriceCents,
            },
          },
          actorUserId
        );
      }
      await rm(journalFile, { force: true });
      return plan.summary;
    } catch (error) {
      if (journal?.created?.length) {
        const actor = await lockClient.query(
          "SELECT id FROM admin_users WHERE username=$1 AND role='admin' AND is_active",
          [normalizeUsername(actorUsername)]
        );
        const failures = actor.rowCount
          ? await cleanup(journal, actor.rows[0].id)
          : ["Import actor is unavailable for cleanup"];
        if (!failures.length) await rm(journalFile, { force: true });
        else
          throw new CatalogImportError(
            `${error.message}; compensating cleanup is incomplete`,
            failures.map((message) => ({
              file: ".catalog-import-journal.json",
              row: 0,
              message,
            })),
            { cause: error }
          );
      }
      throw error;
    } finally {
      if (acquired)
        await lockClient
          .query("SELECT pg_advisory_unlock($1)", [IMPORT_LOCK_ID])
          .catch(() => {});
      lockClient.release();
    }
  }
  return { dryRun, importCatalog };
}
