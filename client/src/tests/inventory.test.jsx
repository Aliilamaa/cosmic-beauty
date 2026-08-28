import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InventoryAdjustmentDialog from "../components/InventoryAdjustmentDialog.jsx";
import AdminInventoryPage from "../pages/AdminInventoryPage.jsx";
import {
  adjustInventory,
  getInventoryHistory,
  listInventory,
  updateLowStockThreshold,
} from "../services/inventoryApi.js";

vi.mock("../services/inventoryApi.js", () => ({
  listInventory: vi.fn(),
  getInventoryHistory: vi.fn(),
  adjustInventory: vi.fn(),
  updateLowStockThreshold: vi.fn(),
}));

const item = (overrides = {}) => ({
  variantId: "11111111-1111-4111-8111-111111111111",
  productId: "22222222-2222-4222-8222-222222222222",
  productName: "Synthetic Serum",
  variantDescription: "Rose / 30 ml",
  sku: "SYN-SERUM-01",
  onHandQuantity: 8,
  reservedQuantity: 2,
  availableQuantity: 6,
  lowStockThreshold: null,
  effectiveLowStockThreshold: 5,
  stockState: "in_stock",
  isLowStock: false,
  inventoryVersion: 7,
  variantVersion: 11,
  productVersion: 13,
  ...overrides,
});

const pageResponse = (inventory = [], overrides = {}) => ({
  inventory,
  pagination: {
    page: 1,
    pageSize: 25,
    total: inventory.length,
    totalPages: inventory.length ? 1 : 0,
    ...overrides,
  },
});

const syntheticLabel = "Synthetic Serum, Rose / 30 ml, SKU SYN-SERUM-01";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function renderLoadedInventory(inventory = [item()]) {
  listInventory.mockResolvedValueOnce(pageResponse(inventory));
  render(<AdminInventoryPage />);
  if (inventory.length) {
    await screen.findByText(`SKU: ${inventory[0].sku}`);
  } else {
    await screen.findByText("No inventory is available.");
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  listInventory.mockResolvedValue(pageResponse([]));
  getInventoryHistory.mockResolvedValue({ history: [], nextCursor: null });
  adjustInventory.mockResolvedValue({
    replayed: false,
    quantityAfter: 10,
    availableQuantity: 8,
  });
  updateLowStockThreshold.mockResolvedValue({
    changed: true,
    lowStockThreshold: 5,
    effectiveLowStockThreshold: 5,
    stockState: "in_stock",
    isLowStock: false,
    version: 12,
    productVersion: 14,
  });
});

describe("Inventory list", () => {
  it("shows initial loading without an empty-state flash, then the unfiltered empty state", async () => {
    const request = deferred();
    listInventory.mockReset().mockReturnValueOnce(request.promise);
    render(<AdminInventoryPage />);

    expect(screen.getByText("Loading inventory…")).toBeInTheDocument();
    expect(
      screen.queryByText("No inventory is available.")
    ).not.toBeInTheDocument();

    await waitFor(() => expect(listInventory).toHaveBeenCalledOnce());
    await act(async () => request.resolve(pageResponse([])));
    expect(
      await screen.findByText("No inventory is available.")
    ).toBeInTheDocument();
  });

  it("uses a distinct filtered no-results state and no UUID search wording", async () => {
    const user = userEvent.setup();
    await renderLoadedInventory([]);
    expect(screen.getByLabelText("Search")).toHaveAttribute(
      "placeholder",
      "Product name, SKU, or variation description"
    );

    await user.type(screen.getByLabelText("Search"), "missing");
    expect(
      await screen.findByText("No inventory matches your search or filters.")
    ).toBeInTheDocument();
  });

  it("shows a controlled initial error and retries the same list", async () => {
    const user = userEvent.setup();
    listInventory
      .mockReset()
      .mockRejectedValueOnce(new Error("Inventory unavailable"))
      .mockResolvedValueOnce(pageResponse([item()]));
    render(<AdminInventoryPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Inventory unavailable"
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Synthetic Serum")).toBeInTheDocument();
  });

  it("discards an older list response after a newer filtered response", async () => {
    const user = userEvent.setup(),
      first = deferred(),
      second = deferred();
    listInventory
      .mockReset()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<AdminInventoryPage />);
    await waitFor(() => expect(listInventory).toHaveBeenCalledTimes(1));
    await user.type(screen.getByLabelText("Search"), "new");
    await waitFor(() => expect(listInventory).toHaveBeenCalledTimes(2));

    await act(async () =>
      second.resolve(pageResponse([item({ productName: "New result" })]))
    );
    expect(await screen.findByText("New result")).toBeInTheDocument();
    await act(async () =>
      first.resolve(pageResponse([item({ productName: "Stale result" })]))
    );
    expect(screen.queryByText("Stale result")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Search")).toHaveFocus();
  });

  it("keeps existing rows when a later filtered refresh fails", async () => {
    const user = userEvent.setup();
    listInventory
      .mockReset()
      .mockResolvedValueOnce(pageResponse([item()]))
      .mockRejectedValueOnce(new Error("Refresh unavailable"));
    render(<AdminInventoryPage />);
    expect(await screen.findByText("Synthetic Serum")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Stock"), "low_stock");

    expect(
      await screen.findByText(/latest inventory could not be refreshed/i)
    ).toHaveTextContent("Refresh unavailable");
    expect(screen.getByText("Synthetic Serum")).toBeInTheDocument();
  });

  it("uses bounded page navigation", async () => {
    const user = userEvent.setup();
    listInventory
      .mockReset()
      .mockResolvedValueOnce(pageResponse([item()], { totalPages: 2 }))
      .mockResolvedValueOnce(
        pageResponse([item({ sku: "SYN-PAGE-2" })], {
          page: 2,
          totalPages: 2,
        })
      );
    render(<AdminInventoryPage />);
    expect(await screen.findByText("Page 1 of 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(listInventory).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, pageSize: 25 })
      )
    );
    expect(await screen.findByText("SKU: SYN-PAGE-2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("shows inventory identity and stock values without technical UUIDs", async () => {
    const inventoryItem = item({
      availableQuantity: 0,
      stockState: "sold_out",
    });
    await renderLoadedInventory([inventoryItem]);
    expect(screen.getByText("Rose / 30 ml")).toBeInTheDocument();
    expect(screen.getByText("SKU: SYN-SERUM-01")).toBeInTheDocument();
    expect(screen.getByText("Sold Out")).toBeInTheDocument();
    expect(screen.queryByText(inventoryItem.variantId)).not.toBeInTheDocument();
    expect(screen.queryByText(inventoryItem.productId)).not.toBeInTheDocument();
  });
});

describe("Low-stock threshold editing", () => {
  it("keeps stored null Default (5) distinct from stored Custom (5)", async () => {
    await renderLoadedInventory([
      item(),
      item({
        variantId: "33333333-3333-4333-8333-333333333333",
        sku: "SYN-CUSTOM-5",
        lowStockThreshold: 5,
      }),
    ]);
    expect(screen.getByText("Default (5)")).toBeInTheDocument();
    expect(screen.getByText("Custom (5)")).toBeInTheDocument();
    expect(screen.getAllByText("Effective: 5")).toHaveLength(2);
  });

  it("submits variant and product versions and reconciles the threshold locally", async () => {
    const user = userEvent.setup();
    listInventory
      .mockReset()
      .mockResolvedValueOnce(pageResponse([item()]))
      .mockRejectedValueOnce(new Error("Refresh failed"));
    updateLowStockThreshold.mockResolvedValueOnce({
      changed: true,
      lowStockThreshold: 5,
      effectiveLowStockThreshold: 5,
      stockState: "in_stock",
      isLowStock: false,
      version: 12,
      productVersion: 14,
    });
    await renderLoadedInventory([item()]);

    await user.click(
      screen.getByRole("button", {
        name: `Edit low-stock threshold for ${syntheticLabel}`,
      })
    );
    await user.selectOptions(
      screen.getByLabelText("Threshold mode for SYN-SERUM-01"),
      "custom"
    );
    await user.type(
      screen.getByLabelText("Custom threshold for SYN-SERUM-01"),
      "5"
    );
    await user.click(
      screen.getByRole("button", {
        name: `Save low-stock threshold for ${syntheticLabel}`,
      })
    );

    expect(updateLowStockThreshold).toHaveBeenCalledWith(item().variantId, {
      lowStockThreshold: 5,
      version: 11,
      productVersion: 13,
    });
    expect(await screen.findByText("Custom (5)")).toBeInTheDocument();
    expect(
      screen.getByText("Low-stock threshold for SYN-SERUM-01 was updated.")
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/latest inventory could not be refreshed/i)
    ).toHaveTextContent("Refresh failed");
    expect(screen.getByText("8")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(getInventoryHistory).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: `Edit low-stock threshold for ${syntheticLabel}`,
        })
      ).toHaveFocus()
    );

    updateLowStockThreshold.mockRejectedValueOnce(
      Object.assign(new Error("Synthetic conflict"), { status: 409 })
    );
    await user.click(
      screen.getByRole("button", {
        name: `Edit low-stock threshold for ${syntheticLabel}`,
      })
    );
    await user.click(
      screen.getByRole("button", {
        name: `Save low-stock threshold for ${syntheticLabel}`,
      })
    );
    expect(updateLowStockThreshold.mock.calls[1][1]).toEqual({
      lowStockThreshold: 5,
      version: 12,
      productVersion: 14,
    });
  });

  it("submits Default as null and does not announce a no-op as an update", async () => {
    const user = userEvent.setup();
    updateLowStockThreshold.mockResolvedValueOnce({
      changed: false,
      lowStockThreshold: null,
      effectiveLowStockThreshold: 5,
      stockState: "in_stock",
      isLowStock: false,
      version: 11,
      productVersion: 13,
    });
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `Edit low-stock threshold for ${syntheticLabel}`,
      })
    );
    await user.click(
      screen.getByRole("button", {
        name: `Save low-stock threshold for ${syntheticLabel}`,
      })
    );

    expect(updateLowStockThreshold).toHaveBeenCalledWith(item().variantId, {
      lowStockThreshold: null,
      version: 11,
      productVersion: 13,
    });
    expect(
      screen.queryByText(/low-stock threshold .* was updated/i)
    ).not.toBeInTheDocument();
  });

  it("preserves custom input after validation and conflict failures", async () => {
    const user = userEvent.setup();
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `Edit low-stock threshold for ${syntheticLabel}`,
      })
    );
    await user.selectOptions(
      screen.getByLabelText("Threshold mode for SYN-SERUM-01"),
      "custom"
    );
    const input = screen.getByLabelText("Custom threshold for SYN-SERUM-01");
    await user.type(input, "-1");
    await user.click(
      screen.getByRole("button", {
        name: `Save low-stock threshold for ${syntheticLabel}`,
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Custom threshold must be a non-negative whole number."
    );
    expect(updateLowStockThreshold).not.toHaveBeenCalled();
    expect(input).toHaveValue(-1);

    await user.clear(input);
    await user.type(input, "4");
    updateLowStockThreshold.mockRejectedValueOnce(
      Object.assign(new Error("Variant changed"), { status: 409 })
    );
    await user.click(
      screen.getByRole("button", {
        name: `Save low-stock threshold for ${syntheticLabel}`,
      })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Variant changed"
    );
    expect(input).toHaveValue(4);
  });

  it("does not repeat an ambiguous threshold mutation and offers refresh-only recovery", async () => {
    const user = userEvent.setup();
    listInventory
      .mockReset()
      .mockResolvedValueOnce(pageResponse([item()]))
      .mockResolvedValueOnce(pageResponse([item()]));
    updateLowStockThreshold.mockRejectedValueOnce(
      new Error("Connection interrupted")
    );
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `Edit low-stock threshold for ${syntheticLabel}`,
      })
    );
    await user.click(
      screen.getByRole("button", {
        name: `Save low-stock threshold for ${syntheticLabel}`,
      })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection interrupted"
    );
    const recovery = screen.getByRole("button", {
      name: `Refresh inventory after an uncertain threshold update for ${syntheticLabel}`,
    });
    await waitFor(() => expect(recovery).toHaveFocus());
    expect(updateLowStockThreshold).toHaveBeenCalledTimes(1);
    await user.click(recovery);
    await waitFor(() => expect(listInventory).toHaveBeenCalledTimes(2));
    expect(updateLowStockThreshold).toHaveBeenCalledTimes(1);
    expect(
      screen.getByLabelText("Threshold mode for SYN-SERUM-01")
    ).toHaveValue("default");
    await waitFor(() =>
      expect(
        screen.getByLabelText("Threshold mode for SYN-SERUM-01")
      ).toHaveFocus()
    );
  });
});

describe("Inventory adjustments", () => {
  it.each([
    ["new_stock_received", "2", ""],
    ["damaged_item", "-2", ""],
    ["lost_item", "-1", ""],
    ["inventory_correction", "3", ""],
    ["inventory_correction", "-3", ""],
    ["other", "2", "Count verified"],
    ["other", "-2", "Count verified"],
  ])("accepts valid %s direction %s", async (reason, change, note) => {
    const user = userEvent.setup(),
      onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <InventoryAdjustmentDialog
        item={item()}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );
    await user.selectOptions(screen.getByLabelText("Reason"), reason);
    await user.type(screen.getByLabelText("Signed quantity change"), change);
    if (note) await user.type(screen.getByLabelText(/Note/), note);
    await user.click(screen.getByRole("button", { name: "Apply adjustment" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        quantityChange: Number(change),
        reason,
        note: note || null,
        version: 7,
      })
    );
  });

  it.each([
    ["new_stock_received", "-1", "New Stock Received requires a positive"],
    ["damaged_item", "1", "Damaged Item requires a negative"],
    ["lost_item", "1", "Lost Item requires a negative"],
    ["inventory_correction", "0", "non-zero integer"],
    ["other", "0", "non-zero integer"],
    ["other", "1", "note is required"],
  ])("rejects invalid %s direction %s", async (reason, change, message) => {
    const user = userEvent.setup(),
      onSubmit = vi.fn();
    render(
      <InventoryAdjustmentDialog
        item={item()}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );
    await user.selectOptions(screen.getByLabelText("Reason"), reason);
    await user.type(screen.getByLabelText("Signed quantity change"), change);
    await user.click(screen.getByRole("button", { name: "Apply adjustment" }));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Signed quantity change")).toHaveValue(
      Number(change)
    );
  });

  it("reuses one request UUID across retry and blocks duplicate pending submission", async () => {
    const user = userEvent.setup();
    let rejectFirstRequest;
    const onSubmit = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            void resolve;
            rejectFirstRequest = reject;
          })
      )
      .mockResolvedValueOnce(undefined);

    render(
      <InventoryAdjustmentDialog
        item={item()}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );
    await user.type(screen.getByLabelText("Signed quantity change"), "2");
    await user.click(screen.getByRole("button", { name: "Apply adjustment" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /applying/i }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await act(async () => rejectFirstRequest(new Error("Interrupted")));
    const firstRequestId = onSubmit.mock.calls[0][0].requestId;
    await user.click(screen.getByRole("button", { name: "Apply adjustment" }));
    expect(onSubmit.mock.calls[1][0].requestId).toBe(firstRequestId);
  });

  it("reconciles a successful adjustment before a failed refresh", async () => {
    const user = userEvent.setup();
    listInventory
      .mockReset()
      .mockResolvedValueOnce(pageResponse([item()]))
      .mockRejectedValueOnce(new Error("Refresh failed"));
    adjustInventory.mockResolvedValueOnce({
      replayed: false,
      quantityAfter: 10,
      availableQuantity: 8,
    });
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `Adjust inventory for ${syntheticLabel}`,
      })
    );
    await user.type(screen.getByLabelText("Signed quantity change"), "2");
    await user.click(screen.getByRole("button", { name: "Apply adjustment" }));

    expect(adjustInventory).toHaveBeenCalledWith(
      item().variantId,
      expect.objectContaining({ version: 7, quantityChange: 2 })
    );
    expect(
      await screen.findByText("Inventory for SYN-SERUM-01 was updated.")
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/latest inventory could not be refreshed/i)
    ).toHaveTextContent("Refresh failed");
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText("8")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: `Adjust inventory for ${syntheticLabel}`,
        })
      ).toHaveFocus()
    );

    await user.click(
      screen.getByRole("button", {
        name: `Adjust inventory for ${syntheticLabel}`,
      })
    );
    await user.type(screen.getByLabelText("Signed quantity change"), "1");
    await user.click(screen.getByRole("button", { name: "Apply adjustment" }));
    expect(adjustInventory.mock.calls[1][1]).toEqual(
      expect.objectContaining({ version: 8, quantityChange: 1 })
    );
  });

  it("retains an ambiguous adjustment UUID for its protected retry", async () => {
    const user = userEvent.setup();
    adjustInventory
      .mockRejectedValueOnce(new Error("Network ended"))
      .mockResolvedValueOnce({
        replayed: true,
        quantityAfter: 10,
        availableQuantity: 8,
      });
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `Adjust inventory for ${syntheticLabel}`,
      })
    );
    await user.type(screen.getByLabelText("Signed quantity change"), "2");
    await user.click(screen.getByRole("button", { name: "Apply adjustment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "same protected request"
    );
    const frozenRequest = adjustInventory.mock.calls[0][1];
    expect(screen.getByLabelText("Signed quantity change")).toBeDisabled();
    expect(screen.getByLabelText("Reason")).toBeDisabled();
    expect(screen.getByLabelText(/Note/)).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Retry adjustment" }));
    expect(adjustInventory.mock.calls[1][1]).toEqual(frozenRequest);
  });
});

describe("Inventory history", () => {
  const historyRow = (overrides = {}) => ({
    id: "44444444-4444-4444-8444-444444444444",
    requestId: "55555555-5555-4555-8555-555555555555",
    quantityBefore: 3,
    quantityChange: 2,
    quantityAfter: 5,
    availableBefore: 3,
    availableAfter: 5,
    reason: "new_stock_received",
    note: "Synthetic receipt",
    source: "manual_adjustment",
    actorName: "Synthetic Staff",
    occurredAt: "2026-08-25T09:00:00.000Z",
    ...overrides,
  });

  it("shows history loading and an honest empty state without UUIDs", async () => {
    const user = userEvent.setup(),
      request = deferred();
    getInventoryHistory.mockReset().mockReturnValueOnce(request.promise);
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `View inventory history for ${syntheticLabel}`,
      })
    );
    expect(screen.getByText(/Loading inventory history/)).toBeInTheDocument();
    expect(screen.queryByText(item().variantId)).not.toBeInTheDocument();
    await act(async () => request.resolve({ history: [], nextCursor: null }));
    expect(
      await screen.findByText("No inventory history is available.")
    ).toBeInTheDocument();
  });

  it("retries a controlled initial history failure", async () => {
    const user = userEvent.setup();
    getInventoryHistory
      .mockReset()
      .mockRejectedValueOnce(new Error("History unavailable"))
      .mockResolvedValueOnce({ history: [historyRow()], nextCursor: null });
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `View inventory history for ${syntheticLabel}`,
      })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "History unavailable"
    );
    const historyRetry = screen.getByRole("button", {
      name: `Retry inventory history for ${syntheticLabel}`,
    });
    await waitFor(() => expect(historyRetry).toHaveFocus());
    await user.click(historyRetry);
    expect(await screen.findByText("Synthetic receipt")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("heading", {
          name: `Inventory history: ${syntheticLabel}`,
        })
      ).toHaveFocus()
    );
    expect(screen.getByText("Synthetic Staff")).toBeInTheDocument();
    expect(screen.queryByText(historyRow().requestId)).not.toBeInTheDocument();
  });

  it("preserves loaded rows when a cursor page fails", async () => {
    const user = userEvent.setup();
    getInventoryHistory
      .mockReset()
      .mockResolvedValueOnce({ history: [historyRow()], nextCursor: "cursor" })
      .mockRejectedValueOnce(new Error("Older history unavailable"));
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `View inventory history for ${syntheticLabel}`,
      })
    );
    expect(await screen.findByText("Synthetic receipt")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: `Load older inventory history for ${syntheticLabel}`,
      })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Older history unavailable"
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: `Load older inventory history for ${syntheticLabel}`,
        })
      ).toHaveFocus()
    );
    expect(screen.getByText("Synthetic receipt")).toBeInTheDocument();
    expect(getInventoryHistory).toHaveBeenLastCalledWith(
      item().variantId,
      "cursor"
    );
  });
});

describe("Inventory experience and accessibility", () => {
  it("exposes one polite page status and a scoped semantic inventory table", async () => {
    const request = deferred();
    listInventory.mockReset().mockReturnValueOnce(request.promise);
    render(<AdminInventoryPage />);

    const status = screen.getByRole("status", { name: "Inventory updates" }),
      results = screen.getByRole("region", { name: "Inventory results" });
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("aria-atomic", "true");
    expect(status).toHaveTextContent("Loading inventory");
    expect(results).toHaveAttribute("aria-busy", "true");

    await waitFor(() => expect(listInventory).toHaveBeenCalledOnce());
    await act(async () => request.resolve(pageResponse([item()])));
    await waitFor(() =>
      expect(status).toHaveTextContent(
        "Inventory results loaded. 1 sellable item on page 1."
      )
    );
    expect(results).toHaveAttribute("aria-busy", "false");
    expect(
      screen.getByRole("table", {
        name: "Inventory quantities, thresholds, stock states, and actions",
      })
    ).toHaveClass("inventory-table");
    for (const heading of screen.getAllByRole("columnheader"))
      expect(heading).toHaveAttribute("scope", "col");
    expect(
      screen.getByRole("button", {
        name: `Adjust inventory for ${syntheticLabel}`,
      })
    ).toBeInTheDocument();
    expect(screen.getByText("In Stock")).toHaveClass("inventory-state");
  });

  it("restores threshold focus for edit, cancel, validation, and conflict", async () => {
    const user = userEvent.setup();
    await renderLoadedInventory([item()]);
    const editName = `Edit low-stock threshold for ${syntheticLabel}`;
    let editButton = screen.getByRole("button", { name: editName });

    await user.click(editButton);
    const mode = screen.getByLabelText("Threshold mode for SYN-SERUM-01");
    await waitFor(() => expect(mode).toHaveFocus());
    await user.click(
      screen.getByRole("button", {
        name: `Cancel low-stock threshold editing for ${syntheticLabel}`,
      })
    );
    editButton = screen.getByRole("button", { name: editName });
    await waitFor(() => expect(editButton).toHaveFocus());

    await user.click(editButton);
    await user.selectOptions(
      screen.getByLabelText("Threshold mode for SYN-SERUM-01"),
      "custom"
    );
    const custom = screen.getByLabelText("Custom threshold for SYN-SERUM-01");
    await user.type(custom, "-1");
    await user.click(
      screen.getByRole("button", {
        name: `Save low-stock threshold for ${syntheticLabel}`,
      })
    );
    await waitFor(() => expect(custom).toHaveFocus());
    expect(custom).toHaveAttribute("aria-invalid", "true");
    expect(custom).toHaveAccessibleDescription(
      /Custom must be a non-negative whole number.*Custom threshold must be a non-negative whole number/s
    );

    await user.clear(custom);
    await user.type(custom, "4");
    updateLowStockThreshold.mockRejectedValueOnce(
      Object.assign(new Error("Variant changed"), { status: 409 })
    );
    const save = screen.getByRole("button", {
      name: `Save low-stock threshold for ${syntheticLabel}`,
    });
    await user.click(save);
    await waitFor(() => expect(save).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("Variant changed");
    expect(custom).toHaveValue(4);
  });

  it("provides contextual adjustment semantics and protects an active request", async () => {
    const user = userEvent.setup(),
      onCancel = vi.fn(),
      pending = deferred(),
      onSubmit = vi.fn(() => pending.promise);
    render(
      <InventoryAdjustmentDialog
        item={item()}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    );

    const dialog = screen.getByRole("dialog", {
        name: `Adjust inventory: ${syntheticLabel}`,
      }),
      quantity = screen.getByLabelText("Signed quantity change");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription(
      /Reserved quantity is read-only.*Use a positive amount/s
    );
    expect(quantity).toHaveFocus();

    await user.selectOptions(screen.getByLabelText("Reason"), "other");
    await user.type(quantity, "1");
    await user.keyboard("{Enter}");
    const note = screen.getByLabelText("Note (required)");
    await waitFor(() => expect(note).toHaveFocus());
    expect(note).toHaveAttribute("aria-invalid", "true");

    await user.type(note, "Cycle count");
    quantity.focus();
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(quantity).toBeDisabled();
    expect(screen.getByLabelText("Reason")).toBeDisabled();
    expect(note).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
  });

  it("focuses Apply after a controlled adjustment request failure", async () => {
    const user = userEvent.setup(),
      onSubmit = vi.fn().mockRejectedValue(new Error("Adjustment rejected"));
    render(
      <InventoryAdjustmentDialog
        item={item()}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );
    await user.type(screen.getByLabelText("Signed quantity change"), "2");
    const submit = screen.getByRole("button", { name: "Apply adjustment" });
    await user.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Adjustment rejected"
    );
    await waitFor(() => expect(submit).toHaveFocus());
    expect(screen.getByLabelText("Signed quantity change")).toBeEnabled();
  });

  it("returns dialog focus to its contextual row action on Escape and Close", async () => {
    const user = userEvent.setup();
    getInventoryHistory.mockResolvedValueOnce({
      history: [],
      nextCursor: null,
    });
    await renderLoadedInventory([item()]);
    const adjust = screen.getByRole("button", {
      name: `Adjust inventory for ${syntheticLabel}`,
    });
    await user.click(adjust);
    expect(screen.getByLabelText("Signed quantity change")).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(adjust).toHaveFocus());

    const historyAction = screen.getByRole("button", {
      name: `View inventory history for ${syntheticLabel}`,
    });
    await user.click(historyAction);
    const historyHeading = screen.getByRole("heading", {
      name: `Inventory history: ${syntheticLabel}`,
    });
    await waitFor(() => expect(historyHeading).toHaveFocus());
    const historyDialog = screen.getByRole("dialog", {
      name: `Inventory history: ${syntheticLabel}`,
    });
    expect(historyDialog).toHaveAttribute("aria-modal", "true");
    expect(historyDialog).toHaveAccessibleDescription(/Lebanon time/);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(historyAction).toHaveFocus());
  });

  it("uses semantic History results and focuses the final appended row", async () => {
    const user = userEvent.setup(),
      firstRow = {
        id: "44444444-4444-4444-8444-444444444444",
        quantityBefore: 1,
        quantityChange: 1,
        quantityAfter: 2,
        availableBefore: 1,
        availableAfter: 2,
        reason: "new_stock_received",
        note: "First page",
        source: "manual_adjustment",
        actorName: "Synthetic Staff",
        occurredAt: "2026-08-25T09:00:00.000Z",
      },
      secondRow = {
        ...firstRow,
        id: "66666666-6666-4666-8666-666666666666",
        note: "Second page",
      };
    getInventoryHistory
      .mockReset()
      .mockResolvedValueOnce({ history: [firstRow], nextCursor: "cursor" })
      .mockResolvedValueOnce({ history: [secondRow], nextCursor: null });
    await renderLoadedInventory([item()]);
    await user.click(
      screen.getByRole("button", {
        name: `View inventory history for ${syntheticLabel}`,
      })
    );
    const table = await screen.findByRole("table", {
      name: "Inventory movements, quantities, reasons, sources, and actors",
    });
    expect(table).toHaveClass("inventory-history-table");
    for (const heading of screen.getAllByRole("columnheader"))
      expect(heading).toHaveAttribute("scope", "col");
    await user.click(
      screen.getByRole("button", {
        name: `Load older inventory history for ${syntheticLabel}`,
      })
    );
    const finalRow = (await screen.findByText("Second page")).closest("tr");
    await waitFor(() => expect(finalRow).toHaveFocus());
    expect(
      screen.getByRole("status", { name: "Inventory history updates" })
    ).toHaveTextContent("1 older inventory history entry loaded.");
  });
});
