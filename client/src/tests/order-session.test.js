import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPlacement,
  loadConfirmation,
  orderSessionKeys,
  resolvePlacement,
  saveConfirmation,
} from "../utils/orderSession.js";

const intent = {
  items: [
    {
      slug: "moon-serum",
      quantity: 2,
      selections: [
        {
          optionTypeId: "22222222-2222-4222-8222-222222222222",
          optionValueId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        },
        {
          optionTypeId: "11111111-1111-4111-8111-111111111111",
          optionValueId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      ],
    },
  ],
  customer: {
    fullName: "Luna Moon",
    phone: "70123456",
    email: "luna@example.test",
    address: "Main Street 10",
    area: "Beirut",
    notes: "",
  },
  deliveryArea: "beirut",
  paymentMethod: "cash_on_delivery",
};

describe("Order session state", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("canonicalizes the submitted intent, reuses its UUID, and rotates after change", async () => {
    const first = await resolvePlacement(intent);
    const reordered = await resolvePlacement({
      ...intent,
      items: [
        {
          ...intent.items[0],
          selections: [...intent.items[0].selections].reverse(),
        },
      ],
    });
    expect(reordered.idempotencyKey).toBe(first.idempotencyKey);
    expect(first.intent.items[0].selections[0].optionTypeId).toMatch(/^1111/);
    const changed = await resolvePlacement({
      ...intent,
      items: [{ ...intent.items[0], quantity: 3 }],
    });
    expect(changed.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(
      JSON.parse(sessionStorage.getItem(orderSessionKeys.placement))
    ).toEqual({
      intentDigest: changed.intentDigest,
      idempotencyKey: changed.idempotencyKey,
    });
    clearPlacement();
    expect(sessionStorage.getItem(orderSessionKeys.placement)).toBeNull();
  });

  it("persists only the sanitized public confirmation projection", () => {
    saveConfirmation({
      trackingId: "CB-0123456789ABCDEFGHJK",
      status: "placed",
      paymentMethod: "cash_on_delivery",
      paymentStatus: "pending",
      placedAt: "2026-08-31T12:00:00.000Z",
      deliveryArea: "beirut",
      deliveryFeeCents: 500,
      subtotalCents: 2500,
      totalCents: 3000,
      internalId: "never-store",
      items: [
        {
          name: "Moon Serum",
          sku: "PRIVATE-SKU",
          selections: [],
          unitPriceCents: 2500,
          regularPriceCents: 3000,
          salePriceCents: 2500,
          quantity: 1,
          lineTotalCents: 2500,
        },
      ],
    });
    const stored = sessionStorage.getItem(orderSessionKeys.confirmation);
    expect(stored).not.toContain("never-store");
    expect(stored).not.toContain("PRIVATE-SKU");
    expect(loadConfirmation().trackingId).toBe("CB-0123456789ABCDEFGHJK");
  });

  it("excludes retired consent fields from the payload and idempotency digest", async () => {
    const first = await resolvePlacement(intent);
    const legacy = await resolvePlacement({
      ...intent,
      acceptedPolicies: true,
      acceptedPolicyVersions: { terms: 2 },
    });
    expect(legacy.intent).not.toHaveProperty("acceptedPolicies");
    expect(legacy.intent).not.toHaveProperty("acceptedPolicyVersions");
    expect(legacy.idempotencyKey).toBe(first.idempotencyKey);
    expect(legacy.intentDigest).toBe(first.intentDigest);
  });
});
