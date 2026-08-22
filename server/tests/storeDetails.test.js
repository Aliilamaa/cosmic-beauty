import assert from "node:assert/strict";
import test from "node:test";
import { validateStoreDetails } from "../utils/validation.js";

const valid = {
  supportEmail: "support@example.com",
  businessPhone: "+96112345678",
  instagramUrl: "https://www.instagram.com/cosmicbeauty",
  orderNotificationEmail: "orders@example.com",
  beirutDeliveryFeeCents: 300,
  outsideBeirutDeliveryFeeCents: 500,
};

test("Store Details validates integer cents and approved contact formats", () => {
  assert.deepEqual(validateStoreDetails(valid), valid);
  assert.throws(
    () => validateStoreDetails({ ...valid, beirutDeliveryFeeCents: 3.5 }),
    /integer cents/
  );
  assert.throws(
    () =>
      validateStoreDetails({ ...valid, instagramUrl: "https://example.com" }),
    /instagram.com/
  );
});
