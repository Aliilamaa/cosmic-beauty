import assert from "node:assert/strict";
import test from "node:test";
import {
  getPasswordMetrics,
  normalizeEmail,
  validatePassword,
} from "../utils/validation.js";

test("password validation accepts 72 ASCII bytes and rejects 73", () => {
  assert.equal(validatePassword("a".repeat(72)), "a".repeat(72));
  assert.throws(() => validatePassword("a".repeat(73)), /72 UTF-8 bytes/);
});

test("password validation measures Unicode graphemes and exact UTF-8 bytes", () => {
  const password = "é".repeat(12);
  assert.deepEqual(getPasswordMetrics(password), {
    graphemeCount: 12,
    byteLength: 24,
  });
  assert.equal(validatePassword(password), password);
  assert.throws(() => validatePassword("😀".repeat(19)), /72 UTF-8 bytes/);
});

test("password validation does not trim or normalize", () => {
  const combining = "e\u0301".repeat(12);
  assert.equal(getPasswordMetrics(combining).graphemeCount, 12);
  assert.equal(validatePassword(combining), combining);
  assert.notEqual(combining, combining.normalize("NFC"));
});

test("email normalization trims and lowercases only email identifiers", () => {
  assert.equal(normalizeEmail("  ADMIN@Example.COM "), "admin@example.com");
});
