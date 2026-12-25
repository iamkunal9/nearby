import type { PeerInfo, SignalPayload } from "./protocol";
import type { SaveDestination } from "./storageTypes";

export type TransferStatus =
  | "queued" // behind another transfer to the same peer
  | "connecting" // opening the WebRTC connection
  | "waiting" // offered, the receiver has not answered yet
  | "transferring"
  | "reconnecting" // interrupted part-way; continues by itself once the peer is reachable
  | "complete" // the receiver confirmed every byte
  | "failed"
  | "declined"
  | "cancelled";

export type FailureReason =
  | "offline" // no signaling connection
  | "connect-failed" // devices see each other but no direct path opened
  | "connection-lost"
  | "stalled"
  | "no-answer" // the receiver never accepted or declined
  | "unreadable" // e.g. a dropped folder, or the file changed on disk
  | "too-large"
  | "integrity" // received size does not match
  | "no-space" // the receiving device ran out of storage
  | "storage-error"; // the receiving device could not write the file

export interface Transfer {
  id: string;
  batchId: string;
  peerId: string;
  peerName: string;
  direction: "send" | "receive";
  kind: "file" | "text";
  name: string;
  size: number;
  bytesTransferred: number;
  bytesPerSecond: number;
  status: TransferStatus;
  reason?: FailureReason;
}

/** Files a peer wants to send. No bytes flow until acceptOffer. */
export interface IncomingOffer {
  batchId: string;
  peerId: string;
  peerName: string;
  files: { id: string; name: string; size: number; mimeType: string }[];
}

export interface ReceivedFile {
  transferId: string;
  peerId: string;
  peerName: string;
  batchId: string;
  name: string;
  size: number;
  /** Null when the bytes already went to a place the user chose; see savedTo. */
  blob: Blob | null;
  /** Folder or file name to show the user when blob is null. */
  savedTo?: string;
  /** Frees the disk space behind blob. Call when the user removes the item; safe to repeat. */
  release: () => void;
}

export interface ReceivedText {
  id: string;
  peerId: string;
  peerName: string;
  content: string;
}

export interface TransferManagerOptions {
  myPeerId: string;
  /** Returns false when the message could not be sent (offline). */
  sendSignal: (targetPeerId: string, data: SignalPayload) => boolean;
  peerName: (peerId: string) => string;
  /** Called with a fresh object on every change; progress is throttled. */
  onTransfer: (transfer: Transfer) => void;
  onOffer: (offer: IncomingOffer) => void;
  /** The offer is no longer answerable: sender cancelled, vanished or timed out. */
  onOfferClosed: (batchId: string) => void;
  onFile: (file: ReceivedFile) => void;
  /** Returns false when the note was not kept; it is then not confirmed to the sender. */
  onText: (text: ReceivedText) => boolean;
}

export interface TransferManager {
  /** Queues files. Never throws: outcomes arrive through onTransfer. */
  sendFiles(peer: PeerInfo, files: File[]): void;
  /** Resolves true once the receiver confirmed the note, false on failure. */
  sendText(peer: PeerInfo, content: string): Promise<boolean>;
  /** destination comes from chooseDestination; without one, files are kept for the inbox. */
  acceptOffer(batchId: string, destination?: SaveDestination): void;
  declineOffer(batchId: string): void;
  cancel(transferId: string): void;
  /**
   * Re-sends a failed, declined or cancelled outgoing transfer under the same id.
   * Continues from what the receiver still holds, if anything.
   */
  retry(transferId: string): void;
  /** Frees the sender's File reference once the UI drops a finished transfer. */
  forget(transferId: string): void;
  handleSignal(fromPeerId: string, data: SignalPayload): void;
  /** Signaling lost this peer. A transfer still flowing directly must survive it. */
  peerLeft(peerId: string): void;
  dispose(): void;
}

/** Implemented in ./transfers.ts. */
export type CreateTransferManager = (options: TransferManagerOptions) => TransferManager;
