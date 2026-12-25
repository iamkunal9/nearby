// @vitest-environment node
// jsdom's Blob cannot be read back, Node's can.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeerInfo, SignalPayload } from "../src/lib/protocol";
import { RELEASE_DELAY_MS } from "../src/lib/fileSink";
import {
  ANSWER_TIMEOUT_MS,
  createTransferManager,
  DISK_TIMEOUT_MS,
  HELLO_TIMEOUT_MS,
  HUNG_UP_WINDOW_MS,
  MAX_UNCONFIRMED_BYTES,
  PARTIAL_KEPT_MS,
  RESUME_WINDOW_MS,
  STALL_TIMEOUT_MS,
} from "../src/lib/transfers";
import type { IncomingOffer, ReceivedFile, ReceivedText, Transfer, TransferManager } from "../src/lib/transferTypes";
import { BUFFERED_AMOUNT_HIGH, CONNECT_TIMEOUT_MS, DISCONNECT_GRACE_MS } from "../src/lib/webrtc";
import { CHUNK_SIZE, encodeChunk, MAX_TEXT_BYTES } from "../src/lib/wire";
import { FakeDisk } from "./fakeDisk";
import { FakeDataChannel, FakePeerConnection } from "./fakeRtc";

declare function setImmediate(callback: () => void): unknown;

class Device {
  manager!: TransferManager;
  transfers = new Map<string, Transfer>();
  history: Transfer[] = [];
  offers: IncomingOffer[] = [];
  closedOffers: string[] = [];
  files: ReceivedFile[] = [];
  texts: ReceivedText[] = [];
  signals: SignalPayload[] = [];
  online = true;
  autoAccept = true;
  /** Without one, files go wherever the real storage puts them: here, memory. */
  disk: FakeDisk | null = null;
  info: PeerInfo;
  /** Return true to keep a signal from being delivered. */
  intercept: (data: SignalPayload) => boolean = () => false;

  constructor(readonly id: string) {
    this.info = { id, name: `Device ${id}` };
    this.start();
  }

  start(): void {
    this.manager = createTransferManager(
      {
        myPeerId: this.id,
        sendSignal: (target, data) => {
          if (!this.online) return false;
          this.signals.push(data);
          if (!this.intercept(data)) this.deliver(target, data);
          return true;
        },
        peerName: (id) => `Device ${id}`,
        onTransfer: (transfer) => {
          this.transfers.set(transfer.id, transfer);
          this.history.push(transfer);
        },
        onOffer: (offer) => {
          this.offers.push(offer);
          if (this.autoAccept) this.manager.acceptOffer(offer.batchId);
        },
        onOfferClosed: (batchId) => this.closedOffers.push(batchId),
        onFile: (file) => this.files.push(file),
        onText: (text) => {
          this.texts.push(text);
          return true;
        },
      },
      this.disk?.open
    );
  }

  /** Starts over with a disk under the test's control. */
  useDisk(): FakeDisk {
    this.manager.dispose();
    this.disk = new FakeDisk();
    this.start();
    return this.disk;
  }

  deliver(target: string, data: SignalPayload): void {
    setImmediate(() => devices.get(target)?.manager.handleSignal(this.id, structuredClone(data)));
  }

  all(direction: Transfer["direction"], kind: Transfer["kind"] = "file"): Transfer[] {
    return [...this.transfers.values()].filter((t) => t.direction === direction && t.kind === kind);
  }
  statuses(direction: Transfer["direction"]): string[] {
    return this.all(direction).map((t) => t.status);
  }
  get pc(): FakePeerConnection {
    return FakePeerConnection.open.find((pc) => this.signals.some((s) => "sdp" in s && s.sdp.split(" ")[0] === `pc:${pc.index}`))!;
  }
}

const devices = new Map<string, Device>();
let a: Device;
let b: Device;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  FakePeerConnection.reset();
  vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
  a = new Device("a");
  b = new Device("b");
  devices.clear();
  devices.set("a", a).set("b", b);
});

afterEach(async () => {
  a.manager.dispose();
  b.manager.dispose();
  await idle();
  expect(FakePeerConnection.open).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

async function idle(turns = 60): Promise<void> {
  for (let i = 0; i < turns; i++) await turn();
}

async function until(condition: () => boolean, what = "condition"): Promise<void> {
  for (let i = 0; i < 20_000; i++) {
    if (condition()) return;
    await turn();
  }
  throw new Error(`timed out waiting for ${what}`);
}

function bytes(size: number, seed: number): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(size);
  let x = seed + 1;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    data[i] = x >> 16;
  }
  return data;
}

const file = (name: string, size: number, seed = size) => new File([bytes(size, seed)], name, { type: "image/png" });

async function expectContent(received: ReceivedFile, original: File): Promise<void> {
  expect(received.blob!.size).toBe(original.size);
  const actual = new Uint8Array(await received.blob!.arrayBuffer());
  const expected = new Uint8Array(await original.arrayBuffer());
  expect(actual.findIndex((byte, i) => byte !== expected[i])).toBe(-1);
}

/** Starts a transfer from a to b and returns once bytes are flowing. */
async function midFile(size = 20_000_000): Promise<{ sent: Transfer; received: Transfer }> {
  a.manager.sendFiles(b.info, [file("big.bin", size)]);
  await until(() => b.all("receive")[0]?.status === "transferring");
  return { sent: a.all("send")[0], received: b.all("receive")[0] };
}

describe("sending files", () => {
  it("keeps overlapping sends byte-exact and in order over one connection", async () => {
    const files = [file("one.bin", 3_000_000, 1), file("two.bin", 2_000_000, 2), file("three.bin", 70_000, 3)];
    a.manager.sendFiles(b.info, [files[0]]);
    a.manager.sendFiles(b.info, [files[1], files[2]]);
    await until(() => a.statuses("send").every((s) => s === "complete"));
    expect(b.files.map((f) => f.name)).toEqual(["one.bin", "two.bin", "three.bin"]);
    for (const [i, received] of b.files.entries()) await expectContent(received, files[i]);
    expect(b.offers).toHaveLength(2);
    expect(b.files[0].blob!.type).toBe("image/png");
    expect(FakePeerConnection.all).toHaveLength(2);
  });

  it("sends in both directions at once", async () => {
    const one = file("a.bin", 5_000_000, 1);
    const two = file("b.bin", 5_000_000, 2);
    a.manager.sendFiles(b.info, [one]);
    b.manager.sendFiles(a.info, [two]);
    await until(() => a.files.length === 1 && b.files.length === 1);
    await expectContent(b.files[0], one);
    await expectContent(a.files[0], two);
    await until(() => a.statuses("send")[0] === "complete" && b.statuses("send")[0] === "complete");
  });

  it("completes a zero-byte file and several in one batch", async () => {
    a.manager.sendFiles(b.info, [file("empty", 0), file("x", 10), file("empty2", 0)]);
    await until(() => a.statuses("send").join() === "complete,complete,complete");
    expect(b.files.map((f) => f.blob!.size)).toEqual([0, 10, 0]);
    expect(b.offers).toHaveLength(1);
  });

  it("offers hundreds of files with awkward names once", async () => {
    const files = Array.from({ length: 300 }, (_, i) => file(`${"\u0001\u4e16".repeat(120)}${i}.txt`, 1));
    a.manager.sendFiles(b.info, files);
    await until(() => b.files.length === 300);
    expect(b.offers).toHaveLength(1);
  });

  it("never buffers much more than the high-water mark", async () => {
    a.manager.sendFiles(b.info, [file("big.bin", 20_000_000)]);
    await until(() => b.files.length === 1);
    const channel = a.pc.channel!;
    expect(channel.maxBufferedSeen).toBeGreaterThan(BUFFERED_AMOUNT_HIGH);
    expect(channel.maxBufferedSeen).toBeLessThan(BUFFERED_AMOUNT_HIGH + 2 * CHUNK_SIZE);
  });

  it("moves no bytes before accept, and reports decline", async () => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("x.bin", 50_000)]);
    await until(() => b.offers.length === 1);
    await idle();
    expect(a.statuses("send")).toEqual(["waiting"]);
    expect(a.pc.channel!.maxBufferedSeen).toBeLessThan(1000);
    b.manager.declineOffer(b.offers[0].batchId);
    await until(() => a.statuses("send")[0] === "declined");
    expect(b.files).toEqual([]);

    b.autoAccept = true;
    a.manager.retry(a.all("send")[0].id);
    await until(() => a.statuses("send")[0] === "complete");
    expect(a.all("send")).toHaveLength(1);
  });

  it("is complete only once the receiver confirmed", async () => {
    a.manager.sendFiles(b.info, [file("x.bin", 2_000_000)]);
    await until(() => b.statuses("receive")[0] === "transferring");
    b.pc.channel!.frozen = true;
    await until(() => b.files.length === 1);
    await idle();
    expect(a.statuses("send")).toEqual(["transferring"]);
    b.pc.channel!.thaw();
    await until(() => a.statuses("send")[0] === "complete");
  });

  it("reports unreadable files without stopping the queue", async () => {
    const folder = file("folder", 4096);
    folder.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("NotFoundError")) }) as unknown as Blob;
    const changed = file("changed", 3_000_000);
    const realSlice = changed.slice.bind(changed);
    changed.slice = (start, end) => {
      if (start! > 0) throw new Error("NotReadableError");
      return realSlice(start, end);
    };
    a.manager.sendFiles(b.info, [folder, changed, file("good", 5)]);
    a.manager.sendFiles(b.info, [file("next", 6)]);
    await until(() => b.files.length === 2);
    await idle();
    expect(a.all("send").map((t) => t.reason ?? t.status)).toEqual(["unreadable", "unreadable", "complete", "complete"]);
    expect(b.offers[0].files.map((f) => f.name)).toEqual(["changed", "good"]);
    expect(b.all("receive")[0]).toMatchObject({ status: "failed", reason: "unreadable" });
  });

  it("asks once when several files of a batch are retried together", async () => {
    a.online = false;
    a.manager.sendFiles(b.info, [file("1", 1), file("2", 2), file("3", 3)]);
    await until(() => a.statuses("send").every((s) => s === "failed"));
    expect(a.all("send")[0].reason).toBe("offline");
    a.online = true;
    for (const t of a.all("send")) a.manager.retry(t.id);
    await until(() => b.files.length === 3);
    expect(b.offers).toHaveLength(1);
  });
});

describe("notes", () => {
  it("delivers a note far above the message size limit", async () => {
    const note = "\u0000\u{1f600}\"é".repeat(80_000);
    expect(await settled(a.manager.sendText(b.info, note))).toBe(true);
    expect(b.texts[0].content === note).toBe(true);
  });

  it("refuses a note above the cap", async () => {
    expect(await a.manager.sendText(b.info, "é".repeat(MAX_TEXT_BYTES / 2 + 1))).toBe(false);
    expect(a.all("send", "text")[0]).toMatchObject({ status: "failed", reason: "too-large" });
  });

  it("passes an unanswered offer and a running file", async () => {
    b.autoAccept = false;
    const big = file("big.bin", 20_000_000);
    a.manager.sendFiles(b.info, [big]);
    await until(() => b.offers.length === 1);
    expect(await settled(a.manager.sendText(b.info, "first"))).toBe(true);
    b.manager.acceptOffer(b.offers[0].batchId);
    await until(() => b.statuses("receive")[0] === "transferring");
    expect(await settled(a.manager.sendText(b.info, "second".repeat(50_000)))).toBe(true);
    expect(b.files).toHaveLength(0);
    await until(() => b.files.length === 1);
    await expectContent(b.files[0], big);
  });

  it("resolves false when the peer is unreachable", async () => {
    FakePeerConnection.blocked = true;
    const result = a.manager.sendText(b.info, "hi");
    await idle();
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + 1000);
    expect(await result).toBe(false);
  });

  async function settled(promise: Promise<boolean>): Promise<boolean | undefined> {
    let value: boolean | undefined;
    void promise.then((v) => (value = v));
    await until(() => value !== undefined, "note");
    return value;
  }
});

describe("negotiation", () => {
  it("settles simultaneous first offers on one connection", async () => {
    // Hold both offers until both sides have made one.
    const held: (() => void)[] = [];
    for (const device of [a, b]) {
      device.intercept = (data) => {
        if (data.kind !== "offer") return false;
        device.intercept = () => false;
        held.push(() => device.deliver(device === a ? "b" : "a", data));
        return true;
      };
    }
    const one = file("a.bin", 200_000, 1);
    const two = file("b.bin", 200_000, 2);
    a.manager.sendFiles(b.info, [one]);
    b.manager.sendFiles(a.info, [two]);
    await until(() => held.length === 2);
    for (const release of held) release();
    await until(() => a.statuses("send")[0] === "complete" && b.statuses("send")[0] === "complete");
    await expectContent(b.files[0], one);
    await expectContent(a.files[0], two);
    expect(FakePeerConnection.open).toHaveLength(2);
    expect(FakePeerConnection.open[0].remote).toBe(FakePeerConnection.open[1]);
  });

  it("recovers when only the losing side's offer gets through", async () => {
    let lost = 0;
    a.intercept = (data) => data.kind === "offer" && lost++ === 0;
    a.manager.sendFiles(b.info, [file("a.bin", 10)]);
    await until(() => lost === 1);
    b.manager.sendFiles(a.info, [file("b.bin", 10)]);
    await until(() => a.files.length === 1 && b.files.length === 1);
  });

  it("uses candidates that arrive before their description", async () => {
    // Offer and answer overtaken by their own candidates.
    for (const [device, target] of [[a, "b"], [b, "a"]] as const) {
      device.intercept = (data) => {
        if (data.kind === "ice-candidate") return false;
        setImmediate(() => setImmediate(() => setImmediate(() => device.deliver(target, data))));
        return true;
      };
    }
    a.manager.sendFiles(b.info, [file("x", 10)]);
    await until(() => b.files.length === 1);
  });

  it("creates no connection for stray candidates, answers or malformed signals", async () => {
    const send = (data: unknown) => a.manager.handleSignal("b", data as SignalPayload);
    send({ kind: "ice-candidate", session: "s", candidate: { candidate: "x" } });
    send({ kind: "answer", session: "s", sdp: "pc:0" });
    send({ kind: "offer", sdp: "pc:0" });
    send({ kind: "offer", session: "s" });
    send(null);
    await idle();
    expect(FakePeerConnection.all).toHaveLength(0);
    send({ kind: "offer", session: "s", sdp: "garbage" });
    await idle();
    expect(FakePeerConnection.open).toHaveLength(0);
  });

  it("ignores an answer from an earlier attempt", async () => {
    a.manager.sendFiles(b.info, [file("x", 10)]);
    a.manager.handleSignal("b", { kind: "answer", session: "old", sdp: "garbage" });
    await until(() => b.files.length === 1);
  });

  it("replaces its connection when the peer rebuilt after sleeping", async () => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("x", 10)]);
    await until(() => b.offers.length === 1);
    // b comes back under the same id with no memory, and a has not noticed.
    const lost = b.pc;
    lost.channel!.frozen = true;
    b.manager.dispose();
    b.start();
    b.manager.sendFiles(a.info, [file("y", 20)]);
    await until(() => a.files.length === 1);
    expect(a.all("send")[0]).toMatchObject({ status: "failed", reason: "connection-lost" });
    b.autoAccept = true;
    a.manager.retry(a.all("send")[0].id);
    await until(() => a.all("send")[0].status === "complete");
    expect(FakePeerConnection.open).toHaveLength(2);
  });
});

describe("cancelling", () => {
  it("from the sender mid-file, without corrupting the next file", async () => {
    const { sent } = await midFile();
    const next = file("next.bin", 3_000_000);
    a.manager.sendFiles(b.info, [next]);
    a.manager.cancel(sent.id);
    expect(a.transfers.get(sent.id)!.status).toBe("cancelled");
    await until(() => b.files.length === 1);
    expect(b.statuses("receive")).toEqual(["cancelled", "complete"]);
    await expectContent(b.files[0], next);
  });

  it("from the receiver mid-file, continuing with the rest of the batch", async () => {
    const second = file("second.bin", 1_000_000);
    a.manager.sendFiles(b.info, [file("first.bin", 20_000_000), second]);
    await until(() => b.statuses("receive")[0] === "transferring");
    b.manager.cancel(b.all("receive")[0].id);
    await until(() => b.files.length === 1);
    await idle();
    expect(a.statuses("send")).toEqual(["cancelled", "complete"]);
    expect(b.statuses("receive")).toEqual(["cancelled", "complete"]);
    await expectContent(b.files[0], second);
  });

  it("cancelled then retried at once starts over cleanly", async () => {
    const { sent } = await midFile(5_000_000);
    a.manager.cancel(sent.id);
    a.manager.retry(sent.id);
    await until(() => a.transfers.get(sent.id)!.status === "complete");
    expect(b.files).toHaveLength(1);
    expect(b.files[0].blob!.size).toBe(5_000_000);
  });

  it("closes the offer once every file in it is withdrawn", async () => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("1", 1), file("2", 2)]);
    await until(() => b.offers.length === 1);
    a.manager.cancel(a.all("send")[0].id);
    await idle();
    expect(b.closedOffers).toEqual([]);
    a.manager.cancel(a.all("send")[1].id);
    await until(() => b.closedOffers.length === 1);
    b.manager.acceptOffer(b.offers[0].batchId);
    expect(b.all("receive")).toEqual([]);
  });

  it("does not confuse the two directions' batches", async () => {
    const back = file("back.bin", 5_000_000, 9);
    b.manager.sendFiles(a.info, [back]);
    const { sent } = await midFile();
    a.manager.cancel(sent.id);
    await until(() => a.files.length === 1);
    await expectContent(a.files[0], back);
    await until(() => b.statuses("send")[0] === "complete");
  });
});

describe("failures", () => {
  it("fails both sides when the connection stays dead, then a retry succeeds", async () => {
    const { sent } = await midFile();
    a.online = b.online = false;
    a.pc.setState("failed");
    await until(() => b.statuses("receive")[0] === "reconnecting");
    expect(a.statuses("send")).toEqual(["reconnecting"]);
    await vi.advanceTimersByTimeAsync(RESUME_WINDOW_MS - 3000);
    expect([...a.statuses("send"), ...b.statuses("receive")]).toEqual(["reconnecting", "reconnecting"]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(a.transfers.get(sent.id)).toMatchObject({ status: "failed", reason: "connection-lost" });
    expect(b.all("receive")[0]).toMatchObject({ status: "failed", reason: "connection-lost" });
    a.online = b.online = true;
    a.manager.retry(sent.id);
    await until(() => a.transfers.get(sent.id)!.status === "complete");
    expect(b.files[0].blob!.size).toBe(20_000_000);
    expect(FakePeerConnection.open).toHaveLength(2);
  });

  it("queued batches carry on over a new connection, after the interrupted one", async () => {
    await midFile();
    a.manager.sendFiles(b.info, [file("next", 10)]);
    a.pc.setState("failed");
    await until(() => b.files.length === 2);
    expect(b.files.map((f) => f.name)).toEqual(["big.bin", "next"]);
  });

  it("survives a short disconnect and replaces the link after a long one", async () => {
    await midFile();
    const channel = a.pc.channel!;
    const { pc } = a;
    channel.frozen = true;
    pc.setState("disconnected");
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS - 2000);
    pc.setState("connected");
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS);
    expect(a.statuses("send")).toEqual(["transferring"]);
    expect(FakePeerConnection.all).toHaveLength(2);
    a.online = false;
    pc.setState("disconnected");
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS + 1000);
    expect(a.statuses("send")).toEqual(["reconnecting"]);
  });

  it("gives up connecting, for everything queued, and can be retried", async () => {
    FakePeerConnection.blocked = true;
    a.manager.sendFiles(b.info, [file("1", 1)]);
    a.manager.sendFiles(b.info, [file("2", 2)]);
    await idle();
    expect(a.statuses("send")).toEqual(["connecting", "queued"]);
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + 1000);
    expect(a.all("send").map((t) => t.reason)).toEqual(["connect-failed", "connect-failed"]);
    expect(FakePeerConnection.open).toHaveLength(0);
    FakePeerConnection.blocked = false;
    a.manager.retry(a.all("send")[0].id);
    await until(() => b.files.length === 1);
  });

  it("stops waiting for an answer and closes the offer", async () => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("1", 1)]);
    await until(() => b.offers.length === 1);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS - 2000);
    expect(a.statuses("send")).toEqual(["waiting"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(a.all("send")[0].reason).toBe("no-answer");
    await until(() => b.closedOffers.length === 1);
  });

  it("detects a stall on both ends", async () => {
    await midFile();
    a.pc.channel!.frozen = b.pc.channel!.frozen = true;
    await idle();
    a.online = b.online = false;
    await vi.advanceTimersByTimeAsync(STALL_TIMEOUT_MS + 2000);
    // A fresh link fixes it. Without one, both sides say what went wrong.
    expect(a.statuses("send")).toEqual(["reconnecting"]);
    expect(b.statuses("receive")).toEqual(["reconnecting"]);
    await vi.advanceTimersByTimeAsync(RESUME_WINDOW_MS + CONNECT_TIMEOUT_MS);
    expect(a.all("send")[0].reason).toBe("stalled");
    expect(b.all("receive")[0].reason).toBe("stalled");
  });

  it("does not mistake its own sleep for a stall", async () => {
    await midFile();
    a.pc.channel!.frozen = b.pc.channel!.frozen = true;
    // The clock jumps while timers stand still, then they fire once.
    vi.setSystemTime(Date.now() + 3_600_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.statuses("send")).toEqual(["transferring"]);
    a.pc.channel!.thaw();
    b.pc.channel!.thaw();
    await until(() => a.statuses("send")[0] === "complete");
  });

  it("withdraws the offer when the sender vanishes", async () => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("1", 1)]);
    await until(() => b.offers.length === 1);
    a.manager.dispose();
    await until(() => b.closedOffers.length === 1);
  });

  it("peerLeft spares a running transfer, then closes the idle link", async () => {
    await midFile();
    a.manager.peerLeft("b");
    b.manager.peerLeft("a");
    await until(() => a.statuses("send")[0] === "complete");
    await idle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakePeerConnection.open).toHaveLength(0);
  });

  it("builds a new link when an idle one turned bad unnoticed", async () => {
    a.manager.sendFiles(b.info, [file("1", 1)]);
    await until(() => a.statuses("send")[0] === "complete");
    a.pc.connectionState = "disconnected";
    a.manager.sendFiles(b.info, [file("2", 2)]);
    await until(() => b.files.length === 2);
    expect(FakePeerConnection.all).toHaveLength(4);
  });
});

/** Cuts the link both ways without either page meaning to. */
function cut(): void {
  for (const pc of FakePeerConnection.open) {
    if (pc.channel) pc.channel.frozen = true;
    pc.setState("failed");
  }
}

/** Lets b's disk take in at least `size` bytes, then stops it there. */
async function writtenUpTo(disk: FakeDisk, size: number): Promise<void> {
  await until(() => disk.written >= size, `${size} bytes on disk`);
}

/** Every status b's or a's transfer went through, without repeats. */
function path(device: Device, id: string): string[] {
  const statuses = device.history.filter((t) => t.id === id).map((t) => t.status);
  return statuses.filter((status, i) => status !== statuses[i - 1]);
}

describe("resuming", () => {
  const SIZE = 12_000_000;

  it.each([0, 1, 3_000_000, 11_000_000])("continues after a loss with %i bytes stored", async (stored) => {
    const disk = b.useDisk();
    const original = file("big.bin", SIZE);
    if (stored === 0) disk.hold();
    a.manager.sendFiles(b.info, [original]);
    await until(() => b.statuses("receive")[0] === "transferring");
    await writtenUpTo(disk, stored);
    cut();
    disk.release();
    expect(a.statuses("send")).toEqual(["reconnecting"]);
    expect(b.statuses("receive")).toEqual(["reconnecting"]);
    await until(() => a.statuses("send")[0] === "complete");

    expect(path(a, a.all("send")[0].id).slice(-4)).toEqual(["transferring", "reconnecting", "transferring", "complete"]);
    expect(path(b, b.all("receive")[0].id).slice(-4)).toEqual(["transferring", "reconnecting", "transferring", "complete"]);
    expect(b.offers).toHaveLength(1);
    expect(b.files).toHaveLength(1);
    await expectContent(b.files[0], original);
    // Nothing was stored twice, so it really continued.
    expect(disk.written).toBe(SIZE);
    const progress = a.history.filter((t) => t.direction === "send").map((t) => t.bytesTransferred);
    expect(progress).toEqual([...progress].sort((x, y) => x - y));
  });

  it("survives losing the link again and again, also while reconnecting", async () => {
    const disk = b.useDisk();
    const files = [file("one.bin", SIZE, 1), file("two.bin", 3_000_000, 2), file("empty", 0)];
    a.manager.sendFiles(b.info, files);
    for (const size of [1_000_000, 5_000_000, 12_500_000, 14_000_000]) {
      await writtenUpTo(disk, size);
      cut();
      // Once more before the new link carries anything.
      const count = FakePeerConnection.all.length;
      await until(() => FakePeerConnection.all.length >= count + 2);
      cut();
      await vi.advanceTimersByTimeAsync(2000);
    }
    await until(() => a.statuses("send").every((s) => s === "complete"));
    expect(b.offers).toHaveLength(1);
    expect(b.files.map((f) => f.name)).toEqual(["one.bin", "two.bin", "empty"]);
    for (const [i, received] of b.files.entries()) await expectContent(received, files[i]);
    expect(disk.written).toBe(SIZE + 3_000_000);
  });

  it.each([2_000_000, 0])("confirms a %i byte file whose final ack was lost, without a duplicate", async (size) => {
    b.useDisk();
    a.manager.sendFiles(b.info, [file("x.bin", size), file("y.bin", 10)]);
    await until(() => b.statuses("receive")[0] === "transferring");
    b.pc.channel!.frozen = true;
    await until(() => b.files.length === 1);
    expect(a.statuses("send")[0]).toBe("transferring");
    cut();
    expect(b.statuses("receive")[0]).toBe("complete");
    await until(() => a.statuses("send").every((s) => s === "complete"));
    expect(b.files.map((f) => f.name)).toEqual(["x.bin", "y.bin"]);
    expect(b.offers).toHaveLength(1);
  });

  it("finishes a file while disconnected and says so afterwards", async () => {
    const disk = b.useDisk();
    a.manager.sendFiles(b.info, [file("x.bin", 1_000_000)]);
    disk.holdFinish = true;
    await writtenUpTo(disk, 1_000_000);
    await idle();
    cut();
    await idle(200);
    expect(b.files).toEqual([]);
    disk.release();
    await until(() => a.statuses("send")[0] === "complete");
    expect(b.files).toHaveLength(1);
    expect(disk.written).toBe(1_000_000);
  });

  it("does not ask twice about an offer that is still open", async () => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("x.bin", 100)]);
    await until(() => b.offers.length === 1);
    cut();
    await until(() => a.statuses("send")[0] === "waiting");
    await idle();
    expect(b.offers).toHaveLength(1);
    expect(b.closedOffers).toEqual([]);
    b.manager.acceptOffer(b.offers[0].batchId);
    await until(() => a.statuses("send")[0] === "complete");
  });

  it.each(["accept", "decline"] as const)("honours an %s given while disconnected", async (answer) => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("x.bin", 100), file("y.bin", 100)]);
    await until(() => b.offers.length === 1);
    a.online = b.online = false;
    cut();
    await idle();
    if (answer === "accept") b.manager.acceptOffer(b.offers[0].batchId);
    else b.manager.declineOffer(b.offers[0].batchId);
    a.online = b.online = true;
    await vi.advanceTimersByTimeAsync(3000);
    const expected = answer === "accept" ? "complete" : "declined";
    await until(() => a.statuses("send").every((s) => s === expected));
    expect(b.offers).toHaveLength(1);
    expect(b.files).toHaveLength(answer === "accept" ? 2 : 0);
  });

  it.each(["sender", "receiver"] as const)("a cancel by the %s while disconnected stays final", async (side) => {
    const disk = b.useDisk();
    const next = file("next.bin", 1000);
    a.manager.sendFiles(b.info, [file("big.bin", SIZE), next]);
    await writtenUpTo(disk, 1_000_000);
    a.online = b.online = false;
    cut();
    await idle();
    if (side === "sender") a.manager.cancel(a.all("send")[0].id);
    else b.manager.cancel(b.all("receive")[0].id);
    a.online = b.online = true;
    await vi.advanceTimersByTimeAsync(3000);
    await until(() => b.files.length === 1);
    await until(() => a.statuses("send").join() === "cancelled,complete");
    expect(b.statuses("receive")).toEqual(["cancelled", "complete"]);
    expect(b.offers).toHaveLength(1);
    expect(disk.left).toEqual(["next.bin"]);
  });

  it("delivers a cancel that went down with the link, even with nothing left to send", async () => {
    const disk = b.useDisk();
    const { sent } = await midFile();
    // The link is dead but nobody has noticed.
    a.pc.channel!.frozen = b.pc.channel!.frozen = true;
    a.manager.cancel(sent.id);
    await idle();
    expect(b.statuses("receive")).toEqual(["transferring"]);
    cut();
    await until(() => b.statuses("receive")[0] === "cancelled");
    await idle();
    expect(disk.left).toEqual([]);
  });

  it("keeps trying while signaling is down, then continues", async () => {
    const disk = b.useDisk();
    await midFile(SIZE);
    a.online = b.online = false;
    a.manager.peerLeft("b");
    b.manager.peerLeft("a");
    cut();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([...a.statuses("send"), ...b.statuses("receive")]).toEqual(["reconnecting", "reconnecting"]);
    a.online = b.online = true;
    await vi.advanceTimersByTimeAsync(6000);
    await until(() => a.statuses("send")[0] === "complete");
    expect(disk.written).toBe(SIZE);
  });

  it("reaches a peer that returns to signaling in the middle of an attempt", async () => {
    b.useDisk();
    await midFile(SIZE);
    // a's messages vanish, as they do while the server does not know b.
    a.intercept = () => true;
    cut();
    await vi.advanceTimersByTimeAsync(5000);
    a.intercept = () => false;
    await vi.advanceTimersByTimeAsync(3000);
    await until(() => a.statuses("send")[0] === "complete");
  });

  it("retries at once when the peer is heard of again", async () => {
    b.useDisk();
    await midFile(SIZE);
    a.online = b.online = false;
    cut();
    await vi.advanceTimersByTimeAsync(20_000);
    a.online = b.online = true;
    a.manager.handleSignal("b", { kind: "ice-candidate", session: "s", candidate: { candidate: "x" } });
    // No time passes here.
    await until(() => a.statuses("send")[0] === "complete");
  });

  it("a retry continues from the partial without asking again", async () => {
    const disk = b.useDisk();
    const { sent } = await midFile(SIZE);
    await writtenUpTo(disk, 2_000_000);
    await fail();
    const before = disk.written;
    a.online = b.online = true;
    a.manager.retry(sent.id);
    await until(() => a.transfers.get(sent.id)!.status === "complete");
    expect(b.offers).toHaveLength(1);
    expect(b.all("receive")).toHaveLength(1);
    expect(b.statuses("receive")).toEqual(["complete"]);
    expect(before).toBeGreaterThan(0);
    expect(disk.written).toBe(SIZE);
  });

  it("forgets a partial after a while, and then asks again", async () => {
    const disk = b.useDisk();
    const { sent } = await midFile(SIZE);
    await fail();
    expect(disk.left).toEqual(["big.bin"]);
    await vi.advanceTimersByTimeAsync(PARTIAL_KEPT_MS + 2000);
    expect(disk.left).toEqual([]);
    a.online = b.online = true;
    a.manager.retry(sent.id);
    await until(() => a.transfers.get(sent.id)!.status === "complete");
    expect(b.offers).toHaveLength(2);
  });

  it("treats a retry as a new offer if the receiver cancelled unheard", async () => {
    const disk = b.useDisk();
    const { sent, received } = await midFile(SIZE);
    a.online = b.online = false;
    cut();
    await idle();
    b.manager.cancel(received.id);
    await vi.advanceTimersByTimeAsync(RESUME_WINDOW_MS + 2000);
    expect(a.transfers.get(sent.id)!.status).toBe("failed");
    expect(disk.left).toEqual([]);
    a.online = b.online = true;
    b.autoAccept = false;
    a.manager.retry(sent.id);
    await until(() => b.offers.length === 2);
    expect(a.transfers.get(sent.id)!.status).toBe("waiting");
    b.manager.declineOffer(b.offers[1].batchId);
    await until(() => a.transfers.get(sent.id)!.status === "declined");
    // Losing the link does not bring the question back.
    cut();
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.offers).toHaveLength(2);
  });

  it.each([
    ["receiver", "channel"],
    ["receiver", "signaling"],
    ["sender", "channel"],
    ["sender", "signaling"],
  ])("fails at once when the %s's page goes away, learning it by %s", async (side, via) => {
    b.useDisk();
    await midFile(SIZE);
    const [gone, other] = side === "sender" ? [a, b] : [b, a];
    if (via === "channel") gone.online = false;
    else gone.pc.channel!.frozen = true;
    gone.manager.dispose();
    await idle(300);
    const [transfer] = other.all(other === a ? "send" : "receive");
    expect(transfer).toMatchObject({ status: "failed", reason: "connection-lost" });
  });

  it.each(["while connected", "during an outage"])("does not join two versions of a file changed %s", async (when) => {
    const disk = b.useDisk();
    // Firefox reads whatever is on disk now, without an error.
    const original = file("big.bin", SIZE, 1);
    const rewritten = file("big.bin", SIZE, 2);
    let current = original;
    const picked = file("big.bin", SIZE, 1);
    picked.slice = (start, end) => current.slice(start, end);
    a.manager.sendFiles(b.info, [picked]);
    await writtenUpTo(disk, 3_000_000);
    if (when === "during an outage") cut();
    current = rewritten;
    await until(() => a.statuses("send")[0] === "failed");
    expect(a.all("send")[0].reason).toBe("unreadable");
    await until(() => b.all("receive")[0].reason === "unreadable");
    expect(b.files).toEqual([]);

    // The part they have is useless now, so this starts from nothing.
    a.manager.retry(a.all("send")[0].id);
    await until(() => a.statuses("send")[0] === "complete");
    await expectContent(b.files[0], rewritten);
    expect(disk.left).toEqual(["big.bin"]);
  });

  it("does not wait the full window for a peer that hung up and left the room", async () => {
    b.useDisk();
    await midFile(SIZE);
    const start = Date.now();
    b.online = a.online = false;
    b.pc.close();
    await until(() => a.statuses("send")[0] === "reconnecting");
    // Hanging up alone could still be a glitch.
    await vi.advanceTimersByTimeAsync(HUNG_UP_WINDOW_MS + 5000);
    expect(a.statuses("send")).toEqual(["reconnecting"]);
    a.manager.peerLeft("b");
    await vi.advanceTimersByTimeAsync(HUNG_UP_WINDOW_MS + 2000);
    expect(a.statuses("send")).toEqual(["failed"]);
    expect(Date.now() - start).toBeLessThan(RESUME_WINDOW_MS / 2);
  });

  it("does not resume into a reloaded page", async () => {
    b.useDisk();
    await midFile(SIZE);
    a.online = b.online = false;
    cut();
    b.manager.dispose();
    b.start();
    a.online = b.online = true;
    await vi.advanceTimersByTimeAsync(3000);
    await until(() => a.statuses("send")[0] === "failed");
    expect(b.offers).toHaveLength(1);
  });

  it("leaves nothing behind when disposed in the middle", async () => {
    const disk = b.useDisk();
    a.manager.sendFiles(b.info, [file("done", 10), file("big.bin", SIZE)]);
    await until(() => b.files.length === 1);
    await writtenUpTo(disk, 1_000_000);
    b.manager.dispose();
    await idle();
    expect(disk.left).toEqual([]);
  });

  /** Keeps the link down until both sides have given up. */
  async function fail(): Promise<void> {
    a.online = b.online = false;
    cut();
    await vi.advanceTimersByTimeAsync(RESUME_WINDOW_MS + 2000);
    expect([...a.statuses("send"), ...b.statuses("receive")]).toEqual(["failed", "failed"]);
  }
});

describe("storing", () => {
  it("never has more in flight than the window, however slow the disk", async () => {
    const disk = b.useDisk();
    const original = file("big.bin", 30_000_000);
    a.manager.sendFiles(b.info, [original]);
    await writtenUpTo(disk, 5_000_000);
    disk.hold();
    await idle(1500);
    const sent = bytesSent(a);
    expect(sent - disk.written).toBeGreaterThan(MAX_UNCONFIRMED_BYTES / 2);
    expect(sent - disk.written).toBeLessThanOrEqual(MAX_UNCONFIRMED_BYTES + 2 * CHUNK_SIZE + 262_144);
    // A disk that thinks for a minute is no reason to give up on the link.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bytesSent(a) - sent).toBeLessThan(100_000);
    expect([...a.statuses("send"), ...b.statuses("receive")]).toEqual(["transferring", "transferring"]);
    expect(a.all("send")[0].bytesTransferred).toBeLessThanOrEqual(disk.written);
    disk.release();
    await until(() => a.statuses("send")[0] === "complete");
    await expectContent(b.files[0], original);
  });

  it("gives up on a disk that never answers", async () => {
    const disk = b.useDisk();
    await midFile();
    disk.hold();
    await idle();
    await vi.advanceTimersByTimeAsync(DISK_TIMEOUT_MS + 3000);
    await until(() => a.all("send")[0].reason === "storage-error");
    expect(b.all("receive")[0]).toMatchObject({ status: "failed", reason: "storage-error" });
    disk.release();
    await idle();
    expect(disk.left).toEqual([]);
  });

  it("reports a full disk on both sides, frees it, and goes on with the batch", async () => {
    const disk = b.useDisk();
    disk.capacity = 4_000_000;
    a.manager.sendFiles(b.info, [file("big.bin", 20_000_000), file("small", 1000)]);
    await until(() => b.files.length === 1);
    await idle();
    expect(a.all("send").map((t) => t.reason ?? t.status)).toEqual(["no-space", "complete"]);
    expect(b.all("receive").map((t) => t.reason ?? t.status)).toEqual(["no-space", "complete"]);
    expect(disk.left).toEqual(["small"]);

    disk.capacity = Infinity;
    a.manager.retry(a.all("send")[0].id);
    await until(() => a.statuses("send")[0] === "complete");
    expect(b.offers).toHaveLength(1);
  });

  it("does not report a file whose last step failed as received", async () => {
    const disk = b.useDisk();
    disk.finishError = "storage-error";
    a.manager.sendFiles(b.info, [file("x", 1000)]);
    await until(() => a.statuses("send")[0] === "failed");
    expect(a.all("send")[0].reason).toBe("storage-error");
    expect(b.all("receive")[0].reason).toBe("storage-error");
    expect(b.files).toEqual([]);
    expect(disk.left).toEqual([]);
  });

  it.each(["write", "finish"])("a cancel during a slow %s is not undone when it ends", async (step) => {
    const disk = b.useDisk();
    a.manager.sendFiles(b.info, [file("x.bin", 2_000_000)]);
    if (step === "finish") disk.holdFinish = true;
    await writtenUpTo(disk, step === "write" ? 1 : 2_000_000);
    if (step === "write") disk.hold();
    await idle(200);
    b.manager.cancel(b.all("receive")[0].id);
    disk.release();
    await until(() => a.statuses("send")[0] === "cancelled");
    await idle();
    expect(b.files).toEqual([]);
    expect(b.statuses("receive")).toEqual(["cancelled"]);
    expect(disk.left).toEqual([]);
  });

  it("frees a file once the user removes it", async () => {
    const disk = b.useDisk();
    a.manager.sendFiles(b.info, [file("x", 1000)]);
    await until(() => b.files.length === 1);
    b.files[0].release();
    b.files[0].release();
    await vi.advanceTimersByTimeAsync(RELEASE_DELAY_MS - 1000);
    // A download begun a moment ago may still be about to open it.
    expect(disk.left).toEqual(["x"]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(disk.left).toEqual([]);
  });

  it("writes to the place the user picked and leaves it there", async () => {
    const disk = b.useDisk();
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("x", 1000)]);
    await until(() => b.offers.length === 1);
    b.manager.acceptOffer(b.offers[0].batchId, { label: "Holiday", discard: () => {} });
    await until(() => b.files.length === 1);
    expect(disk.files[0].destination).toBe("Holiday");
    expect(b.files[0]).toMatchObject({ blob: null, savedTo: "Holiday", size: 1000, batchId: b.offers[0].batchId });
    b.files[0].release();
    b.manager.dispose();
    await idle();
    expect(disk.left).toEqual(["x"]);
  });

  /** Bytes that left a's page, whether or not b has taken them in. */
  function bytesSent(device: Device): number {
    return device.pc.channel!.bytesSent;
  }
});

describe("other versions", () => {
  const send = FakeDataChannel.prototype.send;
  afterEach(() => {
    FakeDataChannel.prototype.send = send;
  });

  it("refuses a peer that speaks another version instead of waiting for it", async () => {
    FakeDataChannel.prototype.send = function (data) {
      const isTheirs = this === b.pc.channel && typeof data === "string";
      send.call(this, isTheirs ? data.replace('"v":2', '"v":3') : data);
    };
    a.manager.sendFiles(b.info, [file("x", 10)]);
    await until(() => a.statuses("send")[0] === "failed");
    expect(a.all("send")[0].reason).toBe("connect-failed");
  });

  it("does not wait long for one that never says hello", async () => {
    FakeDataChannel.prototype.send = function (data) {
      if (this !== b.pc.channel) send.call(this, data);
    };
    a.manager.sendFiles(b.info, [file("x", 10)]);
    await idle();
    await vi.advanceTimersByTimeAsync(HELLO_TIMEOUT_MS + 2000);
    expect(a.all("send")[0].reason).toBe("connect-failed");
  });
});

describe("hostile peers", () => {
  /** Speaks raw frames to b over a real connection made by a. */
  async function rawChannel() {
    void a.manager.sendText(b.info, "hello");
    await until(() => b.texts.length === 1);
    const channel = a.pc.channel!;
    const say = (message: object) => channel.send(JSON.stringify({ v: 2, ...message }));
    return { channel, say };
  }
  const offered = { id: "f", attempt: 0, name: "x", size: 10, mime: "" };

  it("survives garbage and headerless binary", async () => {
    const { channel, say } = await rawChannel();
    for (const junk of ["", "{", "null", "[]", "pong", '{"v":2}', '{"v":99,"t":"offer"}', "\u0000"]) channel.send(junk);
    channel.send(new ArrayBuffer(0));
    channel.send(encodeChunk(7, bytes(1000, 1)));
    say({ t: "offer", batch: "b", files: [], more: false });
    say({ t: "offer", batch: "b", files: [{ ...offered, size: -1 }], more: false });
    say({ t: "offer", batch: "b", files: [{ ...offered, size: 1e300 }], more: false });
    say({ t: "ack", stream: 0 });
    say({ t: "cancel", side: "sender", batch: "z", file: "q", reason: "user" });
    await idle();
    expect(b.offers).toEqual([]);
    a.manager.sendFiles(b.info, [file("ok", 10)]);
    await until(() => b.files.length === 1);
  });

  it("takes no bytes for a file that was not accepted", async () => {
    b.autoAccept = false;
    const { channel, say } = await rawChannel();
    say({ t: "offer", batch: "b", files: [offered], more: false });
    say({ t: "start", batch: "b", file: "f", stream: 0, offset: 0 });
    channel.send(encodeChunk(0, bytes(10, 1)));
    say({ t: "end", stream: 0 });
    await idle();
    expect(b.offers).toHaveLength(1);
    expect(b.files).toEqual([]);
  });

  it.each([
    ["more", 11],
    ["fewer", 9],
  ])("fails a file with %s bytes than declared", async (_, size) => {
    const { channel, say } = await rawChannel();
    say({ t: "offer", batch: "b", files: [offered], more: false });
    say({ t: "start", batch: "b", file: "f", stream: 0, offset: 0 });
    channel.send(encodeChunk(0, bytes(size, 1)));
    say({ t: "end", stream: 0 });
    await until(() => b.statuses("receive")[0] === "failed");
    expect(b.all("receive")[0].reason).toBe("integrity");
    expect(b.files).toEqual([]);
  });

  it("limits unanswered offers", async () => {
    b.autoAccept = false;
    const { say } = await rawChannel();
    for (let batch = 0; batch < 50; batch++) say({ t: "offer", batch: `b${batch}`, files: [offered], more: false });
    await idle();
    expect(b.offers).toHaveLength(4);
  });

  it("does not believe a confirmation before all bytes are out", async () => {
    await midFile();
    b.pc.channel!.send(JSON.stringify({ v: 2, t: "ack", stream: 0 }));
    await idle(5);
    expect(a.statuses("send")).toEqual(["transferring"]);
  });

  it("stops a sender that ignores the window", async () => {
    const disk = b.useDisk();
    const { channel, say } = await rawChannel();
    say({ t: "offer", batch: "b", files: [{ ...offered, size: 1e9 }], more: false });
    say({ t: "start", batch: "b", file: "f", stream: 0, offset: 0 });
    disk.hold();
    const chunk = encodeChunk(0, bytes(CHUNK_SIZE, 1));
    for (let sent = 0; sent < MAX_UNCONFIRMED_BYTES * 1.5; sent += CHUNK_SIZE) channel.send(chunk.slice(0));
    await until(() => b.statuses("receive")[0] === "failed");
    expect(b.all("receive")[0].reason).toBe("integrity");
    disk.release();
  });

  it("takes the next file while the previous one is still being finished", async () => {
    const disk = b.useDisk();
    const { channel, say } = await rawChannel();
    disk.holdFinish = true;
    say({ t: "offer", batch: "b", files: [offered, { ...offered, id: "g", name: "y" }], more: false });
    for (const [stream, id] of ["f", "g"].entries()) {
      say({ t: "start", batch: "b", file: id, stream, offset: 0 });
      channel.send(encodeChunk(stream, bytes(10, stream)));
      say({ t: "end", stream });
    }
    await writtenUpTo(disk, 20);
    expect(b.files).toEqual([]);
    disk.release();
    await until(() => b.files.length === 2);
    for (const [i, received] of b.files.entries()) {
      expect(new Uint8Array(await received.blob!.arrayBuffer())).toEqual(bytes(10, i));
    }
  });

  it("does not splice a different file onto a partial", async () => {
    b.useDisk();
    const { channel, say } = await rawChannel();
    say({ t: "offer", batch: "b", files: [offered], more: false });
    say({ t: "start", batch: "b", file: "f", stream: 0, offset: 0 });
    channel.send(encodeChunk(0, bytes(5, 1)));
    await idle();
    expect(b.offers).toHaveLength(1);
    say({ t: "offer", batch: "b", files: [{ ...offered, attempt: 1, size: 11 }], more: false });
    await until(() => b.offers.length === 2);
    expect(b.all("receive")[0].status).toBe("failed");
  });

  it("refuses to continue anywhere but where it stopped", async () => {
    const { say } = await rawChannel();
    say({ t: "offer", batch: "b", files: [offered], more: false });
    say({ t: "start", batch: "b", file: "f", stream: 0, offset: 4 });
    await until(() => b.statuses("receive")[0] === "failed");
    expect(b.all("receive")[0].reason).toBe("integrity");
  });

  it("does not let one peer resume what another was allowed to send", async () => {
    b.useDisk();
    const { say } = await rawChannel();
    say({ t: "offer", batch: "b", files: [offered], more: false });
    await until(() => b.all("receive").length === 1);
    const c = new Device("c");
    devices.set("c", c);
    b.autoAccept = false;
    void c.manager.sendText(b.info, "hello");
    await until(() => b.texts.length === 2);
    c.pc.channel!.send(JSON.stringify({ v: 2, t: "offer", batch: "b", files: [offered], more: false }));
    await until(() => b.offers.length === 2);
    expect(b.offers[1].peerId).toBe("c");
    c.manager.dispose();
  });

  it.each([
    { offset: 1e9, done: false },
    { offset: 10, done: true },
  ])("does not believe a receiver that claims $offset bytes, done: $done", async (claim) => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("x", 10)]);
    await until(() => b.offers.length === 1);
    const { batchId } = a.all("send")[0];
    let offer = "";
    const channel = a.pc.channel!;
    const send = channel.send.bind(channel);
    channel.send = (data) => {
      if (typeof data === "string" && data.includes('"offer"')) offer = data;
      send(data);
    };
    a.manager.cancel(a.all("send")[0].id);
    a.manager.sendFiles(b.info, [file("y", 10)]);
    await until(() => offer !== "");
    const { batch, files } = JSON.parse(offer) as { batch: string; files: { id: string }[] };
    expect(batch).not.toBe(batchId);
    b.pc.channel!.send(JSON.stringify({ v: 2, t: "accept", batch, files: [{ id: files[0].id, ...claim }] }));
    await until(() => a.statuses("send")[1] === "failed");
    expect(a.all("send")[1].reason).toBe("integrity");
  });

  it("keeps working when a UI callback throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    b.files.push = () => {
      throw new Error("UI bug");
    };
    a.manager.sendFiles(b.info, [file("x", 10)]);
    await until(() => a.statuses("send")[0] === "complete");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("limits", () => {
  it("asks again when a large refused batch is retried", async () => {
    b.autoAccept = false;
    a.manager.sendFiles(b.info, Array.from({ length: 1200 }, (_, i) => file(`f${i}`, 1)));
    await until(() => b.offers.length === 1);
    b.manager.declineOffer(b.offers[0].batchId);
    await until(() => a.statuses("send").every((status) => status === "declined"));
    for (const { id } of a.all("send")) a.manager.retry(id);
    await until(() => b.offers.length === 2);
    expect(b.offers[1].files).toHaveLength(1200);
  });

  it("gives up on a file that stalls again on every new connection", async () => {
    const stuck = file("cloud.bin", 5_000_000);
    const slice = stuck.slice.bind(stuck);
    stuck.slice = ((start: number, end: number) =>
      start > 1_100_000 ? { arrayBuffer: () => new Promise(() => {}) } : slice(start, end)) as typeof stuck.slice;
    a.manager.sendFiles(b.info, [stuck]);
    a.manager.sendFiles(b.info, [file("next", 10)]);
    await until(() => b.all("receive")[0]?.status === "transferring");
    for (let second = 0; second < 400; second++) {
      vi.advanceTimersByTime(1000);
      await idle(12);
    }
    expect(a.all("send")[0]).toMatchObject({ status: "failed", reason: "stalled" });
    expect(a.all("send")[1].status).toBe("complete");
  }, 30_000);

  it("allows a large file more time for its final step", async () => {
    const disk = b.useDisk();
    disk.holdFinish = true;
    a.manager.sendFiles(b.info, [file("huge", 40_000_000)]);
    await until(() => disk.written === 40_000_000);
    await idle(100);
    for (let elapsed = 0; elapsed < DISK_TIMEOUT_MS + 2000; elapsed += 1000) {
      vi.advanceTimersByTime(1000);
      await idle(5);
    }
    disk.release();
    await until(() => b.files.length === 1);
  }, 30_000);

  it("bounds what a hostile peer can queue, before and after consent", async () => {
    const disk = b.useDisk();
    b.autoAccept = false;
    a.manager.sendFiles(b.info, [file("x", 10)]);
    await until(() => b.offers.length === 1);
    const channel = FakePeerConnection.open.find((pc) => pc === a.pc)!.channel!;
    const send = (message: object) => channel.send(JSON.stringify({ v: 2, ...message }));
    const peer = [...(b.manager as any).peers.values()][0];
    const [batch] = peer.inBatches.values();
    const [known] = batch.files.keys();
    const files = Array.from({ length: 200 }, () => ({ id: known, attempt: 0, name: "n", size: 10, mime: "" }));
    for (let i = 0; i < 100; i++) send({ t: "offer", batch: batch.wireId, files, more: true });
    await idle(200);
    expect(batch.arriving?.length ?? 0).toBeLessThanOrEqual(2000);

    const size = 6_400_000;
    const evil = Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, attempt: 0, name: `e${i}`, size, mime: "" }));
    send({ t: "offer", batch: "evil", files: evil, more: false });
    await until(() => b.offers.length === 2);
    b.manager.acceptOffer(b.offers[1].batchId);
    await idle();
    disk.hold();
    const block = new Uint8Array(64_000);
    for (const [i, { id }] of evil.entries()) {
      send({ t: "start", batch: "evil", file: id, stream: 100 + i, offset: 0 });
      for (let sent = 0; sent < size; sent += block.byteLength) channel.send(encodeChunk(100 + i, block));
      send({ t: "end", stream: 100 + i });
    }
    await idle(1000);
    let queued = 0;
    for (const { sink } of peer.inBatches.get("evil").files.values()) if (sink) queued += sink.received - sink.written;
    expect(queued).toBeLessThanOrEqual(MAX_UNCONFIRMED_BYTES + CHUNK_SIZE);
    disk.release();
  });
});
