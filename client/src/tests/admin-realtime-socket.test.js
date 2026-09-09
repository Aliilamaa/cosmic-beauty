import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminRealtimeSocket } from "../services/adminRealtimeSocket.js";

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
  simulateServerClose() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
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

  it("reconnects on an unexpected close with capped exponential backoff", () => {
    createAdminRealtimeSocket({ onEvent: vi.fn() });
    expect(MockWebSocket.instances).toHaveLength(1);

    MockWebSocket.instances[0].simulateServerClose();
    expect(MockWebSocket.instances).toHaveLength(1); // not yet -- backoff pending
    vi.advanceTimersByTime(999);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(2); // 1s step

    MockWebSocket.instances[1].simulateServerClose();
    vi.advanceTimersByTime(1999);
    expect(MockWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(3); // 2s step
  });

  it("resets backoff to the first step after connection.ready", () => {
    createAdminRealtimeSocket({ onEvent: vi.fn() });
    MockWebSocket.instances[0].simulateServerClose();
    vi.advanceTimersByTime(1000); // reconnect #2, still at the 1s step
    MockWebSocket.instances[1].simulateMessage(readyEvent());
    MockWebSocket.instances[1].simulateServerClose();
    vi.advanceTimersByTime(999);
    expect(MockWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(3); // back to the 1s step, not 2s
  });

  it("close() prevents any further reconnect even after the pending close fires", () => {
    const handle = createAdminRealtimeSocket({ onEvent: vi.fn() });
    handle.close();
    expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);
    vi.advanceTimersByTime(60_000);
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});
