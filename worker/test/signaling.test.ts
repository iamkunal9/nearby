import { afterEach, describe, expect, it, vi } from "vitest";
import { SELF, env, runInDurableObject } from "cloudflare:test";
import type { Room } from "../src/room";
import type { ServerMessage } from "../src/protocol";

// Each test uses its own IP, and so its own room.
let nextRoom = 1;
const newRoom = () => `198.51.100.${nextRoom++}`;

type Params = Record<string, string>;

function connect(ip: string, params: Params): Promise<Response> {
  return SELF.fetch(`https://example.com/room?${new URLSearchParams(params)}`, {
    headers: { Upgrade: "websocket", "CF-Connecting-IP": ip },
  });
}

class Client {
  received: ServerMessage[] = [];
  raw: string[] = [];
  closed: { code: number; reason: string } | null = null;

  constructor(public ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const text = event.data as string;
      this.raw.push(text);
      if (text !== "pong") this.received.push(JSON.parse(text));
    });
    ws.addEventListener("close", ({ code, reason }) => {
      this.closed = { code, reason };
    });
    ws.accept();
  }

  // The server handles one socket's frames in order, so once the pong is back,
  // everything sent before it was handled too.
  async settle(): Promise<void> {
    const pongs = this.raw.filter((text) => text === "pong").length;
    this.ws.send("ping");
    await vi.waitFor(() =>
      expect(this.raw.filter((text) => text === "pong").length).toBeGreaterThan(pongs)
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  get peers() {
    const list = this.received.find((message) => message.type === "peers");
    return list?.type === "peers" ? list.peers : undefined;
  }

  ofType<T extends ServerMessage["type"]>(type: T) {
    return this.received.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }
}

async function join(ip: string, params: Params): Promise<Client> {
  const res = await connect(ip, params);
  expect(res.status).toBe(101);
  const client = new Client(res.webSocket!);
  await vi.waitFor(() => expect(client.peers).toBeDefined());
  return client;
}

function inRoom<T>(ip: string, run: (state: DurableObjectState) => T | Promise<T>): Promise<T> {
  const stub = env.ROOM.get(env.ROOM.idFromName(ip));
  return runInDurableObject(stub, (_instance, state) => run(state));
}

const offer = { kind: "offer", sdp: "v=0", session: "s1" };

afterEach(() => {
  vi.useRealTimers();
});

describe("joining", () => {
  it("introduces peers to each other with their device type", async () => {
    const ip = newRoom();
    const a = await join(ip, { peerId: "a", deviceName: "A", deviceType: "phone", token: "ta" });
    const b = await join(ip, { peerId: "b", deviceName: "B", deviceType: "toaster", token: "tb" });
    await a.settle();
    expect(b.peers).toEqual([{ id: "a", name: "A", deviceType: "phone" }]);
    expect(a.ofType("peer-joined")).toEqual([
      { type: "peer-joined", peer: { id: "b", name: "B" } },
    ]);
    expect([...a.raw, ...b.raw].join()).not.toMatch(/token|"t[ab]"/);
  });

  it("rejects an invalid peerId or token", async () => {
    const ip = newRoom();
    expect((await connect(ip, { peerId: "x".repeat(65) })).status).toBe(400);
    expect((await connect(ip, { peerId: "a b" })).status).toBe(400);
    expect((await connect(ip, { peerId: "a", token: "" })).status).toBe(400);
    expect((await connect(ip, { peerId: "a", token: "x".repeat(129) })).status).toBe(400);
    expect(await inRoom(ip, (state) => state.getWebSockets().length)).toBe(0);
  });

  it.each([
    ["  Kunal\u0000's\n Mac\u202e ", "Kunal's Mac"],
    [" \t ", "Unknown device"],
    ["n".repeat(20_000), "n".repeat(40)],
    ["x" + "\u{1F600}".repeat(60), "x" + "\u{1F600}".repeat(39)],
  ])("cleans the device name (case %#)", async (deviceName, expected) => {
    const ip = newRoom();
    await join(ip, { peerId: "a", deviceName });
    const b = await join(ip, { peerId: "b" });
    expect(b.peers).toEqual([{ id: "a", name: expected }]);
  });

  it("ignores sockets that have no attachment", async () => {
    const ip = newRoom();
    const a = await join(ip, { peerId: "a", deviceName: "A" });
    await inRoom(ip, (state) => {
      state.acceptWebSocket(new WebSocketPair()[1], ["broken"]);
    });
    const b = await join(ip, { peerId: "b", deviceName: "B" });
    expect(b.peers).toEqual([{ id: "a", name: "A" }]);
    await a.settle();
    expect(a.ofType("peer-joined")).toHaveLength(1);
  });
});

describe("reconnecting with the same peerId", () => {
  it("replaces the old socket without a peer-left", async () => {
    const ip = newRoom();
    const watcher = await join(ip, { peerId: "w" });
    const first = await join(ip, { peerId: "a", deviceName: "Old", token: "t" });
    const second = await join(ip, { peerId: "a", deviceName: "New", token: "t" });

    await vi.waitFor(() => expect(first.closed?.code).toBe(4001));
    first.ws.close();
    await watcher.settle();
    expect(second.peers?.map((peer) => peer.id)).toEqual(["w"]);
    expect(watcher.ofType("peer-joined").map(({ peer }) => peer.name)).toEqual(["Old", "New"]);
    expect(watcher.ofType("peer-left")).toEqual([]);

    const newcomer = await join(ip, { peerId: "n" });
    expect(newcomer.peers?.filter((peer) => peer.id === "a")).toEqual([{ id: "a", name: "New" }]);

    second.ws.close(1000, "bye");
    await vi.waitFor(() =>
      expect(watcher.ofType("peer-left")).toEqual([{ type: "peer-left", peerId: "a" }])
    );
  });

  it("replaces when neither socket has a token", async () => {
    const ip = newRoom();
    const first = await join(ip, { peerId: "a" });
    await join(ip, { peerId: "a" });
    await vi.waitFor(() => expect(first.closed?.code).toBe(4001));
  });

  it("refuses a different or missing token and leaves the live socket alone", async () => {
    const ip = newRoom();
    const watcher = await join(ip, { peerId: "w" });
    const first = await join(ip, { peerId: "a", token: "t" });
    expect((await connect(ip, { peerId: "a", token: "other" })).status).toBe(409);
    expect((await connect(ip, { peerId: "a" })).status).toBe(409);
    await first.settle();
    await watcher.settle();
    expect(first.closed).toBeNull();
    expect(watcher.ofType("peer-joined")).toHaveLength(1);
  });

  it("frees the peerId once its socket has closed", async () => {
    const ip = newRoom();
    const watcher = await join(ip, { peerId: "w" });
    const first = await join(ip, { peerId: "a", token: "t" });
    first.ws.close();
    await vi.waitFor(() => expect(watcher.ofType("peer-left")).toHaveLength(1));
    await join(ip, { peerId: "a", token: "other" });
  });
});

describe("ids derived from a token", () => {
  // SHA-256 of "abc". Must match derivePeerId in web/src/lib/identity.ts.
  const peerId = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  it("lets the owner join", async () => {
    await join(newRoom(), { peerId, token: "abc" });
  });

  it("cannot be taken over while the owner is away", async () => {
    const ip = newRoom();
    const watcher = await join(ip, { peerId: "w" });
    const owner = await join(ip, { peerId, token: "abc" });
    owner.ws.close();
    await vi.waitFor(() => expect(watcher.ofType("peer-left")).toHaveLength(1));
    expect((await connect(ip, { peerId, token: "other" })).status).toBe(403);
    expect((await connect(ip, { peerId })).status).toBe(403);
    await join(ip, { peerId, token: "abc" });
  });
});

describe("signaling", () => {
  it("relays a signal, including fields it does not know, to the target only", async () => {
    const ip = newRoom();
    const a = await join(ip, { peerId: "a" });
    const b = await join(ip, { peerId: "b" });
    const c = await join(ip, { peerId: "c" });
    const signals = [
      { ...offer, extra: { nested: [1] } },
      { kind: "answer", sdp: "v=0", session: "s1" },
      { kind: "ice-candidate", candidate: { candidate: "", sdpMid: "0" }, session: "s1" },
    ];
    for (const data of signals) a.ws.send(JSON.stringify({ type: "signal", target: "b", data }));
    await vi.waitFor(() => expect(b.ofType("signal")).toHaveLength(3));
    expect(b.ofType("signal")).toEqual(
      signals.map((data) => ({ type: "signal", from: "a", data }))
    );
    await c.settle();
    expect(c.ofType("signal")).toEqual([]);
  });

  it("drops malformed and oversized messages without relaying or failing", async () => {
    const ip = newRoom();
    const a = await join(ip, { peerId: "a" });
    const b = await join(ip, { peerId: "b" });
    const signal = (data: unknown, target: unknown = "b") =>
      JSON.stringify({ type: "signal", target, data });
    const bad = [
      "null",
      "[]",
      "1",
      "{",
      JSON.stringify({ type: "signal", data: offer }),
      signal(offer, null),
      signal(offer, ["b"]),
      signal(offer, ""),
      signal(null),
      signal([]),
      signal({ ...offer, kind: "other" }),
      signal({ ...offer, session: undefined }),
      signal({ ...offer, sdp: 1 }),
      signal({ kind: "ice-candidate", candidate: null, session: "s" }),
      signal({ kind: "ice-candidate", candidate: "x", session: "s" }),
      signal({ ...offer, sdp: "x".repeat(64 * 1024) }),
      // Under the limit in UTF-16 units, over it in bytes.
      signal({ ...offer, sdp: "\u20ac".repeat(30_000) }),
    ];
    // Called directly, because an exception in the handler is not visible to a client.
    const stub = env.ROOM.get(env.ROOM.idFromName(ip));
    await runInDurableObject(stub, async (instance: Room, state) => {
      const [ws] = state.getWebSockets("a");
      for (const message of bad) await instance.webSocketMessage(ws, message);
    });

    a.ws.send(signal(offer));
    await vi.waitFor(() => expect(b.ofType("signal").length).toBeGreaterThan(0));
    expect(b.ofType("signal")).toEqual([{ type: "signal", from: "a", data: offer }]);
    expect(a.ofType("signal")).toEqual([]);
  });
});

describe("failures and closing", () => {
  it("keeps broadcasting and joining when one socket cannot be sent to", async () => {
    const ip = newRoom();
    const a = await join(ip, { peerId: "a" });
    const broken = await join(ip, { peerId: "broken" });
    const c = await join(ip, { peerId: "c" });
    await inRoom(ip, (state) => {
      state.getWebSockets("broken")[0].send = () => {
        throw new Error("broken pipe");
      };
    });
    await join(ip, { peerId: "d" });
    for (const client of [a, c]) {
      await vi.waitFor(() =>
        expect(client.ofType("peer-joined").map(({ peer }) => peer.id)).toContain("d")
      );
    }
    expect(broken.ofType("peer-joined").map(({ peer }) => peer.id)).not.toContain("d");
  });

  it("completes the close handshake with the client's code", async () => {
    const ip = newRoom();
    const a = await join(ip, { peerId: "a" });
    a.ws.close(4123, "done");
    await vi.waitFor(() => expect(a.closed).toEqual({ code: 4123, reason: "done" }));
  });

  it("completes the close handshake when the client gives no code", async () => {
    const ip = newRoom();
    const a = await join(ip, { peerId: "a" });
    a.ws.close();
    await vi.waitFor(() => expect(a.closed).not.toBeNull());
    expect(a.closed?.code).not.toBe(1006);
  });
});

describe("heartbeat", () => {
  const advance = (ms: number) =>
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });

  it("answers ping with pong", async () => {
    const a = await join(newRoom(), { peerId: "a" });
    await a.settle();
    expect(a.raw).toContain("pong");
  });

  it("evicts sockets that stopped pinging, or never started, when someone joins", async () => {
    const ip = newRoom();
    const watcher = await join(ip, { peerId: "old-client" });
    const pinged = await join(ip, { peerId: "pinged", token: "t" });
    await pinged.settle();
    const silent = await join(ip, { peerId: "silent", token: "t" });

    advance(151_000);
    const newcomer = await join(ip, { peerId: "n", token: "t" });
    // The old client has no token and never pinged, so it must survive.
    expect(newcomer.peers?.map((peer) => peer.id)).toEqual(["old-client"]);
    await vi.waitFor(() => {
      expect(pinged.closed?.code).toBe(4002);
      expect(silent.closed?.code).toBe(4002);
      expect(watcher.ofType("peer-left").map((m) => m.peerId).sort()).toEqual(["pinged", "silent"]);
    });
  });

  it("keeps sockets that are only throttled or have not pinged yet", async () => {
    const ip = newRoom();
    const pinged = await join(ip, { peerId: "pinged", token: "t" });
    await pinged.settle();
    await join(ip, { peerId: "fresh", token: "t" });
    advance(120_000);
    const newcomer = await join(ip, { peerId: "n", token: "t" });
    expect(newcomer.peers?.map((peer) => peer.id).sort()).toEqual(["fresh", "pinged"]);
  });

  it("lets a peer take over from its own ghost without a peer-left", async () => {
    const ip = newRoom();
    const watcher = await join(ip, { peerId: "w" });
    await join(ip, { peerId: "a", token: "t" });
    advance(151_000);
    await join(ip, { peerId: "a", token: "other" });
    await vi.waitFor(() => expect(watcher.ofType("peer-joined")).toHaveLength(2));
    expect(watcher.ofType("peer-left")).toEqual([]);
  });
});
