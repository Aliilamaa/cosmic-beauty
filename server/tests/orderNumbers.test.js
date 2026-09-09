import assert from "node:assert/strict";
import test from "node:test";

import { displayOrderNumber } from "../utils/orderNumbers.js";

test("display Order numbers have a three-character floor and never truncate", () => {
  assert.equal(displayOrderNumber(1), "001");
  assert.equal(displayOrderNumber("12"), "012");
  assert.equal(displayOrderNumber(999), "999");
  assert.equal(displayOrderNumber("1000"), "1000");
  assert.equal(
    displayOrderNumber("9007199254740991000"),
    "9007199254740991000"
  );
  assert.throws(() => displayOrderNumber(0), /invalid/);
});
