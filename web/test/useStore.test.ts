import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ReceivedFile, Transfer } from "../src/lib/transferTypes";
import { useStore } from "../src/store/useStore";

const initial = useStore.getInitialState();
const state = () => useStore.getState();

function transfer(overrides: Partial<Transfer> = {}): Transfer {
  return {
    id: "t1",
    batchId: "b1",
    peerId: "a",
    peerName: "Phone",
    direction: "send",
    kind: "file",
    name: "photo.png",
    size: 1000,
    bytesTransferred: 0,
    bytesPerSecond: 0,
    status: "transferring",
    ...overrides,
  };
}

function received(overrides: Partial<ReceivedFile> = {}): ReceivedFile {
  return {
    transferId: "f", batchId: "b", peerId: "a", peerName: "Phone", name: "x.txt", size: 1,
    blob: new Blob(["x"]), release: () => {}, ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  useStore.setState(initial, true);
});

describe("peers", () => {
  it("adds and removes peers", () => {
    state().addPeer({ id: "a", name: "Phone" });
    expect(state().peers).toEqual([{ id: "a", name: "Phone" }]);

    state().removePeer("a");
    expect(state().peers).toEqual([]);
  });

  it("treats a peer that joins again as renamed", () => {
    state().addPeer({ id: "a", name: "Phone" });
    state().addPeer({ id: "b", name: "Laptop" });
    state().addPeer({ id: "a", name: "Kitchen phone", deviceType: "phone" });
    expect(state().peers).toEqual([
      { id: "a", name: "Kitchen phone", deviceType: "phone" },
      { id: "b", name: "Laptop" },
    ]);
  });

  it("keeps known peers in place when the list is resent, without duplicates or itself", () => {
    state().setPeers([
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ]);
    state().setPeers([
      { id: "c", name: "C" },
      { id: "b", name: "B2" },
      { id: "a", name: "A" },
      { id: "c", name: "C" },
      { id: state().myPeerId, name: "Me" },
    ]);
    expect(state().peers.map((p) => p.name)).toEqual(["A", "B2", "C"]);
  });
});

describe("transfers", () => {
  it("keeps both directions with the same peer apart", () => {
    state().upsertTransfer(transfer({ id: "out" }));
    state().upsertTransfer(transfer({ id: "in", direction: "receive" }));
    state().upsertTransfer(transfer({ id: "out", bytesTransferred: 500 }));
    expect(state().transfers["out"].bytesTransferred).toBe(500);
    expect(state().transfers["in"].direction).toBe("receive");
  });

  it("forgets the old outcome when a transfer is retried", () => {
    state().upsertTransfer(transfer({ status: "failed" }));
    expect(state().recentlyFinished["t1"]).toBe(true);
    state().upsertTransfer(transfer({ status: "queued" }));
    expect(state().recentlyFinished["t1"]).toBeUndefined();
  });
});

describe("offers and inbox", () => {
  it("queues offers in order and drops closed ones", () => {
    const offer = (batchId: string) => ({ batchId, peerId: "a", peerName: "Phone", files: [] });
    state().addOffer(offer("1"));
    state().addOffer(offer("2"));
    state().removeOffer("1");
    expect(state().offers.map((o) => o.batchId)).toEqual(["2"]);
  });

  it("keeps a saved file until it is removed", () => {
    const blob = new Blob(["x"]);
    state().addReceivedFile(received({ blob }));
    expect(state().inbox[0]).toMatchObject({ id: "f", batchId: "b", kind: "file", name: "x.txt", blob, saved: false });
    state().markSaved("f");
    expect(state().inbox).toMatchObject([{ id: "f", saved: true }]);
    state().removeInboxItems(["f"]);
    expect(state().inbox).toEqual([]);
  });

  it("counts a file that went straight to a chosen folder as saved", () => {
    state().addReceivedFile(received({ blob: null, savedTo: "Movies" }));
    expect(state().inbox[0]).toMatchObject({ saved: true, savedTo: "Movies" });
  });

  it("releases storage once per removed file, and only for removed ones", () => {
    const first = vi.fn();
    const second = vi.fn();
    state().addReceivedFile(received({ transferId: "1", release: first }));
    state().addReceivedFile(received({ transferId: "2", release: second }));
    state().removeInboxItems(["1"]);
    state().removeInboxItems(["1"]);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("keeps the bytes while the browser may still be copying a file just saved", () => {
    vi.useFakeTimers();
    try {
      const release = vi.fn();
      state().addReceivedFile(received({ release }));
      state().markSaved("f");
      state().removeInboxItems(["f"]);
      vi.advanceTimersByTime(60_000);
      expect(release).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10 * 60_000);
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("settings", () => {
  afterEach(() => vi.restoreAllMocks());

  it("persists autoDownload to localStorage", () => {
    state().setAutoDownload(true);
    expect(state().autoDownload).toBe(true);
    expect(localStorage.getItem("p2p-auto-download")).toBe("true");
  });

  it("cleans, caps and persists the device name, and ignores an empty one", () => {
    state().setDeviceName(`  Kitchen \n ${"x".repeat(60)}`);
    expect(state().myDeviceName).toHaveLength(40);
    expect(state().myDeviceName.startsWith("Kitchen x")).toBe(true);
    expect(localStorage.getItem("p2p-device-name")).toBe(state().myDeviceName);

    const before = state().myDeviceName;
    state().setDeviceName("   ");
    expect(state().myDeviceName).toBe(before);
  });

  it("loads and works when storage throws", async () => {
    const blocked = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    vi.resetModules();
    const { useStore: fresh } = await import("../src/store/useStore");
    expect(fresh.getState().myDeviceName).not.toBe("");
    fresh.getState().setDeviceName("Desk");
    fresh.getState().setAutoDownload(true);
    expect(fresh.getState()).toMatchObject({ myDeviceName: "Desk", autoDownload: true });
  });
});
