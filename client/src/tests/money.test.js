import { describe, expect, it } from "vitest";
import {
  centsStringToDollars,
  centsToDollars,
  dollarsToCents,
} from "../utils/money.js";

describe("USD cent conversion", () => {
  it.each([
    ["0", 0],
    ["0.01", 1],
    ["5", 500],
    ["5.25", 525],
  ])("converts %s without floating point rounding", (input, cents) =>
    expect(dollarsToCents(input)).toBe(cents)
  );
  it("formats cents with two decimal places", () => {
    expect(centsToDollars(525)).toBe("5.25");
  });
  it("rejects more than two decimals", () => {
    expect(() => dollarsToCents("1.001")).toThrow();
  });
});

describe("exact decimal-string cents", () => {
  it.each([
    ["0", "0.00"],
    ["5", "0.05"],
    ["50", "0.50"],
    ["500", "5.00"],
    ["5500", "55.00"],
    ["6000", "60.00"],
    ["2147483648", "21474836.48"],
  ])("formats %s exactly", (input, expected) =>
    expect(centsStringToDollars(input)).toBe(expected)
  );

  it("stays exact above Number.MAX_SAFE_INTEGER", () => {
    const beyond = "9007199254740993"; // 2^53 + 1
    expect(centsStringToDollars(beyond)).toBe("90071992547409.93");
    // The number-based path would have corrupted this value outright.
    expect(String(Number(beyond))).not.toBe(beyond);
    expect(centsToDollars(Number(beyond))).toBe("");
  });

  it("preserves every digit of an arbitrarily large value", () => {
    const huge = "123456789012345678901234567890";
    expect(centsStringToDollars(huge)).toBe("1234567890123456789012345678.90");
    expect(centsStringToDollars(huge).replace(/\D/g, "")).toBe(huge);
  });

  it("accepts a leading minus for future reversal-aware totals", () => {
    expect(centsStringToDollars("-5500")).toBe("-55.00");
    expect(centsStringToDollars("-5")).toBe("-0.05");
  });

  it("accepts numbers and bigints without losing precision", () => {
    expect(centsStringToDollars(5500)).toBe("55.00");
    expect(centsStringToDollars(9007199254740993n)).toBe("90071992547409.93");
  });

  it("fails safely on malformed values", () => {
    for (const bad of [
      "",
      "  ",
      "abc",
      "55.00",
      "1e3",
      "5,500",
      null,
      undefined,
      {},
    ])
      expect(centsStringToDollars(bad)).toBe("");
  });

  it("leaves the existing number-based helper untouched", () => {
    expect(centsToDollars(525)).toBe("5.25");
    expect(centsToDollars(-1)).toBe("");
    expect(centsToDollars(1.5)).toBe("");
  });
});
