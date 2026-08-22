import { describe, expect, it } from "vitest";
import { centsToDollars, dollarsToCents } from "../utils/money.js";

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
