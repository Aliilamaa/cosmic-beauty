import test from "node:test";
import assert from "node:assert/strict";
import { parseCheckout } from "../services/storefrontCartService.js";

const customer = {
  fullName: "A",
  phone: "1234567",
  email: "a@example.test",
  address: "Street",
  area: "Beirut",
  notes: "",
};
const groupA = "11111111-1111-4111-8111-111111111111";
const groupB = "22222222-2222-4222-8222-222222222222";

function checkout(componentSelections) {
  return {
    items: [{ slug: "build-a-set", quantity: 2, componentSelections }],
    customer,
    deliveryArea: "beirut",
    paymentMethod: "cash_on_delivery",
  };
}

test("Custom Set component selections canonicalize group identity and SKU", () => {
  const parsed = parseCheckout(
    checkout([
      { groupId: groupB.toUpperCase(), sku: " item-b " },
      { groupId: groupA, sku: "item-a" },
    ])
  );
  assert.deepEqual(parsed.items[0].componentSelections, [
    { groupId: groupA, sku: "ITEM-A" },
    { groupId: groupB, sku: "ITEM-B" },
  ]);
});

test("Custom Set component selections reject duplicate and malformed groups", () => {
  assert.throws(
    () =>
      parseCheckout(
        checkout([
          { groupId: groupA, sku: "A-1" },
          { groupId: groupA, sku: "A-2" },
        ])
      ),
    /duplicate/i
  );
  assert.throws(() =>
    parseCheckout(checkout([{ groupId: "not-a-uuid", sku: "A-1" }]))
  );
});
