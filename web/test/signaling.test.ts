import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONNECT_TIMEOUT_MS,
  PING_INTERVAL_MS,
  PONG_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  SignalingClient,
} from "../src/lib/signaling";
import type { ClientMessage } from "../src/lib/protocol";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static get live(): FakeWebSocket[] {
    return FakeWebSocket.instances.filter((ws) => ws.readyState <= FakeWebSocket.OPEN);
  }

  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    if (this.readyState === FakeWebSocket.CONNECTING) throw new DOMException("connecting", "InvalidStateError");
    this.sent.push(data);
  }
  close() {
    this.triggerUnexpectedClose();
  }
  triggerOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  triggerUnexpectedClose() {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const sockets = FakeWebSocket;
const signal: ClientMessage = {
  type: "signal",
  target: "peer-2",
  data: { kind: "offer", sdp: "abc", session: "s1" },
};

let client: SignalingClient;
let onOpen: ReturnType<typeof vi.fn>;
let onClose: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  sockets.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  client = new SignalingClient("wss://example.com/room", "peer-1", "Test Device", {
    token: "t&1",
    deviceType: "phone",
  });
  client.onOpen = onOpen = vi.fn();
  client.onClose = onClose = vi.fn();
});

afterEach(() => {
  client.close();
  expect(sockets.live).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function connected(): FakeWebSocket {
  client.connect();
  sockets.instances[0].triggerOpen();
  return sockets.instances[0];
}

describe("SignalingClient", () => {
  it("connects and forwards parsed messages", () => {
    const received: unknown[] = [];
    client.onMessage = (msg) => received.push(msg);
    const ws = connected();
    expect(ws.url).toBe(
      "wss://example.com/room?peerId=peer-1&deviceName=Test%20Device&deviceType=phone&token=t%261"
    );
    ws.onmessage?.({ data: JSON.stringify({ type: "peers", peers: [] }) });
    expect(received).toEqual([{ type: "peers", peers: [] }]);
  });

  it("ignores frames that are not messages", () => {
    const onMessage = vi.fn();
    client.onMessage = onMessage;
    const ws = connected();
    for (const data of ["pong", "{", "null", "1", "{}", new ArrayBuffer(2)]) ws.onmessage?.({ data });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("reports whether a message was sent", () => {
    expect(client.send(signal)).toBe(false);
    client.connect();
    expect(client.send(signal)).toBe(false);
    const ws = sockets.instances[0];
    ws.triggerOpen();
    expect(client.send(signal)).toBe(true);
    expect(ws.sent).toEqual([JSON.stringify(signal)]);
    ws.triggerUnexpectedClose();
    expect(client.send(signal)).toBe(false);
  });

  it("isOpen reflects the underlying socket readyState", () => {
    client.connect();
    expect(client.isOpen()).toBe(false);
    sockets.instances[0].triggerOpen();
    expect(client.isOpen()).toBe(true);
  });
});

describe("SignalingClient reconnect", () => {
  it("automatically reconnects after an unexpected close", () => {
    connected().triggerUnexpectedClose();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sockets.instances).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(sockets.instances).toHaveLength(2);
  });

  it("backs off with jitter while the server is down", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    client.connect();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      const count = sockets.instances.length;
      sockets.instances[count - 1].triggerUnexpectedClose();
      let waited = 0;
      while (sockets.instances.length === count) {
        vi.advanceTimersByTime(100);
        waited += 100;
      }
      delays.push(waited);
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 5000, 5000]);
    vi.mocked(Math.random).mockRestore();
  });

  it("does not reconnect after an intentional close", () => {
    connected();
    client.close();
    vi.advanceTimersByTime(60_000);
    client.reconnectNow();
    expect(sockets.instances).toHaveLength(1);
  });

  it("reconnectNow opens a socket at once, and only one", () => {
    connected().triggerUnexpectedClose();
    client.reconnectNow();
    client.reconnectNow();
    client.connect();
    expect(sockets.instances).toHaveLength(2);
    vi.advanceTimersByTime(5000);
    expect(sockets.instances).toHaveLength(2);
  });

  it("abandons a socket that never finishes connecting", () => {
    client.connect();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS + 1000);
    expect(sockets.instances).toHaveLength(2);
    expect(sockets.live).toHaveLength(1);
  });
});

describe("SignalingClient heartbeat", () => {
  it("replaces a half-open socket that stopped answering", () => {
    const ws = connected();
    vi.advanceTimersByTime(PING_INTERVAL_MS);
    expect(ws.sent).toEqual(["ping"]);
    ws.onmessage?.({ data: "pong" });
    vi.advanceTimersByTime(PING_INTERVAL_MS + PONG_TIMEOUT_MS);
    expect(sockets.instances).toHaveLength(2);
    expect(ws.readyState).toBe(sockets.CLOSED);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays connected while pongs arrive", () => {
    const ws = connected();
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(PING_INTERVAL_MS);
      ws.onmessage?.({ data: "pong" });
    }
    expect(ws.sent).toHaveLength(20);
    expect(sockets.instances).toHaveLength(1);
  });

  it("tolerates an older server that never answers", () => {
    connected();
    vi.advanceTimersByTime(10 * PING_INTERVAL_MS);
    client.reconnectNow();
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS);
    expect(sockets.instances).toHaveLength(1);
  });

  it("reconnectNow probes an open socket and keeps it only if it answers", () => {
    const ws = connected();
    client.reconnectNow();
    ws.onmessage?.({ data: "pong" });
    client.reconnectNow();
    ws.onmessage?.({ data: "pong" });
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS);
    expect(sockets.instances).toHaveLength(1);

    client.reconnectNow();
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS - 1000);
    client.reconnectNow();
    vi.advanceTimersByTime(1000);
    expect(sockets.instances).toHaveLength(2);
  });

  it("asks again instead of giving up when its own timer was frozen", () => {
    const ws = connected();
    client.reconnectNow();
    ws.onmessage?.({ data: "pong" });
    client.reconnectNow();
    vi.setSystemTime(Date.now() + 600_000);
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS);
    expect(sockets.instances).toHaveLength(1);
    expect(ws.sent).toHaveLength(3);
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS);
    expect(sockets.instances).toHaveLength(2);
  });
});

describe("SignalingClient rename", () => {
  it("hands over to a socket with the new name without appearing offline", () => {
    const old = connected();
    client.setDeviceName("Desk");
    const next = sockets.instances[1];
    expect(next.url).toContain("peerId=peer-1&deviceName=Desk");
    expect(client.send(signal)).toBe(true);
    // The server closes the replaced socket, possibly before the new one opens.
    old.triggerUnexpectedClose();
    next.triggerOpen();
    expect(client.isOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpen).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000);
    expect(sockets.instances).toHaveLength(2);
  });

  it("ignores events from the replaced socket", () => {
    const old = connected();
    const { onclose, onmessage } = old;
    const onMessage = vi.fn();
    client.onMessage = onMessage;
    client.setDeviceName("Desk");
    sockets.instances[1].triggerOpen();
    expect(old.readyState).toBe(sockets.CLOSED);
    onclose?.();
    onmessage?.({ data: '{"type":"peers","peers":[]}' });
    expect(client.isOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("uses the latest name when renamed twice or while offline", () => {
    connected();
    client.setDeviceName("One");
    client.setDeviceName("Two");
    expect(sockets.live).toHaveLength(2);
    sockets.instances[2].triggerOpen();
    expect(sockets.live).toHaveLength(1);
    expect(sockets.live[0].url).toContain("deviceName=Two");
  });
});
