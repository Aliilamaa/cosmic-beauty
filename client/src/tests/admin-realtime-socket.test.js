import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminRealtimeSocket } from "../services/adminRealtimeSocket.js";
import { apiRequest, PASSIVE_REQUEST } from "../services/api.js";

vi.mock("../services/api.js", () => ({
  default: "http://localhost:3000",
  apiRequest: vi.fn(),
  PASSIVE_REQUEST: { headers: { "X-Session-Activity": "passive" } },
}));

class MockWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    MockWebSocket.instances.push(this);
  }
  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }
  send() {
    throw new Error("the realtime socket must never send a message");
  }
  simulateMessage(data) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  simulateServerClose(code = 1006) {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code });
  }
}
MockWebSocket.CONNECTING = 0;
MockWebSocket.OPEN = 1;
MockWebSocket.CLOSED = 3;

function readyEvent() {
  return { eventId: "ready-1", type: "connection.ready", occurredAt: "" };
}

describe("createAdminRealtimeSocket", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiRequest.mockResolvedValue({});
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens exactly one socket on creation", () => {
    createAdminRealtimeSocket({ onEvent: vi.fn() });
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("forwards connection.ready and every other event to onEvent", () => {
    const onEvent = vi.fn();
    createAdminRealtimeSocket({ onEvent });
    const socket = MockWebSocket.instances[0];
    socket.simulateMessage(readyEvent());
    socket.simulateMessage({ eventId: "e1", type: "order.updated" });
    expect(onEvent).toHaveBeenCalledTimes(2);
  });

  it("drops a duplicate eventId instead of forwarding it twice", () => {
    const onEvent = vi.fn();
    createAdminRealtimeSocket({ onEvent });
    const socket = MockWebSocket.instances[0];
    socket.simulateMessage({ eventId: "dup-1", type: "order.updated" });
    socket.simulateMessage({ eventId: "dup-1", type: "order.updated" });
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it("reconnects on an unexpected close with capped exponential backoff", async () => {
    createAdminRealtimeSocket({ onEvent: vi.fn() });
    expect(MockWebSocket.instances).toHaveLength(1);

    MockWebSocket.instances[0].simulateServerClose();
    expect(MockWebSocket.instances).toHaveLength(1); // not yet -- backoff pending
    await vi.advanceTimersByTimeAsync(999);
    expect(MockWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(MockWebSocket.instances).toHaveLength(2); // 1s step

    MockWebSocket.instances[1].simulateServerClose();
    await vi.advanceTimersByTimeAsync(1999);
    expect(MockWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(MockWebSocket.instances).toHaveLength(3); // 2s step
  });

  it("resets backoff to the first step after connection.ready", async () => {
    createAdminRealtimeSocket({ onEvent: vi.fn() });
    MockWebSocket.instances[0].simulateServerClose();
    await vi.advanceTimersByTimeAsync(1000); // reconnect #2, still at the 1s step
    MockWebSocket.instances[1].simulateMessage(readyEvent());
    MockWebSocket.instances[1].simulateServerClose();
    await vi.advanceTimersByTimeAsync(999);
    expect(MockWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(MockWebSocket.instances).toHaveLength(3); // back to the 1s step, not 2s
  });

  it.each([4001, 1006])(
    "idle expiry stops reconnect and invokes reauthentication (%s)",
    async (code) => {
      const onAuthExpired = vi.fn();
      apiRequest.mockRejectedValue({ status: 401 });
      createAdminRealtimeSocket({ onEvent: vi.fn(), onAuthExpired });
      MockWebSocket.instances[0].simulateServerClose(code);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(onAuthExpired).toHaveBeenCalledOnce();
      expect(MockWebSocket.instances).toHaveLength(1);
      if (code === 1006)
        expect(apiRequest).toHaveBeenCalledWith(
          "/api/admin/auth/session",
          expect.objectContaining(PASSIVE_REQUEST)
        );
      else expect(apiRequest).not.toHaveBeenCalled();
    }
  );

  it("network failure of a passive session check keeps reconnect enabled", async () => {
    apiRequest.mockRejectedValue(new TypeError("Network unavailable"));
    const onAuthExpired = vi.fn();
    const handle = createAdminRealtimeSocket({
      onEvent: vi.fn(),
      onAuthExpired,
    });
    MockWebSocket.instances[0].simulateServerClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(onAuthExpired).not.toHaveBeenCalled();
    handle.close();
  });

  it("a slow session check does not delay reconnect and a later 401 stops it", async () => {
    let reject;
    apiRequest.mockReturnValue(
      new Promise((_resolve, fail) => {
        reject = fail;
      })
    );
    const onAuthExpired = vi.fn();
    createAdminRealtimeSocket({ onEvent: vi.fn(), onAuthExpired });
    MockWebSocket.instances[0].simulateServerClose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(MockWebSocket.instances).toHaveLength(2);
    reject({ status: 401 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onAuthExpired).toHaveBeenCalledOnce();
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(MockWebSocket.instances[1].readyState).toBe(MockWebSocket.CLOSED);
  });

  it("close() prevents any further reconnect even after the pending close fires", () => {
    const handle = createAdminRealtimeSocket({ onEvent: vi.fn() });
    handle.close();
    expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);
    vi.advanceTimersByTime(60_000);
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});
