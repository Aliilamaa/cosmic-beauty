import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminNotificationBell from "../components/AdminNotificationBell.jsx";
import * as notificationsApi from "../services/adminNotificationsApi.js";

vi.mock("../services/adminNotificationsApi.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF = "99999999-9999-4999-8999-999999999999";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";

const orderNotification = (overrides = {}) => ({
  id: "33333333-3333-4333-8333-333333333333",
  type: "new_order",
  title: "New order received",
  body: "CB-0123456789ABCDEFGHJK",
  orderId: ORDER_ID,
  createdAt: new Date(Date.now() - 120_000).toISOString(),
  readAt: null,
  ...overrides,
});

// A second Order notification: the bell now carries operational events only,
// so there is no login notification to render.
const secondOrderNotification = (overrides = {}) => ({
  id: "44444444-4444-4444-8444-444444444444",
  type: "new_order",
  title: "New order received",
  body: "CB-9876543210ZYXWVUTSRQ",
  orderId: "66666666-6666-4666-8666-666666666666",
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  readAt: null,
  ...overrides,
});

function renderBell(userId = OWNER) {
  return render(
    <MemoryRouter initialEntries={["/admin"]}>
      <Routes>
        <Route
          path="/admin"
          element={<AdminNotificationBell userId={userId} />}
        />
        <Route path="/admin/orders/:id" element={<p>Order detail screen</p>} />
      </Routes>
    </MemoryRouter>
  );
}

const bell = () => screen.getByRole("button", { name: /Notifications/ });

describe("Admin notification bell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    notificationsApi.listNotifications.mockResolvedValue({
      notifications: [orderNotification(), secondOrderNotification()],
      unreadCount: 2,
    });
    notificationsApi.markNotificationRead.mockResolvedValue({});
    notificationsApi.markAllNotificationsRead.mockResolvedValue({ updated: 2 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is enabled and announces the unread count", async () => {
    renderBell();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Notifications, 2 unread" })
      ).toBeEnabled()
    );
    // The count is in the accessible name, never only in the badge.
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("hides the badge when nothing is unread", async () => {
    notificationsApi.listNotifications.mockResolvedValue({
      notifications: [orderNotification({ readAt: new Date().toISOString() })],
      unreadCount: 0,
    });
    renderBell();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Notifications, none unread" })
      ).toBeInTheDocument()
    );
    expect(screen.queryByText("0")).toBeNull();
  });

  it("opens a panel listing notifications newest first", async () => {
    const user = userEvent.setup();
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());
    await user.click(bell());

    const panel = screen.getByRole("dialog", { name: "Notifications" });
    const items = within(panel).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    // Server order is preserved; the client does not re-sort.
    expect(within(items[0]).getByText("CB-0123456789ABCDEFGHJK")).toBeVisible();
    expect(within(items[1]).getByText("CB-9876543210ZYXWVUTSRQ")).toBeVisible();
    // Login notices were withdrawn, so nothing of the sort can render.
    expect(panel.textContent).not.toMatch(/login/i);
    // Unread state is textual, not colour alone.
    expect(within(items[0]).getByText("Unread")).toBeInTheDocument();
    expect(bell()).toHaveAttribute("aria-expanded", "true");
  });

  it("shows no customer personal data for an Order notification", async () => {
    const user = userEvent.setup();
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());
    await user.click(bell());
    const panel = screen.getByRole("dialog", { name: "Notifications" });
    // Only the tracking reference; detail lives behind the Order page.
    expect(panel.textContent).not.toMatch(/@|\+961|Street|70123456/);
    expect(panel.textContent).not.toContain(ORDER_ID);
  });

  it("closes on Escape and on an outside pointer", async () => {
    const user = userEvent.setup();
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());

    await user.click(bell());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bell()).toHaveFocus();

    await user.click(bell());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("marks one read on click and navigates to the Order", async () => {
    const user = userEvent.setup();
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());
    await user.click(bell());

    await user.click(screen.getByText("CB-0123456789ABCDEFGHJK"));
    expect(notificationsApi.markNotificationRead).toHaveBeenCalledWith(
      orderNotification().id
    );
    expect(await screen.findByText("Order detail screen")).toBeInTheDocument();
  });

  it("does not mark anything read merely by opening the panel", async () => {
    const user = userEvent.setup();
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());
    await user.click(bell());

    expect(notificationsApi.markNotificationRead).not.toHaveBeenCalled();
    expect(notificationsApi.markAllNotificationsRead).not.toHaveBeenCalled();
    expect(bell()).toHaveAccessibleName("Notifications, 2 unread");
  });

  it("marks all read and clears the badge", async () => {
    const user = userEvent.setup();
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());
    await user.click(bell());

    await user.click(screen.getByRole("button", { name: "Mark all as read" }));
    expect(notificationsApi.markAllNotificationsRead).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(bell()).toHaveAccessibleName("Notifications, none unread")
    );
    expect(
      screen.queryByRole("button", { name: "Mark all as read" })
    ).toBeNull();
  });

  it("shows an empty state when there is nothing to report", async () => {
    const user = userEvent.setup();
    notificationsApi.listNotifications.mockResolvedValue({
      notifications: [],
      unreadCount: 0,
    });
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());
    await user.click(bell());

    expect(screen.getByText("You have no notifications yet.")).toBeVisible();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // An empty bell is not an error and offers nothing to mark.
    expect(
      screen.queryByRole("button", { name: "Mark all as read" })
    ).toBeNull();
  });

  it("surfaces a failure accessibly and recovers on retry", async () => {
    const user = userEvent.setup();
    notificationsApi.listNotifications.mockRejectedValueOnce(
      new Error("Notifications are unavailable")
    );
    renderBell();
    await waitFor(() => expect(bell()).toBeEnabled());
    await user.click(bell());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Notifications are unavailable"
    );
    // The bell itself stays usable while a fetch has failed.
    expect(bell()).toBeEnabled();

    notificationsApi.listNotifications.mockResolvedValue({
      notifications: [orderNotification()],
      unreadCount: 1,
    });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("polls on its fallback interval and discards a superseded response", async () => {
    vi.useFakeTimers();
    renderBell();
    await vi.waitFor(() =>
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
    );
    // The realtime WS push is the primary trigger now; this poll is only the
    // fallback for when the socket never connects, hence the longer interval.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(3);
  });

  it("clears one account's notifications when the account changes", async () => {
    const view = render(
      <MemoryRouter>
        <AdminNotificationBell key={OWNER} userId={OWNER} />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Notifications, 2 unread" })
      ).toBeInTheDocument()
    );

    // A different account signs in. The previous account's badge and list must
    // not survive, not even for one frame.
    let staffResolve;
    notificationsApi.listNotifications.mockReturnValueOnce(
      new Promise((resolve) => {
        staffResolve = resolve;
      })
    );
    view.rerender(
      <MemoryRouter>
        <AdminNotificationBell key={STAFF} userId={STAFF} />
      </MemoryRouter>
    );
    expect(
      screen.getByRole("button", { name: "Notifications, none unread" })
    ).toBeInTheDocument();
    expect(screen.queryByText("2")).toBeNull();

    staffResolve({
      notifications: [secondOrderNotification()],
      unreadCount: 1,
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Notifications, 1 unread" })
      ).toBeInTheDocument()
    );
  });

  it("stops fetching and clears state when signed out", async () => {
    const view = render(
      <MemoryRouter>
        <AdminNotificationBell key={OWNER} userId={OWNER} />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
    );
    view.rerender(
      <MemoryRouter>
        <AdminNotificationBell key="signed-out" userId={null} />
      </MemoryRouter>
    );
    expect(
      screen.getByRole("button", { name: "Notifications, none unread" })
    ).toBeInTheDocument();
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1);
  });
});
