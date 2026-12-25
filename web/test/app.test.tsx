import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "../src/lib/protocol";
import type { StoragePlan } from "../src/lib/storageTypes";
import type { IncomingOffer, ReceivedFile, Transfer, TransferManagerOptions } from "../src/lib/transferTypes";

const fakes = vi.hoisted(() => ({ clients: [] as FakeClient[], managers: [] as FakeManager[] }));

interface FakeClient {
  open: boolean;
  closed: boolean;
  options: { token: string; deviceType?: string; room?: Record<string, string> };
  setDeviceName: ReturnType<typeof vi.fn>;
  onOpen: () => void;
  onClose: () => void;
  onMessage: (message: ServerMessage) => void;
}

interface FakeManager {
  options: TransferManagerOptions;
  [method: string]: any;
}

vi.mock("../src/lib/signaling", () => ({
  SignalingClient: class {
    open = false;
    closed = false;
    onOpen = () => {};
    onClose = () => {};
    onMessage = () => {};
    setDeviceName = vi.fn();
    reconnectNow = vi.fn();
    send = vi.fn(() => true);
    constructor(_url: string, _id: string, _name: string, public options: { token: string }) {
      fakes.clients.push(this as unknown as FakeClient);
    }
    connect() {}
    isOpen() {
      return this.open;
    }
    close() {
      this.closed = true;
    }
  },
}));

vi.mock("../src/lib/transfers", () => ({
  createTransferManager: (options: TransferManagerOptions) => {
    const manager: FakeManager = { options };
    for (const method of ["sendFiles", "sendText", "acceptOffer", "declineOffer", "cancel", "retry", "forget", "handleSignal", "peerLeft", "dispose"]) {
      manager[method] = vi.fn();
    }
    fakes.managers.push(manager);
    return manager;
  },
}));

const storage = vi.hoisted(() => ({ planStorage: vi.fn(), chooseDestination: vi.fn() }));
vi.mock("../src/lib/storage", () => storage);

import App from "../src/App";
import { useStore } from "../src/store/useStore";

const initial = useStore.getInitialState();
const client = () => fakes.clients.at(-1)!;
const manager = () => fakes.managers.at(-1)!;
const otter = { id: "p1", name: "Quiet Otter" };
const lynx = { id: "p2", name: "Nimble Lynx" };
const file = (name: string, content = "x") => new File([content], name);

function setOnline(open: boolean) {
  act(() => {
    client().open = open;
    if (open) client().onOpen();
    else client().onClose();
  });
}

function start(...peers: { id: string; name: string }[]) {
  render(<App />);
  setOnline(true);
  act(() => client().onMessage({ type: "peers", peers }));
}

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const peerButton = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const choose = (peer: string, action: string) => {
  fireEvent.click(peerButton(peer));
  fireEvent.click(screen.getByRole("menuitem", { name: action }));
};

function transfer(overrides: Partial<Transfer> = {}): Transfer {
  return {
    id: "t1", batchId: "b1", peerId: "p1", peerName: "Quiet Otter", direction: "send", kind: "file",
    name: "photo.png", size: 1000, bytesTransferred: 0, bytesPerSecond: 0, status: "transferring", ...overrides,
  };
}
const publish = (overrides: Partial<Transfer>) => act(() => manager().options.onTransfer(transfer(overrides)));

function offer(batchId = "b1", size = 10): IncomingOffer {
  return { batchId, peerId: "p1", peerName: "Quiet Otter", files: [{ id: `${batchId}-f`, name: "report.pdf", size, mimeType: "" }] };
}
const receive = (transferId: string, name: string, overrides: Partial<ReceivedFile> = {}) =>
  act(() =>
    manager().options.onFile({
      transferId, batchId: transferId, peerId: "p1", peerName: "Quiet Otter", name, size: 1,
      blob: new Blob(["x"]), release: () => {}, ...overrides,
    })
  );
const panel = () => screen.queryByRole("complementary");
const GB = 1024 ** 3;
const onDisk: StoragePlan = { where: "disk", fits: true, availableBytes: 100 * GB, canChooseDestination: false };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  useStore.setState(initial, true);
  fakes.clients.length = fakes.managers.length = 0;
  storage.planStorage.mockReset().mockResolvedValue(onDisk);
  storage.chooseDestination.mockReset().mockResolvedValue(null);
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  // The save queue belongs to the module and outlives a test.
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("lifecycle", () => {
  it("leaves one live connection under StrictMode and none after unmount", () => {
    const { unmount } = render(<App />, { wrapper: StrictMode });
    expect(fakes.clients.filter((c) => !c.closed)).toHaveLength(1);
    expect(fakes.managers[0].dispose).toHaveBeenCalled();
    expect(client().options.token).toMatch(/^[0-9a-f-]{36}$/);
    unmount();
    expect(fakes.clients.every((c) => c.closed)).toBe(true);
    expect(manager().dispose).toHaveBeenCalled();
  });
});

describe("sending", () => {
  it("sends every picked file through the device menu", () => {
    start(otter);
    choose("Quiet Otter", "Send files");
    const files = [file("a.txt"), file("b.txt")];
    fireEvent.change(screen.getByLabelText("Files to send"), { target: { files } });
    expect(manager().sendFiles).toHaveBeenCalledWith(otter, files);
  });

  it("sends every file dropped on a device", () => {
    start(otter, lynx);
    const files = [file("a.txt"), file("b.txt")];
    fireEvent.drop(peerButton("Nimble Lynx"), { dataTransfer: { files, types: ["Files"] } });
    expect(manager().sendFiles).toHaveBeenCalledWith(lynx, files);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("never lets a stray drop navigate away, and asks before sending to a sole device", () => {
    start(otter);
    const files = [file("a.txt")];
    const allowed = fireEvent.drop(document.body, { dataTransfer: { files, types: ["Files"] } });
    expect(allowed).toBe(false);
    expect(manager().sendFiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(manager().sendFiles).toHaveBeenCalledWith(otter, files);
  });

  it("asks before sending a paste, and ignores one inside a field", () => {
    start(otter);
    const clipboardData = { files: [file("image.png")] };
    fireEvent.contextMenu(peerButton("Quiet Otter"));
    fireEvent.paste(screen.getByLabelText("Note"), { clipboardData });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.paste(document.body, { clipboardData });
    expect(screen.getByRole("dialog", { name: "Send to Quiet Otter?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(manager().sendFiles).not.toHaveBeenCalled();
  });

  it("warns after two seconds offline and refuses to send, but not for a brief drop", () => {
    start(otter);
    setOnline(false);
    advance(1500);
    setOnline(true);
    advance(1500);
    expect(screen.queryByText("You're offline.")).toBeNull();

    setOnline(false);
    advance(2100);
    expect(screen.getByText("You're offline.")).toBeTruthy();
    fireEvent.click(peerButton("Quiet Otter"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByText(/nothing can be sent/)).toBeTruthy();
  });

  it("keeps the text when a note fails and closes once it is delivered", async () => {
    start(otter);
    choose("Quiet Otter", "Send note");
    const field = () => screen.getByLabelText("Note") as HTMLTextAreaElement;
    fireEvent.change(field(), { target: { value: "hello" } });

    manager().sendText.mockImplementationOnce(async () => {
      publish({ id: "n1", kind: "text", name: "Note", status: "failed", reason: "connect-failed" });
      return false;
    });
    fireEvent.keyDown(field(), { key: "Enter" });
    await screen.findByText(/Not delivered.*Guest/);
    expect(field().value).toBe("hello");
    // Its row is gone, so there is only one way to send it again.
    expect(panel()).toBeNull();

    manager().sendText.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(manager().sendText).toHaveBeenLastCalledWith(otter, "hello");
  });

  it("keeps a new draft when an earlier note is delivered", async () => {
    start(otter);
    let deliver!: (ok: boolean) => void;
    const field = () => screen.getByLabelText("Note") as HTMLTextAreaElement;
    choose("Quiet Otter", "Send note");
    fireEvent.change(field(), { target: { value: "first" } });
    manager().sendText.mockReturnValueOnce(new Promise((resolve) => (deliver = resolve)));
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    choose("Quiet Otter", "Send note");
    fireEvent.change(field(), { target: { value: "second" } });
    await act(async () => deliver(true));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    choose("Quiet Otter", "Send note");
    expect(field().value).toBe("second");
  });

  it("blocks a note over 1 MB of UTF-8", () => {
    start(otter);
    choose("Quiet Otter", "Send note");
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "é".repeat(600_000) } });
    expect(screen.getByText(/over the 1 MB limit/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send note" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("transfers", () => {
  it("says when it is waiting for the other person", () => {
    start(otter);
    publish({ status: "waiting" });
    expect(screen.getByText("Waiting for Quiet Otter to accept")).toBeTruthy();
  });

  it("clears the outcome from the device after a few seconds but keeps the record", () => {
    start(otter);
    publish({ status: "complete", bytesTransferred: 1000 });
    expect(within(peerButton("Quiet Otter")).getByText("Sent")).toBeTruthy();
    advance(5000);
    expect(within(peerButton("Quiet Otter")).queryByText("Sent")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss photo.png" }));
    expect(manager().forget).toHaveBeenCalledWith("t1");
    expect(screen.queryByText("photo.png")).toBeNull();
  });

  it("offers cancel while running and retry after a failure", () => {
    start(otter);
    publish({});
    fireEvent.click(screen.getByRole("button", { name: "Cancel photo.png" }));
    expect(manager().cancel).toHaveBeenCalledWith("t1");
    publish({ status: "failed", reason: "connect-failed" });
    expect(screen.getAllByText(/Guest and office Wi‑Fi/)).not.toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try photo.png again" }));
    expect(manager().retry).toHaveBeenCalledWith("t1");
  });

  it("cannot retry to a device that has left, and says why", () => {
    start(otter);
    publish({ status: "failed", reason: "connection-lost" });
    act(() => client().onMessage({ type: "peer-left", peerId: "p1" }));
    expect(screen.getByRole("button", { name: "Try photo.png again" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/isn't here any more/)).toBeTruthy();
    act(() => client().onMessage({ type: "peer-joined", peer: otter }));
    expect(screen.getByRole("button", { name: "Try photo.png again" })).toHaveProperty("disabled", false);
  });

  it("warns before leaving only while something would be lost", () => {
    start(otter);
    const leave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(leave()).toBe(true);
    publish({});
    expect(leave()).toBe(false);
    publish({ status: "complete" });
    expect(leave()).toBe(true);
    receive("f1", "a.txt");
    expect(leave()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save: a.txt" }));
    expect(leave()).toBe(true);
  });
});

describe("one card per batch", () => {
  const part = (id: string, overrides: Partial<Transfer>) =>
    publish({ id, batchId: "in", direction: "receive", name: `${id}.png`, ...overrides });

  it("follows a received batch from progress to saved without a second entry", () => {
    start(otter);
    part("f1", { status: "transferring", bytesTransferred: 500 });
    part("f2", { status: "queued" });
    expect(within(panel()!).getAllByText("2 files")).toHaveLength(1);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");

    for (const id of ["f1", "f2"]) {
      receive(id, `${id}.png`, { batchId: "in" });
      part(id, { status: "complete", bytesTransferred: 1000 });
    }
    // Before and after the finished transfers are forgotten it is the same card.
    for (const wait of [0, 6000]) {
      advance(wait);
      expect(panel()!.querySelectorAll("[data-card]")).toHaveLength(1);
      expect(within(panel()!).getAllByText("2 files")).toHaveLength(1);
      expect(screen.queryByRole("progressbar")).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "Save all 2" }));
    advance(2000);
    expect(screen.queryByRole("button", { name: /^Save all 2/ })).toBeNull();
  });

  it("removes a whole unsaved batch only on the second press, and frees every file", () => {
    start(otter);
    const release = vi.fn();
    receive("f1", "a.png", { batchId: "in", release });
    receive("f2", "b.png", { batchId: "in", release });
    fireEvent.click(screen.getByRole("button", { name: "Remove 2 files" }));
    expect(release).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Really remove 2 files" }));
    expect(release).toHaveBeenCalledTimes(2);
    expect(panel()).toBeNull();
  });

  it("keeps the files of a batch that failed part-way, with the reason", () => {
    start(otter);
    receive("f1", "f1.png", { batchId: "in" });
    part("f1", { status: "complete" });
    part("f2", { status: "failed", reason: "no-space" });
    advance(6000);
    expect(screen.getByText(/1 of 2 received/)).toBeTruthy();
    expect(within(panel()!).getByText(/This device ran out of storage space/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("explains an interruption calmly, keeps the progress and still guards the page", () => {
    start(otter);
    publish({ status: "reconnecting", bytesTransferred: 400 });
    expect(screen.getByText(/continues from there by itself/)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    expect(within(peerButton("Quiet Otter")).getByText("Reconnecting…")).toBeTruthy();
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel photo.png" }));
    expect(manager().cancel).toHaveBeenCalledWith("t1");
  });

  it("shows where a file went that needs no saving", () => {
    start(otter);
    receive("f1", "film.mkv", { blob: null, savedTo: "Movies" });
    expect(screen.getByText(/Saved to Movies/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it("puts a result on screen only when its card can't be seen", () => {
    start(otter);
    const finish = (id: string) => {
      publish({ id, batchId: id, name: `${id}.png`, status: "transferring" });
      publish({ id, batchId: id, name: `${id}.png`, status: "complete" });
      advance(100);
    };
    // jsdom has no layout: nothing has a height until it is given one.
    finish("hidden");
    expect(useStore.getState().notice?.text).toMatch(/hidden.png sent/);

    act(() => useStore.setState({ notice: null }));
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
    finish("visible");
    expect(useStore.getState().notice).toBeNull();
    expect(useStore.getState().announcement).toMatch(/visible.png sent/);
  });
});

describe("dragging files over the window", () => {
  const files = { types: ["Files"], files: [], items: [] };

  it("turns devices into drop targets, and back when the drag ends", () => {
    start(otter, lynx);
    fireEvent.dragOver(document.body, { dataTransfer: files });
    expect(screen.getAllByText("Drop here")).toHaveLength(2);
    advance(1000);
    expect(screen.queryByText("Drop here")).toBeNull();
  });

  it("makes the whole window the target for a sole device, but not while offline", () => {
    start(otter);
    fireEvent.dragOver(document.body, { dataTransfer: files });
    expect(screen.getByText("Drop anywhere to send to Quiet Otter")).toBeTruthy();
    advance(1000);
    setOnline(false);
    advance(2100);
    fireEvent.dragOver(document.body, { dataTransfer: files });
    expect(screen.queryByText(/Drop anywhere/)).toBeNull();
  });
});

describe("incoming offers", () => {
  it("ignores a click or key press that was already under way", () => {
    start(otter);
    act(() => manager().options.onOffer(offer()));
    const dialog = screen.getByRole("dialog", { name: "Quiet Otter wants to send you a file" });
    expect(document.activeElement).toBe(dialog);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(manager().acceptOffer).not.toHaveBeenCalled();
    expect(manager().declineOffer).not.toHaveBeenCalled();
    advance(800);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(manager().acceptOffer).toHaveBeenCalledWith("b1");
  });

  it("takes offers one at a time, so a double click cannot accept two", () => {
    start(otter);
    act(() => {
      manager().options.onOffer(offer("b1"));
      manager().options.onOffer(offer("b2"));
    });
    advance(800);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(manager().acceptOffer.mock.calls).toEqual([["b1"]]);
    act(() => manager().options.onOfferClosed("b2"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/no longer offering/)).toBeTruthy();
  });

  it("waits behind a note being written", () => {
    start(otter);
    fireEvent.contextMenu(peerButton("Quiet Otter"));
    act(() => manager().options.onOffer(offer()));
    expect(document.activeElement).toBe(screen.getByLabelText("Note"));
    expect(screen.getByText(/wants to send you files/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
  });

  it("warns about very large batches where the browser has to hold them in memory", async () => {
    storage.planStorage.mockResolvedValue({ ...onDisk, where: "memory", fits: null, availableBytes: null });
    start(otter);
    act(() => manager().options.onOffer(offer("b1", 2 * GB)));
    expect(storage.planStorage).toHaveBeenCalledWith(2 * GB);
    expect(await screen.findByText(/may run out of memory/)).toBeTruthy();
  });

  it("has no such warning when they go to disk", async () => {
    start(otter);
    act(() => manager().options.onOffer(offer("b1", 2 * GB)));
    await act(async () => {});
    expect(screen.queryByText(/out of memory/)).toBeNull();
  });

  it("says how much is missing when a batch won't fit, and waits again because the buttons moved", async () => {
    let answer!: (plan: StoragePlan) => void;
    storage.planStorage.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    start(otter);
    act(() => manager().options.onOffer(offer("b1", 5 * GB)));
    advance(800);
    await act(async () => answer({ ...onDisk, fits: false, availableBytes: 3 * GB }));
    expect(screen.getByText(/needs 5.0 GB and about 3.0 GB is free/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(manager().declineOffer).not.toHaveBeenCalled();
    advance(800);
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(manager().declineOffer).toHaveBeenCalledWith("b1");
  });

  it("opens the place picker within the click, and returns to the offer when the user backs out", async () => {
    storage.planStorage.mockResolvedValue({ ...onDisk, canChooseDestination: true });
    start(otter);
    act(() => manager().options.onOffer(offer("b1", 2 * GB)));
    await act(async () => {});
    const button = screen.getByRole("button", { name: /Choose where to save/ });
    fireEvent.click(button);
    expect(storage.chooseDestination).not.toHaveBeenCalled();
    advance(800);
    fireEvent.click(button);
    // Not after an await: browsers only open pickers during the click itself.
    expect(storage.chooseDestination).toHaveBeenCalledTimes(1);
    await act(async () => {});
    expect(manager().acceptOffer).not.toHaveBeenCalled();

    const destination = { label: "Movies", discard: () => {} };
    storage.chooseDestination.mockResolvedValue(destination);
    fireEvent.click(button);
    await act(async () => {});
    expect(manager().acceptOffer).toHaveBeenCalledWith("b1", destination);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not accept an offer that ended while the picker was open", async () => {
    storage.planStorage.mockResolvedValue({ ...onDisk, canChooseDestination: true });
    let pick!: (destination: { label: string; discard: () => void }) => void;
    const discard = vi.fn();
    storage.chooseDestination.mockReturnValue(new Promise((resolve) => (pick = resolve)));
    start(otter);
    act(() => manager().options.onOffer(offer("b1", 2 * GB)));
    await act(async () => {});
    const button = screen.getByRole("button", { name: /Choose where to save/ });
    advance(800);
    fireEvent.click(button);
    act(() => manager().options.onOfferClosed("b1"));
    await act(async () => pick({ label: "Movies", discard }));
    expect(manager().acceptOffer).not.toHaveBeenCalled();
    // The picker has already created an empty file.
    expect(discard).toHaveBeenCalledTimes(1);
  });
});

describe("inbox", () => {
  it("keeps files through closing, saving and Escape until they are removed", () => {
    start(otter);
    receive("f1", "a.txt");
    fireEvent.click(screen.getByRole("button", { name: "Open a.txt" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Unsaved, so removing takes two presses.
    fireEvent.click(screen.getByRole("button", { name: "Remove a.txt" }));
    expect(screen.getByText("a.txt")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save: a.txt" }));
    expect(screen.getByText("a.txt")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /emove a.txt/ }));
    expect(screen.queryByText("a.txt")).toBeNull();
  });

  it("saves on arrival when asked to, and still keeps the file", () => {
    start(otter);
    act(() => useStore.getState().setAutoDownload(true));
    receive("f1", "a.txt");
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    expect(screen.getByText("a.txt")).toBeTruthy();
  });

  it("spaces out a burst of saves and only marks a file saved on its turn", () => {
    start(otter);
    for (let i = 0; i < 12; i++) receive(`f${i}`, `${i}.txt`, { batchId: "in" });
    const saved = () => useStore.getState().inbox.filter((item) => item.kind === "file" && item.saved).length;
    fireEvent.click(screen.getByRole("button", { name: "Save all 12" }));
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    expect(saved()).toBe(1);
    advance(5000);
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(12);
    expect(saved()).toBe(12);
  });

  it("shows a long inbox in pages", () => {
    start(otter);
    for (let i = 0; i < 60; i++) receive(`f${i}`, `${i}.txt`, { batchId: "in" });
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    expect(screen.queryByText("59.txt")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show more \(10 hidden\)/ }));
    expect(screen.getByText("59.txt")).toBeTruthy();
  });

  it("refuses notes once too many are waiting", () => {
    start(otter);
    let kept = 0;
    act(() => {
      for (let i = 0; i < 205; i++) {
        if (manager().options.onText({ id: `n${i}`, peerId: "p1", peerName: "Quiet Otter", content: "hi" })) kept++;
      }
    });
    expect(kept).toBe(200);
    expect(useStore.getState().inbox).toHaveLength(200);
  });

  it("offers sharing only where the browser can share files", async () => {
    start(otter);
    receive("f1", "a.txt");
    expect(screen.queryByRole("button", { name: "Share: a.txt" })).toBeNull();
    const share = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { canShare: () => true, share });
    try {
      receive("f2", "b.txt");
      fireEvent.click(screen.getByRole("button", { name: "Share: b.txt" }));
      await waitFor(() => expect(useStore.getState().inbox[1]).toMatchObject({ saved: true }));
    } finally {
      delete (navigator as any).canShare;
      delete (navigator as any).share;
    }
  });
});

describe("this device", () => {
  it("renames through the signaling client and remembers it", () => {
    start(otter);
    const rename = screen.getByRole("button", { name: /Rename this device/ });
    rename.focus();
    fireEvent.click(rename);
    const field = screen.getByLabelText("Other devices will see this name");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Kitchen" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(client().setDeviceName).toHaveBeenCalledWith("Kitchen");
    expect(localStorage.getItem("p2p-device-name")).toBe("Kitchen");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Rename this device/ }));
  });

  it("explains an empty room after ten seconds", () => {
    start();
    advance(9000);
    expect(screen.queryByText(/Not showing up\?/)).toBeNull();
    advance(1500);
    expect(screen.getByText(/Not showing up\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "link it with a code" }));
    expect(screen.getByRole("dialog", { name: "Link a device" })).toBeTruthy();
  });
});

describe("linking devices", () => {
  const linkClient = () => fakes.clients.find((c) => !c.closed && c.options.room?.link)!;

  it("creates a code, shows who is linked, and unlinks", () => {
    start();
    fireEvent.click(screen.getByRole("button", { name: "Can't see a device?" }));
    fireEvent.click(screen.getByRole("button", { name: "Show a code" }));
    const code = useStore.getState().linkCode!;
    expect(screen.getByText(`${code.slice(0, 4)}-${code.slice(4)}`)).toBeTruthy();
    expect(screen.getByRole("img", { name: /QR code/ })).toBeTruthy();
    act(() => linkClient().onMessage({ type: "peers", peers: [otter] }));
    expect(screen.getByText("Here now: Quiet Otter.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Unlink this device" }));
    expect(useStore.getState()).toMatchObject({ linkCode: null, peers: [], linkedPeerIds: [] });
    expect(linkClient()).toBeUndefined();
  });

  it("accepts a typed code and explains a wrong one", () => {
    start();
    fireEvent.click(screen.getByRole("button", { name: "Can't see a device?" }));
    const field = screen.getByLabelText(/enter the code/);
    fireEvent.change(field, { target: { value: "abcd" } });
    fireEvent.submit(field);
    expect(screen.getByRole("alert").textContent).toMatch(/8 letters and numbers/);
    fireEvent.change(field, { target: { value: "abcd 2345" } });
    fireEvent.submit(field);
    expect(useStore.getState().linkCode).toBe("ABCD2345");
  });

  it("joins from an opened link only after a yes", () => {
    window.history.replaceState(null, "", "/#link=ABCD-2345");
    start();
    expect(window.location.hash).toBe("");
    expect(useStore.getState().linkCode).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useStore.getState().linkCode).toBeNull();

    window.history.replaceState(null, "", "/#link=ABCD-2345");
    fireEvent(window, new Event("hashchange"));
    fireEvent.click(screen.getByRole("button", { name: "Link device" }));
    expect(useStore.getState().linkCode).toBe("ABCD2345");
    expect(screen.getByRole("dialog", { name: "Linked devices" })).toBeTruthy();
  });
});
