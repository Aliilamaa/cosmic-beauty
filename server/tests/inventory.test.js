import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { errorHandler } from "../middleware/errorHandler.js";
import { createInventoryRoutes } from "../routes/inventoryRoutes.js";
import { createInventoryService } from "../services/inventoryService.js";
import { AppError } from "../utils/appError.js";
import {
  validateInventoryAdjustment,
  validateLowStockThresholdUpdate,
} from "../utils/catalogValidation.js";

const IDS = {
  variant: "00000000-0000-4000-8000-000000000001",
  actor: "00000000-0000-4000-8000-000000000002",
  request: "00000000-0000-4000-8000-000000000004",
  history1: "00000000-0000-4000-8000-000000000005",
  history2: "00000000-0000-4000-8000-000000000006",
  product: "00000000-0000-4000-8000-000000000003",
};

const CLIENT_URL = "http://localhost:5173";

test("manual inventory request UUID remains separate from its source reference", () => {
  const value = validateInventoryAdjustment({
    requestId: IDS.request,
    quantityChange: -2,
    reason: "damaged_item",
    note: "Packaging damaged",
  });
  assert.equal(value.requestId, IDS.request);
  assert.equal(value.quantityChange, -2);
  assert.equal(value.reason, "damaged_item");
});

test("SEC3 inventory versions are retained, validated, and reject stale writes", async () => {
  const input = {
    requestId: IDS.request,
    quantityChange: 2,
    reason: "new_stock_received",
    version: 1,
  };
  assert.equal(validateInventoryAdjustment(input).version, 1);
  assert.equal(
    validateInventoryAdjustment({ ...input, version: undefined }).version,
    undefined
  );
  const statements = [];
  let connections = 0;
  let released = false;
  const service = createInventoryService({
    pool: {
      async connect() {
        connections += 1;
        return {
          async query(sql) {
            statements.push(sql);
            if (
              /^(BEGIN|ROLLBACK)/.test(sql) ||
              sql.includes("pg_advisory_xact_lock")
            )
              return { rows: [], rowCount: 0 };
            if (sql.includes("FROM inventory_history WHERE request_id"))
              return { rows: [], rowCount: 0 };
            if (sql.includes("SELECT product_id FROM product_variants"))
              return { rows: [{ product_id: IDS.product }], rowCount: 1 };
            if (sql.includes("SELECT status FROM catalog_products"))
              return { rows: [{ status: "active" }], rowCount: 1 };
            if (sql.includes("SELECT is_active FROM product_variants"))
              return { rows: [{ is_active: true }], rowCount: 1 };
            if (sql.includes("SELECT * FROM inventory_levels"))
              return {
                rows: [
                  { version: 2, on_hand_quantity: 5, reserved_quantity: 0 },
                ],
                rowCount: 1,
              };
            assert.fail(`Unexpected query: ${sql}`);
          },
          release() {
            released = true;
          },
        };
      },
    },
  });
  for (const version of [null, "1", 0, -1, 1.5, 2147483648, {}, []])
    await assert.rejects(
      service.adjustInventory(IDS.variant, { ...input, version }, IDS.actor),
      (error) => error.code === "CATALOG_VALIDATION_ERROR"
    );
  assert.equal(connections, 0, "malformed versions never reach the database");
  await assert.rejects(
    service.adjustInventory(IDS.variant, input, IDS.actor),
    (error) => error.code === "INVENTORY_VERSION_CONFLICT"
  );
  assert.equal(
    statements.some((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql)),
    false
  );
  assert.equal(statements.at(-1), "ROLLBACK");
  assert.equal(released, true);
});

test("SEC3 inventory replay accepts the original stale version without another adjustment", async () => {
  const statements = [];
  const service = createInventoryService({
    pool: {
      connect: async () => ({
        async query(sql) {
          statements.push(sql);
          if (
            /^(BEGIN|COMMIT)/.test(sql) ||
            sql.includes("pg_advisory_xact_lock")
          )
            return { rows: [], rowCount: 0 };
          if (sql.includes("FROM inventory_history WHERE request_id"))
            return {
              rows: [
                {
                  id: IDS.history1,
                  variant_id: IDS.variant,
                  on_hand_change: 2,
                  reserved_change: 0,
                  on_hand_after: 7,
                  available_after: 7,
                  source: "manual_adjustment",
                  source_reference_type: "inventory_adjustment",
                  source_reference_id: IDS.request,
                  reason: "new_stock_received",
                  note: null,
                  actor_user_id: IDS.actor,
                },
              ],
              rowCount: 1,
            };
          if (sql.includes("WITH sellable AS"))
            return {
              rows: [
                {
                  variant_id: IDS.variant,
                  inventory_version: 2,
                  on_hand_quantity: 7,
                  reserved_quantity: 0,
                  available_quantity: 7,
                },
              ],
              rowCount: 1,
            };
          assert.fail(`Replay must not adjust or check a new version: ${sql}`);
        },
        release() {},
      }),
    },
  });
  const result = await service.adjustInventory(
    IDS.variant,
    {
      requestId: IDS.request,
      quantityChange: 2,
      reason: "new_stock_received",
      version: 1,
    },
    IDS.actor
  );
  assert.equal(result.replayed, true);
  assert.equal(result.historyId, IDS.history1);
  assert.equal(result.quantityAfter, 7);
  assert.equal(result.availableQuantity, 7);
  assert.equal(result.inventory.inventoryVersion, 2);
  assert.equal(
    statements.some((sql) => /^(INSERT|UPDATE|DELETE)/.test(sql)),
    false
  );
  assert.equal(statements.at(-1), "COMMIT");
});

test("invalid reason directions fail before inventory connects or locks", async () => {
  let connections = 0;
  const service = createInventoryService({
    pool: {
      connect: async () => {
        connections += 1;
        throw new Error("Database connection must not be reached");
      },
    },
  });
  for (const [reason, quantityChange, message] of [
    ["new_stock_received", -1, /positive quantity change/],
    ["damaged_item", 1, /negative quantity change/],
    ["lost_item", 1, /negative quantity change/],
  ]) {
    await assert.rejects(
      service.adjustInventory(
        IDS.variant,
        { requestId: IDS.request, reason, quantityChange },
        IDS.actor
      ),
      (error) => {
        assert.equal(error.status, 422);
        assert.equal(error.code, "CATALOG_VALIDATION_ERROR");
        assert.match(error.message, message);
        return true;
      }
    );
  }
  assert.equal(connections, 0);
});

test("every valid manual reason direction enters the existing transaction path", async () => {
  const reached = new Error("Synthetic transaction path reached");
  let connections = 0;
  let releases = 0;
  const service = createInventoryService({
    pool: {
      connect: async () => {
        connections += 1;
        return {
          query: async (sql) => {
            if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [] };
            throw reached;
          },
          release() {
            releases += 1;
          },
        };
      },
    },
  });
  const valid = [
    ["new_stock_received", 1],
    ["damaged_item", -1],
    ["lost_item", -1],
    ["inventory_correction", 1],
    ["inventory_correction", -1],
    ["other", 1, "Synthetic addition"],
    ["other", -1, "Synthetic removal"],
  ];
  for (const [reason, quantityChange, note] of valid) {
    await assert.rejects(
      service.adjustInventory(
        IDS.variant,
        { requestId: IDS.request, reason, quantityChange, note },
        IDS.actor
      ),
      (error) => error === reached
    );
  }
  assert.equal(connections, valid.length);
  assert.equal(releases, valid.length);
});

test("threshold validation keeps stored null distinct from the effective default", () => {
  assert.deepEqual(
    validateLowStockThresholdUpdate({
      lowStockThreshold: null,
      version: 3,
      productVersion: 8,
    }),
    { lowStockThreshold: null, version: 3, productVersion: 8 }
  );
});

test("inventory listing excludes Archived/inactive records and paginates stock-state filters", async () => {
  let statement = "";
  let parameters;
  const pool = {
    query: async (sql, values) => {
      statement = sql;
      parameters = values;
      return {
        rows: [
          {
            variant_id: IDS.variant,
            product_id: "product",
            product_name: "Moon Cream",
            sku: "MOON-01",
            on_hand_quantity: 4,
            reserved_quantity: 1,
            available_quantity: 3,
            low_stock_threshold: 4,
            effective_low_stock_threshold: 4,
            inventory_version: 2,
            variant_version: 7,
            product_version: 11,
            total_count: 8,
          },
        ],
      };
    },
  };
  const result = await createInventoryService({ pool }).listInventory({
    search: "moon",
    stockState: "low_stock",
    page: 2,
    pageSize: 3,
  });
  assert.match(statement, /product_status<>'archived'/);
  assert.match(statement, /variant\.is_active/);
  assert.match(statement, /available_quantity>0/);
  assert.match(statement, /level\.version inventory_version/);
  assert.match(statement, /variant\.version variant_version/);
  assert.match(statement, /product\.version product_version/);
  assert.match(
    statement,
    /variant\.low_stock_threshold effective_low_stock_threshold/
  );
  assert.deepEqual(parameters, ["moon", 3, 3]);
  assert.deepEqual(result.inventory[0], {
    sellableId: IDS.variant,
    sellableType: "variant",
    variantId: IDS.variant,
    productId: "product",
    productName: "Moon Cream",
    primaryImage: null,
    sku: "MOON-01",
    onHandQuantity: 4,
    reservedQuantity: 1,
    availableQuantity: 3,
    lowStockThreshold: 4,
    effectiveLowStockThreshold: 4,
    stockState: "low_stock",
    isLowStock: true,
    inventoryVersion: 2,
    variantVersion: 7,
    productVersion: 11,
    updatedAt: undefined,
  });
  assert.equal(Object.hasOwn(result.inventory[0], "version"), false);
  assert.match(statement, /FROM product_images/);
  assert.deepEqual(result.pagination, {
    page: 2,
    pageSize: 3,
    total: 8,
    totalPages: 3,
  });
});

test("inventory listing preserves nullable defaults separately from a custom threshold of five", async () => {
  const baseRow = {
    variant_id: IDS.variant,
    product_id: IDS.product,
    product_name: "Moon Cream",
    sku: "MOON-01",
    on_hand_quantity: 6,
    reserved_quantity: 1,
    available_quantity: 5,
    effective_low_stock_threshold: 5,
    inventory_version: 3,
    variant_version: 7,
    product_version: 11,
    total_count: 1,
  };
  const listed = async (lowStockThreshold) =>
    createInventoryService({
      pool: {
        query: async () => ({
          rows: [{ ...baseRow, low_stock_threshold: lowStockThreshold }],
          rowCount: 1,
        }),
      },
    }).listInventory();

  const defaultThreshold = (await listed(null)).inventory[0];
  const customThreshold = (await listed(5)).inventory[0];
  assert.equal(defaultThreshold.lowStockThreshold, null);
  assert.equal(defaultThreshold.effectiveLowStockThreshold, 5);
  assert.equal(customThreshold.lowStockThreshold, 5);
  assert.equal(customThreshold.effectiveLowStockThreshold, 5);
  for (const item of [defaultThreshold, customThreshold]) {
    assert.equal(item.stockState, "low_stock");
    assert.equal(item.isLowStock, true);
    assert.equal(item.inventoryVersion, 3);
    assert.equal(item.variantVersion, 7);
    assert.equal(item.productVersion, 11);
  }
});

test("inventory list classification uses the effective threshold and keeps Sold Out distinct", async () => {
  const classify = async (availableQuantity) => {
    const result = await createInventoryService({
      pool: {
        query: async () => ({
          rows: [
            {
              variant_id: IDS.variant,
              product_id: IDS.product,
              product_name: "Moon Cream",
              sku: "MOON-01",
              on_hand_quantity: availableQuantity,
              reserved_quantity: 0,
              available_quantity: availableQuantity,
              low_stock_threshold: null,
              effective_low_stock_threshold: 5,
              inventory_version: 1,
              variant_version: 1,
              product_version: 1,
              total_count: 1,
            },
          ],
          rowCount: 1,
        }),
      },
    }).listInventory();
    return result.inventory[0];
  };
  assert.deepEqual(
    [(await classify(0)).stockState, (await classify(5)).stockState],
    ["sold_out", "low_stock"]
  );
  assert.equal((await classify(6)).stockState, "in_stock");
  assert.equal((await classify(0)).isLowStock, false);
});

test("inventory pagination keeps the total when a requested page is empty", async () => {
  let calls = 0;
  const pool = {
    query: async () => {
      calls += 1;
      return calls === 1
        ? { rows: [], rowCount: 0 }
        : { rows: [{ total: 51 }], rowCount: 1 };
    },
  };
  const result = await createInventoryService({ pool }).listInventory({
    page: 4,
    pageSize: 20,
  });
  assert.deepEqual(result.inventory, []);
  assert.deepEqual(result.pagination, {
    page: 4,
    pageSize: 20,
    total: 51,
    totalPages: 3,
  });
});

test("inventory history is cursor paginated with explicit available snapshots", async () => {
  const statements = [];
  const rows = [
    {
      id: IDS.history1,
      request_id: IDS.request,
      variant_id: IDS.variant,
      on_hand_before: 2,
      on_hand_change: 2,
      on_hand_after: 4,
      reserved_before: 0,
      reserved_change: 0,
      reserved_after: 0,
      available_before: 2,
      available_after: 4,
      source: "manual_adjustment",
      reason: "new_stock_received",
      occurred_at: new Date("2026-08-23T10:00:00.000Z"),
    },
    {
      id: IDS.history2,
      request_id: "00000000-0000-4000-8000-000000000007",
      variant_id: IDS.variant,
      on_hand_before: 1,
      on_hand_change: 1,
      on_hand_after: 2,
      reserved_before: 0,
      reserved_change: 0,
      reserved_after: 0,
      available_before: 1,
      available_after: 2,
      source: "manual_adjustment",
      reason: "new_stock_received",
      occurred_at: new Date("2026-08-23T09:00:00.000Z"),
    },
  ];
  const pool = {
    query: async (sql) => {
      statements.push(sql);
      if (sql.includes("SELECT 1 FROM product_variants"))
        return { rows: [{ value: 1 }], rowCount: 1 };
      return { rows, rowCount: rows.length };
    },
  };
  const service = createInventoryService({ pool });
  const first = await service.listHistory(IDS.variant, { pageSize: 1 });
  assert.equal(first.history[0].availableBefore, 2);
  assert.equal(first.history[0].availableAfter, 4);
  assert.ok(first.nextCursor);
  await service.listHistory(IDS.variant, {
    pageSize: 1,
    cursor: first.nextCursor,
  });
  assert.match(statements.at(-1), /\(history\.occurred_at,history\.id\)</);
});

test("manual adjustment locks variant/product then inventory and records approved source snapshots", async () => {
  const statements = [];
  const events = [];
  const client = {
    query: async (sql) => {
      statements.push(sql);
      if (sql.includes("FROM inventory_history WHERE request_id"))
        return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT product_id FROM product_variants"))
        return {
          rows: [{ product_id: "00000000-0000-4000-8000-000000000003" }],
          rowCount: 1,
        };
      if (sql.includes("SELECT status FROM catalog_products"))
        return {
          rows: [{ status: "draft" }],
          rowCount: 1,
        };
      if (sql.includes("SELECT is_active FROM product_variants"))
        return {
          rows: [{ is_active: true }],
          rowCount: 1,
        };
      if (sql.includes("SELECT * FROM inventory_levels"))
        return {
          rows: [
            {
              on_hand_quantity: 5,
              reserved_quantity: 1,
              available_quantity: 4,
              version: 1,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes("UPDATE inventory_levels"))
        return {
          rows: [
            {
              on_hand_quantity: 7,
              reserved_quantity: 1,
              available_quantity: 6,
              version: 2,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes("WITH sellable AS"))
        return {
          rows: [
            {
              sellable_id: IDS.variant,
              sellable_type: "variant",
              variant_id: IDS.variant,
              product_id: IDS.product,
              product_name: "Moon Cream",
              sku: "MOON-01",
              on_hand_quantity: 7,
              reserved_quantity: 1,
              available_quantity: 6,
              low_stock_threshold: 4,
              effective_low_stock_threshold: 4,
              inventory_version: 2,
              variant_version: 7,
              product_version: 11,
            },
          ],
          rowCount: 1,
        };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const result = await createInventoryService({
    pool: { connect: async () => client },
    realtimePublisher: {
      publishAdmin: (type, data) =>
        events.push({ type, data, afterCommit: statements.at(-1) }),
      publishPublic: (type, data) =>
        events.push({ type, data, afterCommit: statements.at(-1) }),
    },
  }).adjustInventory(
    IDS.variant,
    {
      requestId: IDS.request,
      quantityChange: 2,
      reason: "new_stock_received",
      version: 1,
    },
    IDS.actor
  );
  assert.equal(result.availableQuantity, 6);
  assert.deepEqual(result.inventory, {
    sellableId: IDS.variant,
    sellableType: "variant",
    variantId: IDS.variant,
    productId: IDS.product,
    productName: "Moon Cream",
    primaryImage: null,
    sku: "MOON-01",
    onHandQuantity: 7,
    reservedQuantity: 1,
    availableQuantity: 6,
    lowStockThreshold: 4,
    effectiveLowStockThreshold: 4,
    stockState: "in_stock",
    isLowStock: false,
    inventoryVersion: 2,
    variantVersion: 7,
    productVersion: 11,
    updatedAt: undefined,
  });
  const productLock = statements.findIndex((sql) =>
      /SELECT status FROM catalog_products.+FOR UPDATE/s.test(sql)
    ),
    variantLock = statements.findIndex((sql) =>
      /SELECT is_active FROM product_variants.+FOR UPDATE/s.test(sql)
    ),
    inventoryLock = statements.findIndex((sql) =>
      /inventory_levels WHERE variant_id=\$1 FOR UPDATE/.test(sql)
    );
  assert.ok(productLock >= 0 && productLock < variantLock);
  assert.ok(variantLock < inventoryLock);
  assert.ok(
    statements.some((sql) =>
      /inventory_levels WHERE variant_id=\$1 FOR UPDATE/.test(sql)
    )
  );
  const insert = statements.find((sql) =>
    sql.includes("INSERT INTO inventory_history")
  );
  assert.match(insert, /available_before,available_after/);
  assert.match(insert, /'manual_adjustment'/);
  assert.match(insert, /'inventory_adjustment'/);
  const historyInsert = statements.findIndex((sql) =>
      sql.includes("INSERT INTO inventory_history")
    ),
    levelUpdate = statements.findIndex((sql) =>
      sql.includes("UPDATE inventory_levels")
    );
  assert.ok(historyInsert < levelUpdate);
  assert.match(statements[levelUpdate], /last_history_id=\$3/);
  assert.deepEqual(
    events.map(({ type, afterCommit }) => [type, afterCommit]),
    [
      ["inventory.updated", "COMMIT"],
      ["product.updated", "COMMIT"],
      ["product.availability_changed", "COMMIT"],
    ]
  );
});

test("inventory overflow is a controlled conflict before database mutation", async () => {
  let updated = false;
  const events = [];
  const client = {
    query: async (sql) => {
      if (sql.includes("FROM inventory_history WHERE request_id"))
        return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT product_id FROM product_variants"))
        return {
          rows: [{ product_id: "00000000-0000-4000-8000-000000000003" }],
          rowCount: 1,
        };
      if (sql.includes("SELECT status FROM catalog_products"))
        return {
          rows: [{ status: "draft" }],
          rowCount: 1,
        };
      if (sql.includes("SELECT is_active FROM product_variants"))
        return {
          rows: [{ is_active: true }],
          rowCount: 1,
        };
      if (sql.includes("SELECT * FROM inventory_levels"))
        return {
          rows: [
            {
              on_hand_quantity: 2_147_483_647,
              reserved_quantity: 0,
              available_quantity: 2_147_483_647,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes("UPDATE inventory_levels")) updated = true;
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };

  await assert.rejects(
    createInventoryService({
      pool: { connect: async () => client },
      realtimePublisher: {
        publishAdmin: (...args) => events.push(args),
        publishPublic: (...args) => events.push(args),
      },
    }).adjustInventory(
      IDS.variant,
      {
        requestId: IDS.request,
        quantityChange: 1,
        reason: "new_stock_received",
      },
      IDS.actor
    ),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "INVENTORY_QUANTITY_LIMIT");
      return true;
    }
  );
  assert.equal(updated, false);
  assert.deepEqual(events, []);
});

function thresholdClient({
  storedThreshold = null,
  productVersion = 8,
  variantVersion = 3,
  available = 4,
  failCommit = false,
} = {}) {
  const statements = [];
  const client = {
    query: async (sql, values) => {
      statements.push({ sql, values });
      if (sql === "COMMIT" && failCommit) throw new Error("commit failed");
      if (sql.includes("SELECT product_id FROM product_variants"))
        return { rows: [{ product_id: IDS.product }], rowCount: 1 };
      if (sql.includes("SELECT id,status,version FROM catalog_products"))
        return {
          rows: [{ id: IDS.product, status: "draft", version: productVersion }],
          rowCount: 1,
        };
      if (sql.includes("SELECT id,product_id,is_active"))
        return {
          rows: [
            {
              id: IDS.variant,
              product_id: IDS.product,
              is_active: true,
              low_stock_threshold: storedThreshold,
              version: variantVersion,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes("SELECT * FROM inventory_levels"))
        return {
          rows: [
            {
              on_hand_quantity: 5,
              reserved_quantity: 1,
              available_quantity: available,
              version: 9,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes("UPDATE product_variants"))
        return {
          rows: [
            {
              id: IDS.variant,
              product_id: IDS.product,
              low_stock_threshold: values[2],
              version: variantVersion + 1,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes("UPDATE catalog_products"))
        return { rows: [{ version: productVersion + 1 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  return { client, statements };
}

test("threshold update locks in order and changes only threshold/product attribution", async () => {
  const { client, statements } = thresholdClient();
  const events = [];
  const result = await createInventoryService({
    pool: { connect: async () => client },
    realtimePublisher: {
      publishAdmin: (type, data) =>
        events.push({ type, data, afterCommit: statements.at(-1).sql }),
      publishPublic: (...args) => events.push(args),
    },
  }).updateLowStockThreshold(
    IDS.variant,
    { lowStockThreshold: 5, version: 3, productVersion: 8 },
    IDS.actor
  );
  assert.deepEqual(result, {
    variantId: IDS.variant,
    productId: IDS.product,
    lowStockThreshold: 5,
    effectiveLowStockThreshold: 5,
    changed: true,
    version: 4,
    productVersion: 9,
    onHandQuantity: 5,
    reservedQuantity: 1,
    availableQuantity: 4,
    stockState: "low_stock",
    isLowStock: true,
  });
  const productLock = statements.findIndex(({ sql }) =>
      sql.includes("FROM catalog_products WHERE id=$1 FOR UPDATE")
    ),
    variantLock = statements.findIndex(
      ({ sql }) =>
        sql.includes("FROM product_variants") && sql.includes("FOR UPDATE")
    ),
    levelLock = statements.findIndex(
      ({ sql }) =>
        sql.includes("FROM inventory_levels") && sql.includes("FOR UPDATE")
    );
  assert.ok(productLock < variantLock && variantLock < levelLock);
  const variantUpdate = statements.find(({ sql }) =>
    sql.includes("UPDATE product_variants")
  ).sql;
  assert.match(variantUpdate, /SET low_stock_threshold=\$3,version=version\+1/);
  assert.doesNotMatch(variantUpdate, /sku|price|image|is_active/);
  assert.equal(
    statements.filter(({ sql }) => sql.includes("INSERT INTO audit_events"))
      .length,
    1
  );
  assert.equal(
    statements.some(({ sql }) => sql.includes("INSERT INTO inventory_history")),
    false
  );
  assert.equal(
    statements.some(({ sql }) => sql.includes("UPDATE inventory_levels")),
    false
  );
  assert.deepEqual(events, [
    {
      type: "inventory.updated",
      data: { entityId: IDS.variant },
      afterCommit: "COMMIT",
    },
    {
      type: "product.updated",
      data: { entityId: IDS.product, version: 9 },
      afterCommit: "COMMIT",
    },
  ]);
});

test("same threshold is a no-op and stale versions are controlled conflicts", async () => {
  const same = thresholdClient({ storedThreshold: null });
  const events = [];
  const result = await createInventoryService({
    pool: { connect: async () => same.client },
    realtimePublisher: {
      publishAdmin: (...args) => events.push(args),
      publishPublic: (...args) => events.push(args),
    },
  }).updateLowStockThreshold(
    IDS.variant,
    { lowStockThreshold: null, version: 3, productVersion: 8 },
    IDS.actor
  );
  assert.equal(result.changed, false);
  assert.equal(result.lowStockThreshold, null);
  assert.equal(result.effectiveLowStockThreshold, null);
  assert.equal(
    same.statements.some(({ sql }) => sql.startsWith("UPDATE")),
    false
  );
  assert.deepEqual(events, []);

  const soldOut = thresholdClient({ storedThreshold: 0, available: 0 });
  const soldOutResult = await createInventoryService({
    pool: { connect: async () => soldOut.client },
  }).updateLowStockThreshold(
    IDS.variant,
    { lowStockThreshold: 0, version: 3, productVersion: 8 },
    IDS.actor
  );
  assert.equal(soldOutResult.stockState, "sold_out");
  assert.equal(soldOutResult.isLowStock, false);

  for (const mismatch of [
    { productVersion: 7, version: 3, code: "PRODUCT_VERSION_CONFLICT" },
    { productVersion: 8, version: 2, code: "VARIANT_VERSION_CONFLICT" },
  ]) {
    const current = thresholdClient();
    await assert.rejects(
      createInventoryService({
        pool: { connect: async () => current.client },
      }).updateLowStockThreshold(
        IDS.variant,
        {
          lowStockThreshold: 5,
          productVersion: mismatch.productVersion,
          version: mismatch.version,
        },
        IDS.actor
      ),
      (error) => error.code === mismatch.code
    );
  }
});

test("a failed inventory commit publishes no realtime invalidation", async () => {
  const { client, statements } = thresholdClient({ failCommit: true });
  const events = [];
  await assert.rejects(
    createInventoryService({
      pool: { connect: async () => client },
      realtimePublisher: {
        publishAdmin: (...args) => events.push(args),
        publishPublic: (...args) => events.push(args),
      },
    }).updateLowStockThreshold(
      IDS.variant,
      { lowStockThreshold: 5, version: 3, productVersion: 8 },
      IDS.actor
    ),
    /commit failed/
  );
  assert.equal(statements.at(-1).sql, "ROLLBACK");
  assert.deepEqual(events, []);
});

async function withInventoryServer(callback) {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/inventory",
    createInventoryRoutes({
      inventoryService: {
        updateLowStockThreshold: async (...args) => {
          calls.push(args);
          return { changed: true };
        },
      },
      authenticateAdmin(request, _response, next) {
        if (request.get("x-test-auth") !== "yes")
          return next(new AppError(401, "Unauthorized", "UNAUTHORIZED"));
        request.adminUser = {
          id: IDS.actor,
          role: request.get("x-test-role") || "staff",
        };
        return next();
      },
      requireTrustedOrigin(request, _response, next) {
        return request.get("origin") === CLIENT_URL
          ? next()
          : next(new AppError(403, "Forbidden", "UNTRUSTED_ORIGIN"));
      },
      csrfProtection(request, _response, next) {
        return request.get("x-csrf-token") === "valid"
          ? next()
          : next(new AppError(403, "Forbidden", "INVALID_CSRF_TOKEN"));
      },
    })
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await callback(`http://127.0.0.1:${server.address().port}`, calls);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
}

test("threshold route admits Admin/Staff only after origin, CSRF, and JSON checks", async () => {
  await withInventoryServer(async (baseUrl, calls) => {
    const body = JSON.stringify({
      lowStockThreshold: 5,
      version: 3,
      productVersion: 8,
    });
    const validHeaders = {
      "content-type": "application/json",
      origin: CLIENT_URL,
      "x-test-auth": "yes",
      "x-csrf-token": "valid",
    };
    for (const role of ["admin", "staff"]) {
      const response = await fetch(
        `${baseUrl}/api/admin/inventory/${IDS.variant}/low-stock-threshold`,
        {
          method: "PUT",
          headers: { ...validHeaders, "x-test-role": role },
          body,
        }
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    for (const headers of [
      { ...validHeaders, "x-test-auth": "no" },
      { ...validHeaders, "x-test-role": "customer" },
      { ...validHeaders, origin: "https://foreign.example" },
      { ...validHeaders, "x-csrf-token": "invalid" },
    ]) {
      const response = await fetch(
        `${baseUrl}/api/admin/inventory/${IDS.variant}/low-stock-threshold`,
        { method: "PUT", headers, body }
      );
      assert.ok([401, 403].includes(response.status));
    }
    const nonJson = await fetch(
      `${baseUrl}/api/admin/inventory/${IDS.variant}/low-stock-threshold`,
      {
        method: "PUT",
        headers: { ...validHeaders, "content-type": "text/plain" },
        body,
      }
    );
    assert.equal(nonJson.status, 415);
    assert.equal(calls.length, 2);
  });
});
