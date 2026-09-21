import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthProvider } from "../context/AuthContext.jsx";
import { RealtimeProvider } from "../context/RealtimeContext.jsx";
import { RealtimeContext } from "../hooks/useRealtime.js";
import ProtectedRoute from "../components/ProtectedRoute.jsx";
import AdminNotificationBell from "../components/AdminNotificationBell.jsx";
import AdminOrdersPage from "../pages/AdminOrdersPage.jsx";
import { apiRequest, PASSIVE_REQUEST } from "../services/api.js";
import {
  listNotifications,
  markAllNotificationsRead,
} from "../services/adminNotificationsApi.js";
import { listOrders, getOrder } from "../services/adminOrdersApi.js";
import { getOverview } from "../services/adminOverviewApi.js";
import { listTransactions } from "../services/adminTransactionsApi.js";
import { getMonthlyRevenue } from "../services/adminRevenueApi.js";
import { listInventory } from "../services/inventoryApi.js";
import { listProducts } from "../services/catalogApi.js";

const response = (body = {}, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => body,
});
const activity = () =>
  fetch.mock.calls.at(-1)[1].headers.get("X-Session-Activity");
const settle = (milliseconds = 0) =>
  act(() => vi.advanceTimersByTimeAsync(milliseconds));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["notifications", (options) => listNotifications(10, options)],
  ["orders", (options) => listOrders({}, options)],
  ["order detail", (options) => getOrder("order-1", options)],
  ["overview", (options) => getOverview(options)],
  ["transactions", (options) => listTransactions({}, options)],
  ["revenue", (options) => getMonthlyRevenue({}, options)],
  ["inventory", (options) => listInventory({}, options)],
  ["products", (options) => listProducts({}, options)],
])(
  "idle activity: %s marks only explicitly passive reads",
  async (_name, read) => {
    await read();
    expect(activity()).toBeNull();
    await read(PASSIVE_REQUEST);
    expect(activity()).toBe("passive");
  }
);

function realtimeHarness(element) {
  const handlers = new Map();
  const subscribe = (type, handler) => {
    handlers.set(type, handler);
    return () => handlers.delete(type);
  };
  render(
    <MemoryRouter>
      <RealtimeContext.Provider value={{ subscribe }}>
        {element}
      </RealtimeContext.Provider>
    </MemoryRouter>
  );
  return (type) => act(() => handlers.get(type)({ type }));
}

it("idle activity: notification polling and realtime are passive, manual retry and writes are active", async () => {
  fetch.mockResolvedValue(response({ notifications: [], unreadCount: 0 }));
  const emit = realtimeHarness(<AdminNotificationBell userId="admin-1" />);
  await settle();
  expect(activity()).toBe("passive");
  const beforePoll = fetch.mock.calls.length;
  await settle(300_000);
  expect(fetch).toHaveBeenCalledTimes(beforePoll + 1);
  expect(activity()).toBe("passive");
  emit("notification.created");
  await settle();
  expect(activity()).toBe("passive");
  fetch.mockResolvedValueOnce(
    response({ message: "Temporarily unavailable" }, 503)
  );
  emit("notification.updated");
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /Notifications/ }));
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await settle();
  expect(activity()).toBeNull();
  await markAllNotificationsRead();
  expect(activity()).toBeNull();
  expect(fetch.mock.calls.at(-1)[1].method).toBe("POST");
});

it("idle activity: realtime Orders refetches are passive but navigation, filtering, search and retry are active", async () => {
  fetch.mockResolvedValue(response({ orders: [], pagination: { total: 0 } }));
  const emit = realtimeHarness(<AdminOrdersPage />);
  await settle(250);
  expect(activity()).toBeNull();
  emit("order.created");
  await settle(250);
  expect(activity()).toBe("passive");
  // A user filter change wins even if a background refresh was queued first.
  emit("order.updated");
  fireEvent.change(screen.getByLabelText("Order status"), {
    target: { value: "placed" },
  });
  await settle(250);
  expect(activity()).toBeNull();
  // Reverting a filter before debounce still represents user activity.
  fireEvent.change(screen.getByLabelText("Order status"), {
    target: { value: "confirmed" },
  });
  fireEvent.change(screen.getByLabelText("Order status"), {
    target: { value: "placed" },
  });
  await settle(250);
  expect(activity()).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "CB-123" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search", exact: true }));
  await settle(250);
  expect(activity()).toBeNull();
  fetch.mockResolvedValueOnce(
    response({ message: "Temporarily unavailable" }, 503)
  );
  emit("order.updated");
  await settle(250);
  expect(activity()).toBe("passive");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await settle(250);
  expect(activity()).toBeNull();
});

function ProtectedApp({ realtime = false }) {
  const routes = (
    <Routes>
      <Route element={<ProtectedRoute />}>
        <Route
          path="/admin"
          element={
            <button
              onClick={() => apiRequest("/api/admin/orders").catch(() => {})}
            >
              Load Orders
            </button>
          }
        />
      </Route>
      <Route path="/admin/login" element={<p>Login screen</p>} />
    </Routes>
  );
  return (
    <AuthProvider>
      <MemoryRouter initialEntries={["/admin"]}>
        {realtime ? <RealtimeProvider>{routes}</RealtimeProvider> : routes}
      </MemoryRouter>
    </AuthProvider>
  );
}

it("idle expiry: HTTP 401 returns an authenticated Admin to the existing login route", async () => {
  fetch.mockResolvedValueOnce(
    response({ user: { id: "admin-1", role: "admin" }, csrfToken: "test-csrf" })
  );
  render(<ProtectedApp />);
  await settle();
  fetch.mockResolvedValueOnce(
    response({ message: "Authentication required" }, 401)
  );
  fireEvent.click(screen.getByRole("button", { name: "Load Orders" }));
  await settle();
  expect(screen.getByText("Login screen")).toBeInTheDocument();
});

it("idle expiry: WebSocket 4001 uses existing reauthentication and stops reconnecting", async () => {
  const sockets = [];
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        sockets.push(this);
      }
      close() {
        this.onclose?.({ code: 1000 });
      }
    }
  );
  fetch.mockResolvedValue(
    response({ user: { id: "admin-1", role: "admin" }, csrfToken: "test-csrf" })
  );
  render(<ProtectedApp realtime />);
  await settle();
  expect(sockets).toHaveLength(1);
  await act(() => sockets[0].onclose({ code: 4001 }));
  await settle(60_000);
  expect(screen.getByText("Login screen")).toBeInTheDocument();
  expect(sockets).toHaveLength(1);
});
