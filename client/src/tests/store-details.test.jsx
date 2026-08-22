import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import StoreDetailsPage from "../pages/StoreDetailsPage.jsx";
import * as storeApi from "../services/storeDetailsApi.js";

vi.mock("../services/storeDetailsApi.js", () => ({
  getStoreDetails: vi.fn(),
  saveStoreDetails: vi.fn(),
}));

beforeEach(() => {
  storeApi.getStoreDetails.mockResolvedValue({
    configured: false,
    details: null,
  });
  storeApi.saveStoreDetails.mockResolvedValue({ configured: true });
});

it("submits delivery fees as exact integer cents", async () => {
  const user = userEvent.setup();
  render(<StoreDetailsPage />);
  await user.type(
    screen.getByLabelText(/customer-support email/i),
    "support@example.com"
  );
  await user.type(screen.getByLabelText(/business phone/i), "+96112345678");
  await user.type(
    screen.getByLabelText(/new-order notification/i),
    "orders@example.com"
  );
  await user.type(
    screen.getByLabelText(/^Beirut delivery fee \(USD\)$/i),
    "5.25"
  );
  await user.type(screen.getByLabelText(/Outside Beirut delivery fee/i), "7");
  await user.click(screen.getByRole("button", { name: /save store details/i }));
  await waitFor(() =>
    expect(storeApi.saveStoreDetails).toHaveBeenCalledWith(
      expect.objectContaining({
        beirutDeliveryFeeCents: 525,
        outsideBeirutDeliveryFeeCents: 700,
      })
    )
  );
});
