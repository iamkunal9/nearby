import { create } from "zustand";
import {
  cleanDeviceName,
  detectDeviceType,
  initialDeviceName,
  readSetting,
  rememberDeviceName,
  writeSetting,
} from "../lib/device";
import { queueDownload, releaseWhenCopied } from "../lib/files";
import { parseLinkCode } from "../lib/link";
import type { DeviceType, PeerInfo } from "../lib/protocol";
import { isFinished } from "../lib/transferStatus";
import type { IncomingOffer, ReceivedFile, ReceivedText, Transfer } from "../lib/transferTypes";

interface InboxBase {
  id: string;
  peerId: string;
  peerName: string;
}

export interface InboxFile extends InboxBase {
  kind: "file";
  batchId: string;
  name: string;
  size: number;
  /** Null when the file already went to a place the user chose, named by savedTo. */
  blob: Blob | null;
  savedTo?: string;
  saved: boolean;
  /** When the browser was last handed the file; null if never. */
  savedAt: number | null;
  release: () => void;
}

export interface InboxNote extends InboxBase {
  kind: "text";
  content: string;
}

export type InboxItem = InboxFile | InboxNote;

const AUTO_DOWNLOAD_KEY = "p2p-auto-download";
const LINK_CODE_KEY = "p2p-link-code";

interface Store {
  myPeerId: string;
  /** Proves to the server that a reconnect under myPeerId is really us. Never shown or shared. */
  myToken: string;
  myDeviceName: string;
  myDeviceType: DeviceType;
  connected: boolean;
  peers: PeerInfo[];
  transfers: Record<string, Transfer>;
  /** Finished transfers whose outcome a peer's bubble still shows. */
  recentlyFinished: Record<string, true>;
  offers: IncomingOffer[];
  inbox: InboxItem[];
  autoDownload: boolean;
  /** Shared by devices that see each other on any network. Null when not linked. */
  linkCode: string | null;
  linkedPeerIds: string[];
  /** Short message shown on screen and read out. */
  notice: { id: number; text: string } | null;
  /** Read out only: the screen already shows it another way. */
  announcement: string;
  setConnected: (connected: boolean) => void;
  setPeers: (peers: PeerInfo[]) => void;
  addPeer: (peer: PeerInfo) => void;
  removePeer: (peerId: string) => void;
  upsertTransfer: (transfer: Transfer) => void;
  removeTransfers: (ids: string[]) => void;
  clearRecentlyFinished: (transferId: string) => void;
  addOffer: (offer: IncomingOffer) => void;
  removeOffer: (batchId: string) => void;
  addReceivedFile: (file: ReceivedFile) => void;
  addReceivedText: (text: ReceivedText) => void;
  markSaved: (itemId: string) => void;
  /** Also frees the storage behind removed files. */
  removeInboxItems: (itemIds: string[]) => void;
  setAutoDownload: (value: boolean) => void;
  setLinkCode: (code: string | null) => void;
  setLinkedPeerIds: (ids: string[]) => void;
  setDeviceName: (name: string) => void;
  notify: (text: string) => void;
  clearNotice: (id: number) => void;
  announce: (text: string) => void;
}

let nextNoticeId = 1;

function without<T>(record: Record<string, T>, ids: string[]): Record<string, T> {
  const next = { ...record };
  for (const id of ids) delete next[id];
  return next;
}

export const useStore = create<Store>((set, get) => ({
  myPeerId: crypto.randomUUID(),
  myToken: crypto.randomUUID(),
  myDeviceName: initialDeviceName(),
  myDeviceType: detectDeviceType(),
  connected: false,
  peers: [],
  transfers: {},
  recentlyFinished: {},
  offers: [],
  inbox: [],
  autoDownload: readSetting(AUTO_DOWNLOAD_KEY) === "true",
  linkCode: parseLinkCode(readSetting(LINK_CODE_KEY) ?? ""),
  linkedPeerIds: [],
  notice: null,
  announcement: "",
  setConnected: (connected) => set({ connected }),
  // Each reconnect sends the whole list again, in whatever order the server
  // holds it. Keeping known devices in place stops the screen reshuffling.
  setPeers: (peers) =>
    set((state) => {
      const incoming = new Map(peers.filter((p) => p.id !== state.myPeerId).map((p) => [p.id, p]));
      const kept = state.peers.flatMap((p) => incoming.get(p.id) ?? []);
      for (const peer of kept) incoming.delete(peer.id);
      return { peers: [...kept, ...incoming.values()] };
    }),
  addPeer: (peer) =>
    set((state) => {
      if (peer.id === state.myPeerId) return state;
      return {
        peers: state.peers.some((p) => p.id === peer.id)
          ? state.peers.map((p) => (p.id === peer.id ? peer : p))
          : [...state.peers, peer],
      };
    }),
  removePeer: (peerId) => set((state) => ({ peers: state.peers.filter((p) => p.id !== peerId) })),
  upsertTransfer: (transfer) =>
    set((state) => ({
      transfers: { ...state.transfers, [transfer.id]: transfer },
      recentlyFinished: isFinished(transfer)
        ? { ...state.recentlyFinished, [transfer.id]: true }
        : without(state.recentlyFinished, [transfer.id]),
    })),
  removeTransfers: (ids) =>
    set((state) => ({
      transfers: without(state.transfers, ids),
      recentlyFinished: without(state.recentlyFinished, ids),
    })),
  clearRecentlyFinished: (transferId) =>
    set((state) => ({ recentlyFinished: without(state.recentlyFinished, [transferId]) })),
  addOffer: (offer) =>
    set((state) => ({ offers: [...state.offers.filter((o) => o.batchId !== offer.batchId), offer] })),
  removeOffer: (batchId) => set((state) => ({ offers: state.offers.filter((o) => o.batchId !== batchId) })),
  addReceivedFile: ({ transferId, ...file }) =>
    set((state) => ({
      inbox: [...state.inbox, { ...file, id: transferId, kind: "file", saved: file.blob === null, savedAt: null }],
    })),
  addReceivedText: (text) => set((state) => ({ inbox: [...state.inbox, { ...text, kind: "text" }] })),
  markSaved: (itemId) =>
    set((state) => ({
      inbox: state.inbox.map((item) =>
        item.id === itemId && item.kind === "file" ? { ...item, saved: true, savedAt: Date.now() } : item
      ),
    })),
  removeInboxItems: (itemIds) => {
    const removing = new Set(itemIds);
    const removed = get().inbox.filter((item) => removing.has(item.id));
    set((state) => ({ inbox: state.inbox.filter((item) => !removing.has(item.id)) }));
    // A second call finds nothing, so each file is released exactly once.
    for (const item of removed) if (item.kind === "file") releaseWhenCopied(item.release, item.savedAt);
  },
  setAutoDownload: (value) => {
    writeSetting(AUTO_DOWNLOAD_KEY, String(value));
    set({ autoDownload: value });
  },
  setLinkCode: (linkCode) => {
    writeSetting(LINK_CODE_KEY, linkCode ?? "");
    set({ linkCode });
  },
  setLinkedPeerIds: (linkedPeerIds) => set({ linkedPeerIds }),
  setDeviceName: (value) => {
    const name = cleanDeviceName(value);
    if (!name || name === get().myDeviceName) return;
    rememberDeviceName(name);
    set({ myDeviceName: name });
  },
  notify: (text) => set({ notice: { id: nextNoticeId++, text } }),
  clearNotice: (id) => set((state) => (state.notice?.id === id ? { notice: null } : state)),
  announce: (text) => set({ announcement: text }),
}));

/** Hands a received file to the browser's downloads, in its turn. */
export function saveInboxFile({ id, blob, name }: InboxFile): void {
  if (!blob) return;
  queueDownload(
    blob,
    name,
    () => useStore.getState().markSaved(id),
    () => useStore.getState().inbox.some((item) => item.id === id)
  );
}
