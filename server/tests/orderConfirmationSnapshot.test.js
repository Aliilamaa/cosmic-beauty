import assert from "node:assert/strict";
import test from "node:test";
import { orderConfirmationSnapshot } from "../utils/orderConfirmationSnapshot.js";
import { renderEmailTemplate } from "../utils/emailTemplates.js";
import { createOrderService } from "../services/orderService.js";
import { createStorefrontController } from "../controllers/storefrontController.js";
import { placementPool } from "./fixtures/placementPool.js";

const imageId = "30000000-0000-4000-8000-000000000001";
const customer = {
  fullName: "Guest Customer",
  phone: "70123456",
  email: "guest@example.test",
  address: "Main Street 10",
  area: "Beirut",
  notes: "PRIVATE",
};
const input = () => ({
  customer,
  createdOrder: {
    trackingId: "CB-0123456789ABCDEFGHJKM",
    orderNumber: "12",
    placedAt: new Date("2026-09-09T12:00:00Z"),
    id: "PRIVATE",
  },
  publicApiUrl: "https://api.example.test",
  clientUrl: "https://shop.example.test",
  deliveryArea: "beirut",
  subtotalCents: 4000,
  deliveryFeeCents: 0,
  totalCents: 4000,
  lines: [
    {
      product: { name: "Lip set", id: "PRIVATE", inventory_status: "PRIVATE" },
      item: { quantity: 2, sku: "PRIVATE" },
      cart: {
        selections: [
          {
            optionName: "Shade",
            value: "Rose <pink>",
            optionValueId: "PRIVATE",
          },
        ],
        unitPriceCents: 2000,
        lineTotalCents: 4000,
        product: {
          primaryImage: {
            id: imageId,
            version: 3,
            thumbnail_storage_key: "PRIVATE",
            url: "https://private.r2.test",
          },
        },
      },
      components: [
        {
          product_name: "Lip tint",
          selections: [{ optionName: "Shade", value: "Rose", id: "PRIVATE" }],
          required_quantity: 1,
          totalQuantity: 2,
          group_name: "Choose a tint",
          component_sku: "PRIVATE",
        },
      ],
    },
  ],
});

test("confirmation projects only customer display snapshots, including options and set contents", () => {
  const snapshot = orderConfirmationSnapshot(input());
  assert.deepEqual(snapshot, {
    recipientName: customer.fullName,
    orderReference: "CB-0123456789ABCDEFGHJKM",
    trackingUrl: "https://shop.example.test/track-order",
    placedAt: "2026-09-09T12:00:00.000Z",
    displayOrderNumber: "012",
    statusLabel: "Placed",
    paymentMethodLabel: "Cash on Delivery",
    currency: "USD",
    summary: "Total: USD 40.00. Payment: Cash on Delivery.",
    items: [
      {
        name: "Lip set",
        selections: [{ optionName: "Shade", value: "Rose <pink>" }],
        quantity: 2,
        unitPriceCents: 2000,
        lineTotalCents: 4000,
        thumbnailUrl: `https://api.example.test/api/storefront/images/${imageId}/thumbnail?v=3`,
        components: [
          {
            name: "Lip tint",
            selections: [{ optionName: "Shade", value: "Rose" }],
            quantityPerSet: 1,
            quantity: 2,
            groupName: "Choose a tint",
          },
        ],
      },
    ],
    subtotalCents: 4000,
    deliveryFeeCents: 0,
    totalCents: 4000,
    delivery: {
      recipientName: customer.fullName,
      address: customer.address,
      area: customer.area,
      phone: customer.phone,
      areaLabel: "Inside Beirut",
    },
  });
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /PRIVATE|private\.r2|guest@example/
  );
  // Explicit v2 rendering must remain unchanged for queued legacy messages.
  assert.deepEqual(
    renderEmailTemplate(
      "order_confirmation",
      snapshot,
      "order-confirmation-v2"
    ),
    renderEmailTemplate(
      "order_confirmation",
      {
        recipientName: snapshot.recipientName,
        orderReference: snapshot.orderReference,
        summary: snapshot.summary,
      },
      "order-confirmation-v2"
    )
  );
});

test("simple lines, missing images and invalid image handles stay text-only without changing totals", () => {
  for (const image of [null, { id: "../../private", version: 1 }]) {
    const values = input();
    values.lines[0].cart.product.primaryImage = image;
    values.lines[0].cart.selections = [];
    values.lines[0].components = [];
    values.deliveryArea = "outside_beirut";
    const snapshot = orderConfirmationSnapshot(values);
    assert.equal(snapshot.items[0].thumbnailUrl, null);
    assert.deepEqual(snapshot.items[0].selections, []);
    assert.deepEqual(snapshot.items[0].components, []);
    assert.equal(snapshot.delivery.areaLabel, "Outside Beirut");
    assert.equal(snapshot.totalCents, values.totalCents);
  }
});

test("placement queues the snapshot in its existing transaction and replay queues nothing", async () => {
  const pool = placementPool();
  const connect = pool.connect;
  pool.connect = async () => {
    const client = await connect();
    const query = client.query;
    client.query = async (sql, values) => {
      const result = await query(sql, values);
      if (sql.includes("SELECT product.id,product.slug")) {
        result.rows[0].primary_image_id = imageId;
        result.rows[0].primary_image_version = 3;
      }
      return result;
    };
    return client;
  };
  const queued = [];
  const service = createOrderService({
    pool,
    publicApiUrl: "https://api.example.test",
    clientUrl: "https://shop.example.test",
    emailDeliveryService: {
      enqueue: async (client, message) => {
        renderEmailTemplate(message.messageType, message.templateData);
        assert.notEqual(client, pool);
        assert.notEqual(pool.statements.at(-1).sql, "COMMIT");
        queued.push(message);
      },
    },
    orderRateLimitService: {
      assertAllowed: async () => {},
      recordAttempt: async () => {},
    },
  });
  const checkout = {
    items: [{ slug: "example", quantity: 1, selections: [] }],
    customer: {
      fullName: customer.fullName,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      area: customer.area,
    },
    deliveryArea: "beirut",
    paymentMethod: "cash_on_delivery",
  };
  const key = "11111111-1111-4111-8111-111111111111";
  const placed = await service.placeOrder(checkout, key, "127.0.0.1");
  const email = queued.find(
    ({ messageType }) => messageType === "order_confirmation"
  );
  assert.equal(email.templateData.orderReference, placed.order.trackingId);
  assert.equal(email.templateData.items[0].name, "Example Product");
  assert.equal(
    email.templateData.items[0].thumbnailUrl,
    `https://api.example.test/api/storefront/images/${imageId}/thumbnail?v=3`
  );
  assert.equal(email.templateData.subtotalCents, placed.order.subtotalCents);
  assert.equal(email.templateData.deliveryFeeCents, 500);
  assert.equal(email.templateData.totalCents, placed.order.totalCents);
  assert.equal(
    email.deduplicationKey,
    `order-confirmation/${pool.createdOrderId}`
  );
  assert.equal(
    (await service.placeOrder(checkout, key, "127.0.0.1")).replayed,
    true
  );
  assert.equal(queued.length, 2); // One customer and one private business notification.
});

test("only successful public product thumbnails allow cross-origin embedding", async () => {
  for (const [rendition, shouldFail] of [
    ["thumbnail", false],
    ["main", false],
    ["original", true],
    ["thumbnail", true],
  ]) {
    const headers = {};
    const missing = new Error("missing");
    let failure;
    let sent;
    const controller = createStorefrontController({
      imageService: {
        readPublicImage: async () => {
          if (shouldFail) throw missing;
          return Buffer.from("image");
        },
      },
    });
    const response = {
      type() {
        return this;
      },
      set(name, value) {
        headers[name] = value;
        return this;
      },
      send(body) {
        sent = body;
      },
    };
    await controller.image(
      { params: { imageId, rendition } },
      response,
      (error) => {
        failure = error;
      }
    );
    assert.equal(
      headers["Cross-Origin-Resource-Policy"],
      shouldFail
        ? undefined
        : rendition === "thumbnail"
          ? "cross-origin"
          : "same-site"
    );
    if (shouldFail) {
      assert.equal(failure, missing);
      assert.equal(sent, undefined);
    } else {
      assert.equal(failure, undefined);
      assert.deepEqual(sent, Buffer.from("image"));
      assert.equal(headers["Cache-Control"], "public, max-age=300");
    }
  }
});
