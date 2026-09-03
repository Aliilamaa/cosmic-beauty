import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createCatalogImportService,
  planCatalogImport,
} from "../services/catalogImportService.js";
import { parseCatalogImportArguments } from "../scripts/importCatalog.js";

const headers = {
  products:
    "product_key,sku,product_name,brand,category_path,base_price_usd,sale_price_usd,stock,low_stock_threshold,description,ingredients,how_to_use,warnings,featured,set_type\n",
  variations:
    "product_key,variation_sku,options_json,pricing_mode,regular_price_usd,sale_price_usd,stock,low_stock_threshold\n",
  components: "set_sku,component_sku,quantity\n",
};
async function fixture({ products, variations = "", components = "" }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "catalog-import-"));
  await mkdir(path.join(root, "images"), { recursive: true });
  await writeFile(path.join(root, "products.csv"), headers.products + products);
  await writeFile(
    path.join(root, "variations.csv"),
    headers.variations + variations
  );
  await writeFile(
    path.join(root, "set-components.csv"),
    headers.components + components
  );
  return root;
}
function pool({ actor = true } = {}) {
  const query = async (sql) => {
    if (sql.includes("FROM catalog_brands"))
      return {
        rows: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            name: "Glow",
            is_active: true,
          },
        ],
      };
    if (sql.includes("FROM catalog_categories"))
      return {
        rows: [
          {
            id: "00000000-0000-4000-8000-000000000002",
            name: "Skin",
            parent_id: null,
            is_active: true,
            display_order: 0,
          },
        ],
      };
    if (sql.includes("FROM admin_users"))
      return {
        rowCount: actor ? 1 : 0,
        rows: actor ? [{ id: "00000000-0000-4000-8000-000000000003" }] : [],
      };
    if (sql.includes("pg_try_advisory_lock"))
      return { rows: [{ acquired: true }] };
    return { rows: [], rowCount: 0 };
  };
  return { query, connect: async () => ({ query, release() {} }) };
}

test("planner creates generic automatic variations and validates images without writes", async (t) => {
  const root = await fixture({
    products: "serum,,Serum,Glow,Skin,10.00,,,,A serum,,,,false,none\n",
    variations:
      'serum,SERUM-RED,"{""Shade"":{""value"":""Red"",""priceAdjustmentUsd"":""2.50""}}",automatic,,9.00,4,1\n',
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "images", "serum-1.jpg"), "image");
  await writeFile(path.join(root, "images", "SERUM-RED-1.jpg"), "image");
  let validated = 0;
  const plan = await planCatalogImport({
    inputDirectory: root,
    pool: pool(),
    validateImage: async () => {
      validated += 1;
      return {};
    },
  });
  assert.equal(plan.summary.variations, 1);
  assert.equal(validated, 2);
  assert.equal(
    plan.products[0].configuration.optionTypes[0].values[0]
      .priceAdjustmentCents,
    250
  );
  assert.equal(
    plan.products[0].configuration.variants[0].isRegularPriceOverridden,
    false
  );
});

test("planner accepts Manual Configurable prices without a parent pricing basis", async (t) => {
  const root = await fixture({
    products: "gummies,,Gummies,Glow,Skin,,,,,Gummies,,,,false,none\n",
    variations:
      'gummies,GUMMIES-60,"{""Size"":""60 Gummies""}",manual,25.00,,4,1\ngummies,GUMMIES-120,"{""Size"":""120 Gummies""}",manual,35.00,,3,1\n',
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "images", "gummies-1.jpg"), "image");
  const plan = await planCatalogImport({
    inputDirectory: root,
    pool: pool(),
    validateImage: async () => ({}),
  });
  assert.equal(plan.products[0].input.basePriceCents, null);
  assert.deepEqual(
    plan.products[0].configuration.variants.map(
      (variant) => variant.regularPriceCents
    ),
    [2500, 3500]
  );
});

test("planner rejects Automatic Configurable prices without a parent pricing basis", async (t) => {
  const root = await fixture({
    products: "gummies,,Gummies,Glow,Skin,,,,,Gummies,,,,false,none\n",
    variations:
      'gummies,GUMMIES-60,"{""Size"":""60 Gummies""}",automatic,,,4,1\n',
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "images", "gummies-1.jpg"), "image");
  await assert.rejects(
    () =>
      planCatalogImport({
        inputDirectory: root,
        pool: pool(),
        validateImage: async () => ({}),
      }),
    (error) =>
      error instanceof Error &&
      error.errors?.some(({ message }) => /Base price/i.test(message))
  );
});

test("dry run invokes no mutating service", async (t) => {
  const root = await fixture({
    products: "soap,SOAP-1,Soap,Glow,Skin,5.00,,2,1,Clean,,,,false,none\n",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "images", "SOAP-1-1.jpg"), "image");
  const fail = () => {
    throw new Error("write attempted");
  };
  const importer = createCatalogImportService({
    pool: pool(),
    validateImage: async () => ({}),
    productService: { createProduct: fail },
    inventoryService: { adjustInventory: fail },
  });
  assert.deepEqual(await importer.dryRun({ inputDirectory: root }), {
    products: 1,
    variations: 0,
    images: 1,
    customSets: 0,
  });
});

test("planner resolves Custom Set components through global planned SKUs", async (t) => {
  const root = await fixture({
    products:
      "a,ITEM-A,Item A,Glow,Skin,5.00,,4,1,A,,,,false,none\nb,ITEM-B,Item B,Glow,Skin,6.00,,3,1,B,,,,false,none\nset,SET-1,Set,Glow,Skin,10.00,,0,1,Set,,,,false,custom\n",
    components: "SET-1,ITEM-A,1\nSET-1,ITEM-B,2\n",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const sku of ["ITEM-A", "ITEM-B", "SET-1"])
    await writeFile(path.join(root, "images", `${sku}-1.jpg`), "image");
  const plan = await planCatalogImport({
    inputDirectory: root,
    pool: pool(),
    validateImage: async () => ({}),
  });
  assert.equal(plan.summary.customSets, 1);
  assert.equal(
    plan.products.find((product) => product.sku === "SET-1").input
      .basePriceCents,
    null
  );
  assert.equal(
    plan.products.find((product) => product.sku === "SET-1")
      .customSetManualPriceCents,
    1000
  );
  assert.deepEqual(
    plan.products.find((product) => product.sku === "SET-1").setComponents,
    [
      { sku: "ITEM-A", requiredQuantity: 1 },
      { sku: "ITEM-B", requiredQuantity: 2 },
    ]
  );
});

test("real import compensates through existing product deletion after injected failure", async (t) => {
  const root = await fixture({
    products:
      "one,ONE-1,One,Glow,Skin,5.00,,2,1,One,,,,false,none\ntwo,TWO-1,Two,Glow,Skin,6.00,,0,1,Two,,,,false,none\n",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "images", "ONE-1-1.jpg"), "image");
  await writeFile(path.join(root, "images", "TWO-1-1.jpg"), "image");
  let creates = 0;
  const deleted = [];
  let adjustments = 0;
  const productService = {
    async createProduct() {
      creates += 1;
      if (creates === 2) throw new Error("injected");
      return { id: "00000000-0000-4000-8000-000000000010", version: 1 };
    },
    async getProduct(id) {
      return { id, version: 2 };
    },
    async deleteProduct(id) {
      deleted.push(id);
    },
  };
  const imageService = {
    async addImage(_id, input) {
      await rm(input.file.path, { force: true });
      return { image: { id: randomUUID() }, productVersion: 2 };
    },
  };
  const importer = createCatalogImportService({
    pool: pool(),
    validateImage: async () => ({}),
    imageStorage: {},
    productService,
    inventoryService: {
      adjustInventory() {
        adjustments += 1;
      },
    },
    imageService,
    cleanupService: {
      async runBatch() {
        return { failures: 0 };
      },
    },
  });
  await assert.rejects(
    () =>
      importer.importCatalog({ inputDirectory: root, actorUsername: "owner" }),
    /injected/
  );
  assert.equal(deleted.length, 1);
  assert.equal(adjustments, 1);
});

test("CLI arguments require an actor only for real imports", () => {
  assert.deepEqual(parseCatalogImportArguments(["--dry-run"]), {
    dryRun: true,
    actorUsername: null,
    input: null,
  });
  assert.throws(
    () => parseCatalogImportArguments([]),
    /requires --actor-username/
  );
});
