import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicAddresses } from "../src/lib/addresses";
import type { ClientMessage, ServerMessage, SignalPayload } from "../src/lib/protocol";

interface FakeClient {
  room: Record<string, string> | undefined;
  open: boolean;
  closed: boolean;
  sent: ClientMessage[];
  onOpen: () => void;
  onClose: () => void;
  onMessage: (message: ServerMessage) => void;
}
const clients = vi.hoisted(() => [] as FakeClient[]);

vi.mock("../src/lib/signaling", () => ({
  SignalingClient: class {
    open = false;
    closed = false;
    sent: ClientMessage[] = [];
    room;
    onOpen = () => {};
    onClose = () => {};
    onMessage = () => {};
    setDeviceName = vi.fn();
    reconnectNow = vi.fn();
    constructor(_url: string, _id: string, _name: string, options: { room?: Record<string, string> }) {
      this.room = options.room;
      clients.push(this as unknown as FakeClient);
    }
    connect() {}
    isOpen() {
      return this.open;
    }
    send(message: ClientMessage) {
      if (this.open) this.sent.push(message);
      return this.open;
    }
    close() {
      this.open = false;
      this.closed = true;
    }
  },
}));

import { LOOKUP_RETRY_DELAYS_MS, Rooms } from "../src/lib/rooms";

const BOTH = { v4: "203.0.113.5", v6: "2001:db8::1" };
const otter = { id: "p1", name: "Otter" };
const lynx = { id: "p2", name: "Lynx" };
const offer: SignalPayload = { kind: "offer", sdp: "x", session: "s1" };

let addresses: PublicAddresses;
let findAddresses: ReturnType<typeof vi.fn>;
let received: ServerMessage[];
let linked: string[][];
let rooms: Rooms;

const live = (key?: string) => clients.find((c) => !c.closed && (key ? key in (c.room ?? {}) : !c.room))!;
const network = () => live();
const dual = () => live("v4");
const link = () => live("link");
const last = () => received.at(-1);

async function open(client: FakeClient, ...peers: { id: string; name: string }[]) {
  client.open = true;
  client.onOpen();
  client.onMessage({ type: "peers", peers });
  await Promise.resolve();
  await Promise.resolve();
}
function drop(client: FakeClient) {
  client.open = false;
  client.onClose();
}

afterEach(() => {
  rooms.close();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers();
  clients.length = 0;
  received = [];
  linked = [];
  addresses = BOTH;
  findAddresses = vi.fn(async () => addresses);
  rooms = new Rooms("wss://x/room", "me", "Me", { token: "t" }, findAddresses as unknown as () => Promise<PublicAddresses>);
  rooms.onMessage = (message) => received.push(message);
  rooms.onLinkedPeers = (ids) => linked.push(ids);
});

describe("Rooms", () => {
  it("joins the shared room once both addresses are known", async () => {
    rooms.connect();
    expect(clients).toHaveLength(1);
    await open(network());
    expect(dual().room).toEqual(BOTH);
  });

  it("stays in the network room with only one kind of address", async () => {
    addresses = { v4: BOTH.v4 };
    rooms.connect();
    await open(network());
    await vi.advanceTimersByTimeAsync(600_000);
    expect(findAddresses).toHaveBeenCalledTimes(1 + LOOKUP_RETRY_DELAYS_MS.length);
    expect(clients).toHaveLength(1);
  });

  it("looks again when one kind of address may have been missed", async () => {
    addresses = { v4: BOTH.v4 };
    rooms.connect();
    await open(network());
    addresses = BOTH;
    await vi.advanceTimersByTimeAsync(LOOKUP_RETRY_DELAYS_MS[0]);
    expect(dual().room).toEqual(BOTH);
  });

  it("looks addresses up again after losing the connection, not after a rename", async () => {
    rooms.connect();
    await open(network());
    await open(network());
    expect(findAddresses).toHaveBeenCalledTimes(1);

    const before = dual();
    drop(network());
    await open(network());
    expect(findAddresses).toHaveBeenCalledTimes(2);
    expect(dual()).toBe(before);

    addresses = { ...BOTH, v4: "198.51.100.7" };
    drop(network());
    await open(network());
    expect(before.closed).toBe(true);
    expect(dual().room).toEqual(addresses);
  });

  it("keeps the shared room when a lookup finds nothing", async () => {
    rooms.connect();
    await open(network());
    addresses = {};
    drop(network());
    await open(network());
    expect(dual()).toBeDefined();
  });

  it("shows a device once, until it has left every room", async () => {
    rooms.connect();
    await open(network(), otter);
    await open(dual(), otter, lynx);
    expect(last()).toEqual({ type: "peers", peers: [otter, lynx] });

    received = [];
    network().onMessage({ type: "peer-left", peerId: "p1" });
    expect(received).toEqual([]);
    dual().onMessage({ type: "peer-left", peerId: "p1" });
    expect(received).toEqual([{ type: "peer-left", peerId: "p1" }]);
  });

  it("does not drop devices of other rooms when one room lists its own again", async () => {
    rooms.connect();
    await open(network(), otter);
    await open(dual(), lynx);
    network().onMessage({ type: "peers", peers: [] });
    expect(last()).toEqual({ type: "peers", peers: [lynx] });
  });

  it("signals through every open room the target is in", async () => {
    rooms.connect();
    await open(network(), otter);
    await open(dual(), otter, lynx);
    const message: ClientMessage = { type: "signal", target: "p1", data: offer };
    expect(rooms.send(message)).toBe(true);
    expect(network().sent).toEqual([message]);
    expect(dual().sent).toEqual([message]);

    drop(network());
    expect(rooms.send(message)).toBe(true);
    expect(dual().sent).toHaveLength(2);
    drop(dual());
    expect(rooms.send(message)).toBe(false);
    expect(rooms.isOpen()).toBe(false);
  });

  it("passes on one copy of a signal, but deliberate repeats too", async () => {
    rooms.connect();
    await open(network(), otter);
    await open(dual(), otter);
    received = [];
    const signal: ServerMessage = { type: "signal", from: "p1", data: offer };
    network().onMessage(signal);
    dual().onMessage(signal);
    expect(received).toHaveLength(1);
    network().onMessage(signal);
    dual().onMessage(signal);
    expect(received).toHaveLength(2);
  });

  it("joins, reports and leaves a linked room", async () => {
    rooms.setLinkCode("ABCD2345");
    rooms.connect();
    await open(network(), otter);
    await open(link(), otter, lynx);
    expect(linked.at(-1)).toEqual(["p1", "p2"]);

    received = [];
    const old = link();
    rooms.setLinkCode(null);
    expect(old.closed).toBe(true);
    expect(linked.at(-1)).toEqual([]);
    expect(received).toEqual([{ type: "peer-left", peerId: "p2" }]);

    rooms.setLinkCode("WXYZ6789");
    expect(link().room).toEqual({ link: "WXYZ6789" });
  });

  it("closes everything, and ignores a lookup that finishes later", async () => {
    rooms.setLinkCode("ABCD2345");
    rooms.connect();
    network().open = true;
    network().onOpen();
    rooms.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(clients.every((c) => c.closed)).toBe(true);
    expect(clients).toHaveLength(2);
  });
});
