import { useEffect, useMemo, useRef } from "react";
import { notifyReceived, playBlop } from "../lib/notifications";
import type { PeerInfo } from "../lib/protocol";
import { Rooms } from "../lib/rooms";
import { createTransferManager } from "../lib/transfers";
import { describeFailure, isFinished } from "../lib/transferStatus";
import type { SaveDestination } from "../lib/storageTypes";
import type { Transfer, TransferManager } from "../lib/transferTypes";
import { saveInboxFile, useStore } from "../store/useStore";

const SIGNALING_URL = `${window.location.origin.replace(/^http/, "ws")}/room`;
const OUTCOME_VISIBLE_MS = 4000;
const CARD_HEADLINE_HEIGHT = 72;
const MAX_WAITING_NOTES = 200;
const MAX_WAITING_NOTES_LENGTH = 20_000_000;

function plural(count: number, noun: string): string {
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
}

/** Notes arrive unasked, so someone could otherwise fill this tab's memory with them. */
function hasRoomForNote(content: string): boolean {
  const notes = useStore.getState().inbox.filter((item) => item.kind === "text");
  const length = notes.reduce((sum, note) => sum + note.content.length, content.length);
  return notes.length < MAX_WAITING_NOTES && length <= MAX_WAITING_NOTES_LENGTH;
}

/** What to read out when a batch ends. Null when it was the user's own doing. */
function describeOutcome(batch: Transfer[]): string | null {
  const { direction, kind, peerName, name } = batch[0];
  const failed = batch.filter((t) => t.status === "failed");
  if (failed.length > 0) {
    const what = failed.length === 1 ? failed[0].name : `${failed.length} of ${plural(batch.length, "file")}`;
    return `${kind === "text" ? "Note" : what} failed. ${describeFailure(failed[0])}`;
  }
  const done = batch.filter((t) => t.status === "complete");
  if (done.length > 0) {
    const what = kind === "text" ? "Note" : done.length === 1 ? (done[0].name ?? name) : plural(done.length, "file");
    return direction === "send" ? `${what} sent to ${peerName}.` : `${what} received from ${peerName}.`;
  }
  if (direction === "send" && batch.some((t) => t.status === "declined")) return `${peerName} declined.`;
  return null;
}

/** The result is already elsewhere: in the inbox, or refused by the user. */
function needsNoRecord(transfer: Transfer): boolean {
  if (transfer.status === "declined") return transfer.direction === "receive";
  return transfer.status === "complete" && (transfer.direction === "receive" || transfer.kind === "text");
}

/** Whether the card about this batch or note can be seen, not just whether it exists. */
function isCardOnScreen(cardId: string): boolean {
  if (document.querySelector('[aria-modal="true"]')) return false;
  const card = Array.from(document.querySelectorAll<HTMLElement>("[data-card]")).find((el) => el.dataset.card === cardId);
  const panel = card?.closest("aside");
  if (!card || !panel) return false;
  // Offsets, unlike rectangles, ignore the panel still sliding in. The first
  // lines say what happened; the rest may be cut off.
  const top = card.offsetTop - panel.scrollTop;
  return card.offsetHeight > 0 && top >= -8 && top + CARD_HEADLINE_HEIGHT <= panel.clientHeight;
}

/** Reads out what happened, and shows it only if the screen doesn't already. */
function report(text: string, cardId: string): void {
  // The card has to be drawn before it can be looked for.
  window.setTimeout(() => {
    const { announce, notify } = useStore.getState();
    (isCardOnScreen(cardId) ? announce : notify)(text);
  }, 60);
}

/** Owns the connection for the life of the page and feeds its events into the store. */
export function useNearby() {
  const roomsRef = useRef<Rooms | null>(null);
  const managerRef = useRef<TransferManager | null>(null);
  const deviceName = useStore((state) => state.myDeviceName);
  const linkCode = useStore((state) => state.linkCode);

  useEffect(() => {
    const store = useStore.getState();
    const { myPeerId, myToken, myDeviceName, myDeviceType } = store;
    // Transfers outlive a peer's presence, and their messages still need a name.
    const names = new Map<string, string>();
    const timers = new Map<string, number>();

    const rooms = new Rooms(SIGNALING_URL, myPeerId, myDeviceName, {
      token: myToken,
      deviceType: myDeviceType,
    });

    const manager = createTransferManager({
      myPeerId,
      sendSignal: (target, data) => rooms.send({ type: "signal", target, data }),
      peerName: (peerId) => names.get(peerId) ?? "Unknown device",
      onTransfer: handleTransfer,
      onOffer: (offer) => {
        store.addOffer(offer);
        playBlop();
        notifyReceived("Incoming files", `${offer.peerName} wants to send you ${plural(offer.files.length, "file")}`);
      },
      onOfferClosed: (batchId) => {
        const offer = useStore.getState().offers.find((o) => o.batchId === batchId);
        store.removeOffer(batchId);
        if (offer) store.notify(`${offer.peerName} is no longer offering those files.`);
      },
      onFile: (file) => {
        // Store first: nothing after this line may cost the user the file.
        store.addReceivedFile(file);
        const { autoDownload, inbox } = useStore.getState();
        const item = inbox.at(-1);
        if (autoDownload && item?.kind === "file") saveInboxFile(item);
      },
      onText: (text) => {
        if (!hasRoomForNote(text.content)) {
          store.notify("A note was refused because too many are waiting. Remove some to receive more.");
          return false;
        }
        store.addReceivedText(text);
        report(`Note received from ${text.peerName}.`, text.id);
        playBlop();
        notifyReceived("Note received", `From ${text.peerName}`);
        return true;
      },
    });

    function handleTransfer(transfer: Transfer) {
      const previous = useStore.getState().transfers[transfer.id];
      store.upsertTransfer(transfer);
      if (previous?.status === transfer.status) return;

      window.clearTimeout(timers.get(transfer.id));
      timers.delete(transfer.id);
      if (!isFinished(transfer)) return;

      const batch = batchOf(transfer);
      if (batch.every(isFinished) && !(transfer.kind === "text" && transfer.direction === "receive")) {
        const outcome = describeOutcome(batch);
        if (outcome) report(outcome, transfer.batchId);
        // Once per batch: hundreds of small files must not mean hundreds of sounds.
        if (outcome && transfer.direction === "receive" && batch.some((t) => t.status === "complete")) {
          playBlop();
          notifyReceived(batch.length === 1 ? "File received" : "Files received", outcome);
        }
      }
      timers.set(transfer.id, window.setTimeout(() => settle(transfer), OUTCOME_VISIBLE_MS));
    }

    function batchOf(transfer: Transfer): Transfer[] {
      return Object.values(useStore.getState().transfers).filter((t) => t.batchId === transfer.batchId);
    }

    function settle(transfer: Transfer) {
      timers.delete(transfer.id);
      store.clearRecentlyFinished(transfer.id);
      const batch = batchOf(transfer);
      // Dropping rows one by one would make "3 of 10 done" count backwards.
      if (!batch.every(isFinished)) return;
      const ids = batch.filter(needsNoRecord).map((t) => t.id);
      ids.forEach((id) => manager.forget(id));
      store.removeTransfers(ids);
    }

    rooms.onStatus = () => store.setConnected(rooms.isOpen());
    rooms.onLinkedPeers = store.setLinkedPeerIds;
    rooms.onMessage = (message) => {
      switch (message.type) {
        case "peers":
          message.peers.forEach((peer) => names.set(peer.id, peer.name));
          store.setPeers(message.peers);
          break;
        case "peer-joined":
          names.set(message.peer.id, message.peer.name);
          store.addPeer(message.peer);
          break;
        case "peer-left":
          store.removePeer(message.peerId);
          manager.peerLeft(message.peerId);
          break;
        case "signal":
          manager.handleSignal(message.from, message.data);
          break;
      }
    };

    function reconnect() {
      if (document.visibilityState === "visible") rooms.reconnectNow();
    }
    document.addEventListener("visibilitychange", reconnect);
    window.addEventListener("online", reconnect);

    roomsRef.current = rooms;
    managerRef.current = manager;
    rooms.setLinkCode(store.linkCode);
    rooms.connect();

    return () => {
      document.removeEventListener("visibilitychange", reconnect);
      window.removeEventListener("online", reconnect);
      timers.forEach((timer) => window.clearTimeout(timer));
      // The closed socket reports in later, by when a remount may own the store.
      rooms.onStatus = rooms.onLinkedPeers = rooms.onMessage = () => {};
      rooms.close();
      manager.dispose();
      roomsRef.current = null;
      managerRef.current = null;
    };
  }, []);

  const connectedName = useRef(deviceName);
  useEffect(() => {
    if (connectedName.current === deviceName) return;
    connectedName.current = deviceName;
    roomsRef.current?.setDeviceName(deviceName);
  }, [deviceName]);

  useEffect(() => roomsRef.current?.setLinkCode(linkCode), [linkCode]);

  return useMemo(
    () => ({
      sendFiles: (peer: PeerInfo, files: File[]) => managerRef.current?.sendFiles(peer, files),
      sendText: (peer: PeerInfo, content: string) => managerRef.current?.sendText(peer, content) ?? Promise.resolve(false),
      acceptOffer: (batchId: string, destination?: SaveDestination) => {
        useStore.getState().removeOffer(batchId);
        if (destination) managerRef.current?.acceptOffer(batchId, destination);
        else managerRef.current?.acceptOffer(batchId);
      },
      declineOffer: (batchId: string) => {
        useStore.getState().removeOffer(batchId);
        managerRef.current?.declineOffer(batchId);
      },
      // Last first, or cancelling the running file would briefly start the next.
      cancel: (ids: string[]) => [...ids].reverse().forEach((id) => managerRef.current?.cancel(id)),
      retry: (ids: string[]) => ids.forEach((id) => managerRef.current?.retry(id)),
      dismiss: (ids: string[]) => {
        ids.forEach((id) => managerRef.current?.forget(id));
        useStore.getState().removeTransfers(ids);
      },
    }),
    []
  );
}
