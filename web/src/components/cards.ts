import { useMemo, useRef } from "react";
import type { Transfer } from "../lib/transferTypes";
import type { InboxFile, InboxItem, InboxNote } from "../store/useStore";

/** One batch from offer to saved: what still moves and what already arrived. */
export interface BatchCardData {
  id: string;
  peerId: string;
  peerName: string;
  direction: "send" | "receive";
  transfers: Transfer[];
  items: InboxFile[];
}

/** One file of a batch. Received files keep their row when the transfer behind them is forgotten. */
export interface CardFile {
  id: string;
  transfer?: Transfer;
  item?: InboxFile;
}

export function cardFiles({ transfers, items }: BatchCardData): CardFile[] {
  const received = new Set(items.map((item) => item.id));
  // Files arrive in order, so arrivals first keeps every row where it was.
  return [
    ...items.map((item) => ({ id: item.id, item })),
    ...transfers.filter((t) => !received.has(t.id)).map((transfer) => ({ id: transfer.id, transfer })),
  ];
}

/** Batches newest first: each one is there because the user just sent or accepted it. */
export function useCards(transfers: Record<string, Transfer>, inbox: InboxItem[], hiddenBatches: string) {
  const firstSeen = useRef(new Map<string, number>());

  return useMemo(() => {
    const hidden = new Set(hiddenBatches.split(" "));
    const batches = new Map<string, BatchCardData>();
    const notes: InboxNote[] = [];

    function cardFor(source: { batchId: string; peerId: string; peerName: string }, direction: "send" | "receive") {
      let card = batches.get(source.batchId);
      if (!card) {
        card = { id: source.batchId, peerId: source.peerId, peerName: source.peerName, direction, transfers: [], items: [] };
        batches.set(source.batchId, card);
        if (!firstSeen.current.has(card.id)) firstSeen.current.set(card.id, firstSeen.current.size);
      }
      return card;
    }

    for (const transfer of Object.values(transfers)) {
      if (hidden.has(transfer.batchId)) continue;
      if (transfer.direction === "receive") {
        // Refused by the user, or about to appear as a note of its own.
        if (transfer.status === "declined" || (transfer.kind === "text" && transfer.status !== "failed")) continue;
      }
      cardFor(transfer, transfer.direction).transfers.push(transfer);
    }
    for (const item of inbox) {
      if (item.kind === "text") notes.push(item);
      else cardFor(item, "receive").items.push(item);
    }

    const order = (card: BatchCardData) => firstSeen.current.get(card.id)!;
    return { batches: [...batches.values()].sort((a, b) => order(b) - order(a)), notes };
  }, [transfers, inbox, hiddenBatches]);
}
