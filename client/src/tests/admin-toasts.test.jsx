import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../context/ToastContext.jsx";
import { useToast } from "../hooks/useToast.js";
import AdminBrandsPage from "../pages/AdminBrandsPage.jsx";
import {
  createBrand,
  deleteBrand,
  listBrands,
} from "../services/catalogApi.js";

vi.mock("../services/catalogApi.js", () => ({
  listBrands: vi.fn(),
  createBrand: vi.fn(),
  updateBrand: vi.fn(),
  setBrandActive: vi.fn(),
  deleteBrand: vi.fn(),
}));

/* A bare harness: buttons that raise one specific toast each, so the core
   provider behaviour can be exercised without a page in the way. */
function Raise({ label, payload }) {
  const { showToast } = useToast();
  return (
    <button type="button" onClick={() => showToast(payload)}>
      {label}
    </button>
  );
}

function renderToasts(children) {
  return render(<ToastProvider>{children}</ToastProvider>);
}

const toastCards = () =>
  document.querySelectorAll(".admin-toast:not(.admin-toast-leaving)");

describe("toast provider core", () => {
  it("renders each tone as a white card with its own semantic accent", async () => {
    const user = userEvent.setup();
    renderToasts(
      <>
        <Raise label="ok" payload={{ tone: "success", message: "Saved." }} />
        <Raise label="bad" payload={{ tone: "error", message: "Failed." }} />
        <Raise label="warn" payload={{ tone: "warning", message: "Partly." }} />
        <Raise label="note" payload={{ tone: "info", message: "Refreshed." }} />
      </>
    );
    for (const label of ["ok", "bad", "warn", "note"])
      await user.click(screen.getByRole("button", { name: label }));

    for (const [text, tone] of [
      ["Saved.", "success"],
      ["Failed.", "error"],
      ["Partly.", "warning"],
      ["Refreshed.", "info"],
    ]) {
      const card = screen.getByText(text).closest(".admin-toast");
      expect(card).toHaveClass(`admin-toast-${tone}`);
      // Tone is never carried by colour alone: an icon and a hidden word.
      expect(card.querySelector(".admin-toast-icon svg")).toBeTruthy();
      expect(card.querySelector(".admin-toast-progress")).toBeTruthy();
    }
    expect(
      within(screen.getByText("Failed.").closest(".admin-toast")).getByText(
        /^Error:/
      )
    ).toHaveClass("visually-hidden");
    expect(toastCards()).toHaveLength(4);
  });

  it("stacks unkeyed toasts but replaces a keyed one in place", async () => {
    const user = userEvent.setup();
    renderToasts(
      <>
        <Raise label="loose" payload={{ tone: "info", message: "Loose." }} />
        <Raise
          label="first"
          payload={{ tone: "success", message: "Saved.", key: "p:1:save" }}
        />
        <Raise
          label="second"
          payload={{ tone: "warning", message: "Partly saved.", key: "p:1:save" }}
        />
      </>
    );
    await user.click(screen.getByRole("button", { name: "loose" }));
    await user.click(screen.getByRole("button", { name: "loose" }));
    expect(toastCards()).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "first" }));
    expect(toastCards()).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "second" }));

    // Still three: the keyed card was updated, not duplicated.
    expect(toastCards()).toHaveLength(3);
    expect(screen.queryByText("Saved.")).toBeNull();
    const replaced = screen.getByText("Partly saved.").closest(".admin-toast");
    expect(replaced).toHaveClass("admin-toast-warning");
  });

  it("collapses two same-key toasts raised in the same tick", async () => {
    const user = userEvent.setup();
    function Both() {
      const { showToast } = useToast();
      return (
        <button
          type="button"
          onClick={() => {
            // Exactly the shape of a failing save: the generic failure, then
            // the truer partial outcome, both before React re-renders.
            showToast({ tone: "error", message: "Failed.", key: "p:1:save" });
            showToast({
              tone: "warning",
              message: "Some changes were saved.",
              key: "p:1:save",
            });
          }}
        >
          save
        </button>
      );
    }
    renderToasts(<Both />);
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(toastCards()).toHaveLength(1);
    expect(screen.queryByText("Failed.")).toBeNull();
    expect(
      screen.getByText("Some changes were saved.").closest(".admin-toast")
    ).toHaveClass("admin-toast-warning");
  });

  it("dismisses by hand through a leaving state before unmounting", async () => {
    const user = userEvent.setup();
    renderToasts(
      <Raise label="go" payload={{ tone: "success", message: "Saved." }} />
    );
    await user.click(screen.getByRole("button", { name: "go" }));

    await user.click(
      screen.getByRole("button", { name: "Dismiss success notification" })
    );
    // The exit animation plays first; the card is still in the DOM.
    expect(
      screen.getByText("Saved.").closest(".admin-toast")
    ).toHaveClass("admin-toast-leaving");
    await waitFor(() => expect(screen.queryByText("Saved.")).toBeNull());
  });

  it("keeps a toast out of the live region when announce is false", async () => {
    const user = userEvent.setup();
    renderToasts(
      <>
        <Raise label="spoken" payload={{ tone: "info", message: "Spoken." }} />
        <Raise
          label="quiet"
          payload={{ tone: "info", message: "Quiet.", announce: false }}
        />
      </>
    );
    await user.click(screen.getByRole("button", { name: "spoken" }));
    await user.click(screen.getByRole("button", { name: "quiet" }));

    expect(screen.getByText("Spoken.").closest(".admin-toast")).toHaveAttribute(
      "role",
      "status"
    );
    const quiet = screen.getByText("Quiet.").closest(".admin-toast");
    expect(quiet).not.toHaveAttribute("role");
    expect(quiet).not.toHaveAttribute("aria-live");
    // Still visible, still dismissible -- only the announcement is suppressed.
    expect(
      within(quiet).getByRole("button", { name: /Dismiss/ })
    ).toBeInTheDocument();
  });
});

describe("toast timers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const click = (label) =>
    act(() => {
      screen.getByRole("button", { name: label }).click();
    });

  it("gives each tone its own dwell time and then expires", () => {
    renderToasts(
      <>
        <Raise label="ok" payload={{ tone: "success", message: "Saved." }} />
        <Raise label="bad" payload={{ tone: "error", message: "Failed." }} />
      </>
    );
    click("ok");
    click("bad");

    // 5s success, 8s error: at 6s only the error is left.
    act(() => vi.advanceTimersByTime(5200));
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(screen.getByText("Failed.")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(3200));
    expect(screen.queryByText("Failed.")).toBeNull();
  });

  it("restarts the timer when a keyed toast is replaced", () => {
    renderToasts(
      <Raise
        label="save"
        payload={{ tone: "success", message: "Saved.", key: "p:1:save" }}
      />
    );
    click("save");
    act(() => vi.advanceTimersByTime(4000));
    click("save");
    // Without a restart the original 5s timer would fire here.
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("Saved.")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(3500));
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("pins a toast with duration 0 until it is dismissed", () => {
    renderToasts(
      <Raise
        label="pin"
        payload={{ tone: "error", message: "Stuck.", duration: 0 }}
      />
    );
    click("pin");
    act(() => vi.advanceTimersByTime(60000));
    expect(screen.getByText("Stuck.")).toBeInTheDocument();
  });

  it("clears every timer when the provider unmounts", () => {
    const { unmount } = renderToasts(
      <Raise label="go" payload={{ tone: "success", message: "Saved." }} />
    );
    click("go");
    const pending = vi.getTimerCount();
    expect(pending).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("mutation feedback is the true terminal outcome", () => {
  const archived = {
    id: "brand-alpha",
    name: "Brand Alpha",
    isActive: false,
    version: 4,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    listBrands.mockResolvedValue({ brands: [] });
  });

  const renderBrands = () =>
    render(
      <ToastProvider>
        <AdminBrandsPage />
      </ToastProvider>
    );

  async function createOne(user) {
    await user.click(await screen.findByRole("button", { name: "Add brand" }));
    await user.type(screen.getByLabelText("Name"), "New Brand{Enter}");
  }

  async function deleteArchived(user) {
    await user.click(
      await screen.findByRole("button", {
        name: "Delete Brand Alpha permanently",
      })
    );
    await user.click(screen.getByRole("button", { name: "Delete Brand" }));
  }

  it("confirms a create only once the required refresh has settled", async () => {
    const user = userEvent.setup();
    const created = { id: "b1", name: "New Brand", isActive: true, version: 1 };
    createBrand.mockResolvedValue({ brand: created });
    // First call is the initial load, second the post-mutation refresh.
    listBrands
      .mockResolvedValueOnce({ brands: [] })
      .mockResolvedValueOnce({ brands: [created] });
    renderBrands();
    await createOne(user);

    const card = await waitFor(() => {
      const match = [...document.querySelectorAll(".admin-toast")].find(
        (node) => node.textContent.includes("Brand created.")
      );
      expect(match).toBeTruthy();
      return match;
    });
    expect(card).toHaveClass("admin-toast-success");
  });

  it("downgrades to a warning when that required refresh fails", async () => {
    const user = userEvent.setup();
    const created = { id: "b1", name: "New Brand", isActive: true, version: 1 };
    createBrand.mockResolvedValue({ brand: created });
    listBrands
      .mockResolvedValueOnce({ brands: [] })
      .mockRejectedValueOnce(new Error("Refresh unavailable."));
    renderBrands();
    await createOne(user);

    const card = (
      await screen.findByText(/Brand created\..*may be out of date/)
    ).closest(".admin-toast");
    // The premature success this replaces must not be the toast on screen.
    expect(card).toHaveClass("admin-toast-warning");
    expect(toastCards()).toHaveLength(1);
  });

  it("reports a failed mutation as one error toast and no success", async () => {
    const user = userEvent.setup();
    createBrand.mockRejectedValue(new Error("Name is already taken"));
    renderBrands();
    await createOne(user);

    const card = (
      await screen.findByText(
        "Couldn't create the brand. Name is already taken."
      )
    ).closest(".admin-toast");
    expect(card).toHaveClass("admin-toast-error");
    expect(toastCards()).toHaveLength(1);
  });

  it("treats a version conflict as a warning, not an error", async () => {
    const user = userEvent.setup();
    listBrands.mockResolvedValue({ brands: [archived] });
    const conflict = new Error("Stale version");
    conflict.status = 409;
    conflict.code = "VERSION_CONFLICT";
    deleteBrand.mockRejectedValue(conflict);
    renderBrands();
    await deleteArchived(user);

    const card = (
      await screen.findByText(/Someone else changed this first/)
    ).closest(".admin-toast");
    expect(card).toHaveClass("admin-toast-warning");
  });

  it("does not stack a repeat of the same failing action", async () => {
    const user = userEvent.setup();
    listBrands.mockResolvedValue({ brands: [archived] });
    deleteBrand.mockRejectedValue(new Error("Still referenced"));
    renderBrands();

    await deleteArchived(user);
    await screen.findByText(/Couldn't delete Brand Alpha/);
    await deleteArchived(user);
    await waitFor(() => expect(deleteBrand).toHaveBeenCalledTimes(2));

    // Keyed replacement: the second failure updates the first card.
    expect(toastCards()).toHaveLength(1);
  });
});
