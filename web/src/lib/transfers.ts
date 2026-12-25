import { startAwakeTicker, startDeadline } from "./deadline";
import { FileSink, type StorageFailure } from "./fileSink";
import type { PeerInfo, SignalPayload } from "./protocol";
import { getDisk, openStorage, type OpenStorage } from "./storage";
import type { SaveDestination } from "./storageTypes";
import type {
  FailureReason,
  Transfer,
  TransferManager,
  TransferManagerOptions,
  ReceivedText,
  TransferStatus,
} from "./transferTypes";
import { type LinkDownReason, MAX_PENDING_CANDIDATES, PeerLink } from "./webrtc";
import {
  type AcceptedFile,
  type CancelReason,
  CHUNK_SIZE,
  type ControlMessage,
  decodeChunk,
  encodeChunk,
  encodeControl,
  FILES_PER_ACCEPT_MESSAGE,
  FILES_PER_OFFER_MESSAGE,
  MAX_FILES_PER_BATCH,
  MAX_TEXT_BYTES,
  type OfferedFile,
  parseControl,
  sanitizeFileName,
  sanitizeMimeType,
  TEXT_CHUNK_LENGTH,
  versionOf,
  WIRE_VERSION,
} from "./wire";

/** Nothing at all heard from the peer while a transfer is under way. */
export const STALL_TIMEOUT_MS = 30_000;
/** How long the receiver has to accept or decline. */
export const ANSWER_TIMEOUT_MS = 120_000;
export const READ_PROBE_TIMEOUT_MS = 120_000;
/** Peers running an older version of this app open a channel and then never say hello. */
export const HELLO_TIMEOUT_MS = 10_000;
/** How long an interrupted transfer tries to continue by itself. */
export const RESUME_WINDOW_MS = 120_000;
/**
 * Firefox cuts signaling before a page can say goodbye. A peer that hung up and
 * then also left the room gets this long to turn up again.
 */
export const HUNG_UP_WINDOW_MS = 15_000;
/** How long a failed file is kept so that "Try again" can continue from it. */
export const PARTIAL_KEPT_MS = 600_000;
/** One write that takes longer than this is not going to end. */
export const DISK_TIMEOUT_MS = 120_000;
/** 10 MB/s, about the slowest disk worth waiting for. */
const MIN_FINISH_BYTES_PER_MS = 10_000;

/** Doubles from the first to the second between attempts to reconnect. */
const RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 5000;
/** The peer may not have been reachable through signaling when the last copy went out. */
const REPEAT_OFFER_MS = 2000;
/** A link that held this long was a real connection, so the next outage starts afresh. */
const STABLE_LINK_MS = 10_000;

const PROGRESS_INTERVAL_MS = 150;
const RATE_WINDOW_MS = 3000;

/** Bytes read from disk at a time; much cheaper than one read per chunk. */
const READ_BLOCK_SIZE = CHUNK_SIZE * 16;
/** How many places of a file are compared before it is called complete, and how much at each. */
const SAMPLES_PER_FILE = 16;
const SAMPLE_BYTES = 1024;
/**
 * Bytes on their way that the receiver has not stored yet. This is all that
 * bounds its memory: the browser queues incoming messages without limit, and
 * so do we while the disk is busy.
 */
export const MAX_UNCONFIRMED_BYTES = 8 * 1_048_576;
const CONFIRM_EVERY_BYTES = 262_144;
const CONFIRM_EVERY_MS = 200;

/** Undecided or unfinished ones. Our own sender keeps one batch in play per peer. */
const MAX_BATCHES_PER_PEER = 4;
/** Remembered in all, including ended ones that could still be asked about. */
const MAX_RECORDS_PER_PEER = 16;
const MAX_EARLY_SESSIONS = 4;
const MAX_SESSION_LENGTH = 64;
const GOODBYE = "bye-";

const FINAL_STATUSES: readonly TransferStatus[] = ["complete", "failed", "declined", "cancelled"];

/** A transfer as the UI sees it, plus what is needed to throttle its progress. */
class Tracked {
  private samples: { at: number; bytes: number }[] = [];
  private lastEmit = 0;

  constructor(
    readonly transfer: Transfer,
    private emit: (transfer: Transfer) => void
  ) {}

  get done(): boolean {
    return FINAL_STATUSES.includes(this.transfer.status);
  }

  set(status: TransferStatus, reason?: FailureReason): void {
    if (this.done || (this.transfer.status === status && !reason)) return;
    this.transfer.status = status;
    this.transfer.reason = reason;
    if (status === "transferring") this.samples = [{ at: Date.now(), bytes: this.transfer.bytesTransferred }];
    if (status === "complete") this.transfer.bytesTransferred = this.transfer.size;
    if (status !== "transferring") this.transfer.bytesPerSecond = 0;
    this.publish();
  }

  publish(): void {
    this.lastEmit = Date.now();
    this.emit({ ...this.transfer });
  }

  /** Where a resumed transfer continues. Call before set("transferring"). */
  startAt(bytes: number): void {
    if (!this.done) this.transfer.bytesTransferred = bytes;
  }

  progress(bytes: number): void {
    if (this.done) return;
    this.transfer.bytesTransferred = bytes;
    const now = Date.now();
    if (now - this.lastEmit < PROGRESS_INTERVAL_MS) return;
    this.samples.push({ at: now, bytes });
    while (this.samples.length > 2 && now - this.samples[1].at >= RATE_WINDOW_MS) this.samples.shift();
    const oldest = this.samples[0];
    if (now > oldest.at) this.transfer.bytesPerSecond = Math.round(((bytes - oldest.bytes) * 1000) / (now - oldest.at));
    this.publish();
  }
}

/** One attempt at sending a file. A retry makes a new one, so a leftover loop can never revive it. */
interface OutFile {
  tracked: Tracked;
  file: File;
  peer: PeerInfo;
  /** Names the file to the receiver, across reconnects and retries. */
  wireId: string;
  /** Tells the receiver a retry by the user from a repeat after a reconnect. */
  attempt: number;
  /** The most the receiver can possibly have stored. */
  sentBytes: number;
  sentAll: boolean;
  /** What was read at a few places, to notice when the file changes on disk. */
  samples: { at: number; bytes: Uint8Array }[];
  /** Set for good once the receiver agreed to this file. */
  accepted: boolean;
  /** Where to start on the current connection; null until the receiver has said so. */
  offset: number | null;
}

interface OutBatch {
  batchId: string;
  files: OutFile[];
  /** The offer has gone out at least once; from then on the file list is fixed. */
  offered: boolean;
  /** The connection that carried the latest offer. */
  conn: Connection | null;
  unansweredMs: number;
}

/** The file whose bytes are on the wire right now. */
interface OutStream {
  id: number;
  file: OutFile;
  sent: number;
  confirmed: number;
  ended: boolean;
}

interface OutText {
  tracked: Tracked;
  peer: PeerInfo;
  content: string;
  sentOn: { conn: Connection; wireId: number } | null;
  settle: (delivered: boolean) => void;
}

interface InFile {
  id: string;
  batchId: string;
  offered: OfferedFile;
  /**
   * failed: may continue from the partial in `sink`; the user has agreed to it.
   * refused: declined or cancelled here, which only a new attempt can undo.
   */
  state: "offered" | "wanted" | "finishing" | "complete" | "failed" | "refused";
  /** Why we ended it. Repeated to a sender that was away when it happened. */
  verdict: CancelReason | null;
  /** Created on accept; until then the offer is all the UI knows. */
  tracked: Tracked | null;
  destination: SaveDestination | undefined;
  sink: FileSink | null;
  finished: Promise<void> | null;
  /** How long the disk has been working on the same write. */
  diskMs: number;
}

/** What a peer offered under one id. Outlives connections, so transfers can be resumed. */
interface InBatch {
  peer: Peer;
  wireId: string;
  files: Map<string, InFile>;
  /** Parts of an offer that is still coming in. */
  arriving: OfferedFile[] | null;
  /** Counts down once nothing is expected any more. */
  expiresInMs: number | null;
}

/** Waits for the user's decision. Usually a whole batch. */
interface OpenOffer {
  batchId: string;
  batch: InBatch;
  files: InFile[];
}

interface InStream {
  id: number;
  batch: InBatch;
  file: InFile;
  sink: FileSink;
  confirmed: number;
  confirmedAt: number;
}

interface InText {
  id: number;
  parts: string[];
  length: number;
}

/** A link plus everything whose meaning ends with it. */
interface Connection {
  peer: Peer;
  link: PeerLink;
  /** Both sides have said hello. */
  ready: boolean;
  openMs: number;
  repeatOfferMs: number;
  nextStream: number;
  nextText: number;
  outStream: OutStream | null;
  /** Turned away; its remaining parts are ignored. */
  refusedBatch: string | null;
  inStream: InStream | null;
  lastInStream: number;
  inText: InText | null;
  silentMs: number;
}

interface Peer {
  id: string;
  conn: Connection | null;
  /** Candidates that overtook the offer they belong to. */
  early: Map<string, RTCIceCandidateInit[]>;
  /** Signaling says the peer is gone; close the link once it is idle. */
  left: boolean;
  batches: OutBatch[];
  activeBatch: OutBatch | null;
  texts: OutText[];
  activeText: OutText | null;
  sendingBatches: boolean;
  sendingTexts: boolean;
  /** Our cancels that the peer has not confirmed, by file. */
  cancels: Map<string, ControlMessage>;
  inBatches: Map<string, InBatch>;
  /** Files received in full that are still being stored. */
  finishing: Set<FileSink>;
  /** Which page load of the peer we were last connected to. */
  page: string | null;
  /** Set while something waits to be resumed and there is no working connection. */
  outage: { reason: FailureReason; closedByPeer: boolean; goneMs: number } | null;
  /** What is left of the resume window. Refilled by progress, not by merely connecting. */
  windowMs: number;
  attempts: number;
  retryInMs: number;
  reconnecting: boolean;
  stopTicker: (() => void) | null;
  /** Woken on every state change; the send loops wait here and re-check. */
  waiters: (() => void)[];
}

class Manager implements TransferManager {
  private peers = new Map<string, Peer>();
  private outgoing = new Map<string, OutFile | OutText>();
  private incoming = new Map<string, { batch: InBatch; file: InFile }>();
  private offers = new Map<string, OpenOffer>();
  /** Finished files whose bytes we still hold for the UI. */
  private kept = new Set<FileSink>();
  private page = randomId();
  private disposed = false;
  private options: TransferManagerOptions;

  constructor(
    options: TransferManagerOptions,
    private openStorage: OpenStorage
  ) {
    // A throwing UI callback must not derail the protocol half way through.
    this.options = {
      ...options,
      onTransfer: guarded(options.onTransfer),
      onOffer: guarded(options.onOffer),
      onOfferClosed: guarded(options.onOfferClosed),
      onFile: guarded(options.onFile),
      onText: (text) => {
        let kept = false;
        guarded((note: ReceivedText) => (kept = options.onText(note)))(text);
        return kept;
      },
    };
    if (typeof window !== "undefined") window.addEventListener("pagehide", this.handlePageHide);
    // Clears what earlier visits left behind, and has storage ready in time.
    void getDisk();
  }

  // --- Public API ---

  sendFiles(peer: PeerInfo, files: File[]): void {
    if (this.disposed) return;
    for (let start = 0; start < files.length; start += MAX_FILES_PER_BATCH) {
      const batchId = randomId();
      const batch = files.slice(start, start + MAX_FILES_PER_BATCH).map((file): OutFile => {
        const tracked = this.track(randomId(), batchId, peer, "send", "file", file.name, file.size);
        return newOutFile(tracked, file, peer);
      });
      this.enqueueFiles(peer, batchId, batch);
    }
  }

  sendText(peer: PeerInfo, content: string): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    return new Promise((settle) => {
      const size = new TextEncoder().encode(content).byteLength;
      const tracked = this.track(randomId(), randomId(), peer, "send", "text", "Note", size);
      this.enqueueText({ tracked, peer, content, sentOn: null, settle });
    });
  }

  acceptOffer(batchId: string, destination?: SaveDestination): void {
    const offer = this.offers.get(batchId);
    if (!offer) return;
    this.offers.delete(batchId);
    const { batch, files } = offer;
    const { peer } = batch;
    for (const file of files) {
      file.destination = destination;
      this.expectInFile(batch, file);
    }
    if (!peer.conn?.ready) return;
    peer.conn.silentMs = 0;
    void this.sendAccept(peer.conn, batch, files);
  }

  declineOffer(batchId: string): void {
    const offer = this.offers.get(batchId);
    if (!offer) return;
    this.offers.delete(batchId);
    for (const file of offer.files) {
      file.state = "refused";
      file.verdict = "declined";
    }
    const { peer, wireId } = offer.batch;
    if (peer.conn?.ready) this.send(peer.conn, { t: "decline", batch: wireId });
    this.settleInBatch(offer.batch);
  }

  cancel(transferId: string): void {
    const out = this.outgoing.get(transferId);
    if (out && !out.tracked.done) {
      if ("file" in out) {
        this.abortOutFile(out, "user");
        out.tracked.set("cancelled");
      } else {
        this.finishText(out, "cancelled");
      }
      this.wake(out.peer.id);
      return;
    }
    const entry = this.incoming.get(transferId);
    if (entry) this.abortInFile(entry.batch, entry.file, "user");
  }

  retry(transferId: string): void {
    const previous = this.outgoing.get(transferId);
    if (this.disposed || !previous?.tracked.done || previous.tracked.transfer.status === "complete") return;
    const { batchId, kind, name, size, status, reason } = previous.tracked.transfer;
    const { peer } = previous;
    const tracked = this.track(transferId, batchId, peer, "send", kind, name, size);
    if (!("file" in previous)) {
      this.enqueueText({ tracked, peer, content: previous.content, sentOn: null, settle: () => {} });
      return;
    }
    const file = newOutFile(tracked, previous.file, peer);
    // After a failure the receiver may hold a part of it and need not be asked
    // again. A cancel or decline was final, so this is a new file to them, and
    // so is one whose content may not be what they have a part of.
    if (status === "failed" && reason !== "unreadable") {
      const { wireId, attempt, sentBytes, sentAll, samples } = previous;
      Object.assign(file, { wireId, attempt: attempt + 1, sentBytes, sentAll, samples });
    }
    this.enqueueFiles(peer, batchId, [file]);
  }

  forget(transferId: string): void {
    if (this.outgoing.get(transferId)?.tracked.done) this.outgoing.delete(transferId);
  }

  handleSignal(fromPeerId: string, data: SignalPayload): void {
    if (this.disposed || !isSignal(data)) return;
    const peer = this.peer(fromPeerId);
    if (data.kind === "ice-candidate" && isGoodbye(data.candidate)) {
      if (data.candidate.usernameFragment === GOODBYE + peer.page) this.endPeer(peer, "connection-lost");
      return;
    }
    peer.left = false;
    if (peer.retryInMs > 0) {
      // The peer is back, so there is no point in waiting any longer.
      peer.retryInMs = 0;
      this.wake(peer.id);
    }
    const link = peer.conn?.link;

    if (data.kind === "ice-candidate") {
      if (link?.session === data.session) link.addCandidate(data.candidate);
      else keepEarlyCandidate(peer, data.session, data.candidate);
      return;
    }
    if (data.kind === "answer") {
      if (link?.session === data.session) void link.acceptAnswer(data.sdp);
      return;
    }

    if (link?.session === data.session) {
      // A repeated offer means the peer is still waiting for our answer.
      if (!link.isOpen) link.sendDescription();
      return;
    }
    if (link?.awaitingAnswer && this.options.myPeerId < fromPeerId) {
      // Both sides offered at once: the lower id's offer stands. Repeat it in
      // case the peer never got it and is not about to yield.
      link.sendDescription();
      return;
    }
    // The peer has rebuilt, or its offer beat ours. What was under way on the
    // old link resumes on the new one.
    this.dropConnection(peer, "connection-lost");
    const conn = this.openConnection(peer, data.session);
    if (!conn) return;
    for (const candidate of peer.early.get(data.session) ?? []) conn.link.addCandidate(candidate);
    peer.early.clear();
    void conn.link.answer(data.sdp);
  }

  peerLeft(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.left = true;
    this.closeIfUnneeded(peer);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof window !== "undefined") window.removeEventListener("pagehide", this.handlePageHide);
    this.dropEverything();
    for (const sink of this.kept) sink.release(true);
    this.kept.clear();
    this.peers.clear();
    this.outgoing.clear();
    this.incoming.clear();
  }

  // --- Connections ---

  /** Tells the other side at once that waiting for this page is pointless. */
  private handlePageHide = (): void => this.dropEverything();

  private dropEverything(): void {
    for (const peer of [...this.peers.values()]) {
      const { conn } = peer;
      if (conn?.ready) this.send(conn, { t: "bye" });
      // The channel may be down, or a megabyte of file ahead of that message.
      // Signaling only relays connection setup, so this passes as a candidate.
      if (peer.page !== null && (conn || peer.outage)) {
        this.signal(peer, {
          kind: "ice-candidate",
          candidate: { candidate: "", usernameFragment: GOODBYE + this.page },
          session: conn?.link.session ?? randomId(),
        });
      }
      this.endPeer(peer, "connection-lost");
    }
  }

  private signal(peer: Peer, data: SignalPayload): boolean {
    try {
      return this.options.sendSignal(peer.id, data);
    } catch {
      return false;
    }
  }

  private peer(id: string): Peer {
    let peer = this.peers.get(id);
    if (!peer) {
      peer = {
        id,
        conn: null,
        early: new Map(),
        left: false,
        batches: [],
        activeBatch: null,
        texts: [],
        activeText: null,
        sendingBatches: false,
        sendingTexts: false,
        cancels: new Map(),
        inBatches: new Map(),
        finishing: new Set(),
        page: null,
        outage: null,
        windowMs: RESUME_WINDOW_MS,
        attempts: 0,
        retryInMs: 0,
        reconnecting: false,
        stopTicker: null,
        waiters: [],
      };
      this.peers.set(id, peer);
    }
    return peer;
  }

  private openConnection(peer: Peer, session: string): Connection | null {
    let link: PeerLink;
    try {
      link = new PeerLink(session, {
        signal: (data) => this.signal(peer, data),
        open: () => {
          conn.silentMs = 0;
          this.send(conn, { t: "hello", page: this.page });
        },
        message: (data) => this.handleMessage(peer, conn, data),
        drain: () => this.wake(peer.id),
        down: (reason, closedByPeer) => {
          if (peer.conn === conn) this.dropConnection(peer, reason, closedByPeer);
        },
      });
    } catch {
      if (peer.outage) peer.retryInMs = MAX_RETRY_DELAY_MS;
      else this.failQueued(peer, "connect-failed");
      return null;
    }
    const conn: Connection = {
      peer,
      link,
      ready: false,
      openMs: 0,
      repeatOfferMs: 0,
      nextStream: 0,
      nextText: 0,
      outStream: null,
      refusedBatch: null,
      inStream: null,
      lastInStream: -1,
      inText: null,
      silentMs: 0,
    };
    peer.conn = conn;
    this.keepTicking(peer);
    return conn;
  }

  private keepTicking(peer: Peer): void {
    peer.stopTicker ??= startAwakeTicker((elapsed) => {
      this.tick(peer, elapsed);
      if (peer.conn || peer.outage || peer.inBatches.size > 0) return;
      peer.stopTicker?.();
      peer.stopTicker = null;
    });
  }

  private tick(peer: Peer, elapsed: number): void {
    if (peer.conn) this.tickConnection(peer, peer.conn, elapsed);
    if (peer.outage) {
      const { outage } = peer;
      peer.windowMs -= elapsed;
      outage.goneMs = outage.closedByPeer && peer.left ? outage.goneMs + elapsed : 0;
      if (peer.windowMs <= 0 || outage.goneMs >= HUNG_UP_WINDOW_MS) this.giveUp(peer);
    }
    if (peer.retryInMs > 0) {
      peer.retryInMs -= elapsed;
      if (peer.retryInMs <= 0) this.wake(peer.id);
    }
    this.tickAnswer(peer, elapsed);
    for (const batch of [...peer.inBatches.values()]) {
      if (batch.expiresInMs === null) continue;
      batch.expiresInMs -= elapsed;
      if (batch.expiresInMs <= 0) this.dropInBatch(batch);
    }
    this.closeIfUnneeded(peer);
  }

  private tickConnection(peer: Peer, conn: Connection, elapsed: number): void {
    if (!conn.link.isOpen) {
      conn.repeatOfferMs += elapsed;
      if (conn.link.awaitingAnswer && conn.repeatOfferMs >= REPEAT_OFFER_MS) {
        conn.repeatOfferMs = 0;
        conn.link.sendDescription();
      }
      return;
    }
    conn.openMs += elapsed;
    if (!conn.ready) {
      if (conn.openMs >= HELLO_TIMEOUT_MS) this.dropConnection(peer, "connect-failed");
      return;
    }
    // While data is owed, only data counts: a link can open again and again and
    // still carry nothing.
    if (conn.openMs >= STABLE_LINK_MS && !this.isMovingData(peer, conn)) this.noteProgress(peer);

    if (this.tickDisk(peer, elapsed)) {
      // Our silence would look like a dead link, and theirs only means that
      // their window is full. Any message will do.
      this.send(conn, { t: "progress", stream: 0, bytes: 0 });
      conn.silentMs = 0;
      return;
    }
    conn.silentMs = this.isMovingData(peer, conn) ? conn.silentMs + elapsed : 0;
    if (conn.silentMs >= STALL_TIMEOUT_MS) this.dropConnection(peer, "stalled");
  }

  /** Returns true while the disk owes us an answer. */
  private tickDisk(peer: Peer, elapsed: number): boolean {
    let busy = false;
    for (const batch of peer.inBatches.values()) {
      for (const file of batch.files.values()) {
        if (!file.sink?.isBusy) {
          file.diskMs = 0;
          continue;
        }
        busy = true;
        file.diskMs += elapsed;
        // Making a file final can include a virus scan of all of it.
        const limit = DISK_TIMEOUT_MS + (file.state === "finishing" ? file.offered.size / MIN_FINISH_BYTES_PER_MS : 0);
        if (file.diskMs >= limit && (file.state === "wanted" || file.state === "finishing")) {
          this.abortInFile(batch, file, "storage-error");
        }
      }
    }
    return busy;
  }

  private tickAnswer(peer: Peer, elapsed: number): void {
    const batch = peer.activeBatch;
    if (!batch?.offered) return;
    const undecided = batch.files.filter((file) => !file.tracked.done && !file.accepted);
    if (undecided.length === 0) return;
    batch.unansweredMs += elapsed;
    if (batch.unansweredMs < ANSWER_TIMEOUT_MS) return;
    for (const file of undecided) {
      this.abortOutFile(file, "no-answer");
      file.tracked.set("failed", "no-answer");
    }
    this.wake(peer.id);
  }

  /** True while the peer owes us bytes or confirmations, i.e. silence is a bad sign. */
  private isMovingData(peer: Peer, conn: Connection): boolean {
    if (conn.outStream || peer.cancels.size > 0 || peer.activeText?.sentOn?.conn === conn) return true;
    // Files agreed to earlier are answered without asking the user again.
    if (peer.activeBatch?.files.some((file) => file.accepted && file.offset === null && !file.tracked.done)) return true;
    for (const batch of peer.inBatches.values()) {
      for (const file of batch.files.values()) if (file.state === "wanted") return true;
    }
    return false;
  }

  private isInUse(peer: Peer, conn: Connection): boolean {
    return (
      peer.activeBatch?.conn === conn ||
      peer.activeText?.sentOn?.conn === conn ||
      peer.cancels.size > 0 ||
      [...peer.inBatches.values()].some(isInPlay)
    );
  }

  private closeIfUnneeded(peer: Peer): void {
    if (!peer.left || peer.activeBatch || peer.activeText || peer.batches.length || peer.texts.length) return;
    if (peer.outage || peer.cancels.size > 0 || [...peer.inBatches.values()].some(isInPlay)) return;
    this.closeConnection(peer);
    // Kept for as long as the peer could come back for a partial file.
    if (peer.inBatches.size === 0) this.peers.delete(peer.id);
  }

  private closeConnection(peer: Peer): void {
    const conn = peer.conn;
    if (!conn) return;
    peer.conn = null;
    conn.link.close();
    conn.outStream = null;
    conn.inStream = null;
    conn.inText = null;
  }

  /** Something the peer takes part in is unfinished, so losing the link is an interruption. */
  private hasUnfinished(peer: Peer): boolean {
    const { activeBatch: batch } = peer;
    if (batch?.offered && batch.files.some((file) => !file.tracked.done)) return true;
    return peer.cancels.size > 0 || [...peer.inBatches.values()].some(isInPlay);
  }

  /** The link is gone for good. What depended on it waits for the next one. */
  private dropConnection(peer: Peer, reason: LinkDownReason, closedByPeer = false): void {
    const conn = peer.conn;
    if (!conn) return;
    this.closeConnection(peer);
    for (const batch of peer.inBatches.values()) {
      if (!batch.arriving) continue;
      batch.arriving = null;
      this.settleInBatch(batch);
    }
    // Whether a note arrived is unknown, and sending it twice would show it twice.
    if (peer.activeText?.sentOn?.conn === conn) this.finishText(peer.activeText, "failed", reason);

    if (!this.hasUnfinished(peer)) {
      // Without a route to the peer, the queue would only fail one timeout at a time.
      if (reason === "offline" || reason === "connect-failed") this.failQueued(peer, reason);
      this.wake(peer.id);
      return;
    }
    // Later attempts fail for reasons that say less about what went wrong.
    peer.outage ??= { reason, closedByPeer, goneMs: 0 };
    if (reason === "stalled") {
      peer.windowMs -= STALL_TIMEOUT_MS;
      if (peer.windowMs <= 0) return this.giveUp(peer);
    }
    peer.retryInMs = peer.attempts === 0 ? 0 : Math.min(RETRY_DELAY_MS * 2 ** (peer.attempts - 1), MAX_RETRY_DELAY_MS);
    peer.attempts++;
    if (peer.activeBatch?.offered) {
      for (const file of peer.activeBatch.files) {
        file.offset = null;
        file.tracked.set(file.accepted ? "reconnecting" : "connecting");
      }
    }
    for (const batch of peer.inBatches.values()) {
      for (const file of batch.files.values()) if (file.state === "wanted") file.tracked?.set("reconnecting");
    }
    this.keepTicking(peer);
    void this.reconnect(peer);
    this.wake(peer.id);
  }

  /**
   * Only the sender of something rebuilds the connection; the receiver has
   * nothing to say until it is offered the rest.
   */
  private async reconnect(peer: Peer): Promise<void> {
    if (peer.reconnecting) return;
    peer.reconnecting = true;
    // The caller may be about to answer an offer from the peer instead.
    await Promise.resolve();
    await this.connect(peer, () => {
      const { activeBatch: batch } = peer;
      return !peer.outage || !(peer.cancels.size > 0 || batch?.files.some((file) => !file.tracked.done));
    });
    peer.reconnecting = false;
  }

  private noteProgress(peer: Peer): void {
    peer.windowMs = RESUME_WINDOW_MS;
    peer.attempts = 0;
  }

  /** The resume window has passed. */
  private giveUp(peer: Peer): void {
    const reason = peer.outage!.reason;
    this.failOffered(peer, reason);
    // A stall can be one file's doing, such as a cloud drive that never delivers it.
    if (reason !== "stalled") this.failQueued(peer, reason);
    this.closeConnection(peer);
  }

  /** The peer's page is gone, or cannot talk to ours. Nothing can be resumed. */
  private endPeer(peer: Peer, reason: FailureReason): void {
    this.closeConnection(peer);
    this.failOffered(peer, reason);
    this.failQueued(peer, reason);
    for (const batch of [...peer.inBatches.values()]) this.dropInBatch(batch);
    peer.page = null;
    peer.stopTicker?.();
    peer.stopTicker = null;
  }

  /** Ends whatever the peer already knows about. */
  private failOffered(peer: Peer, reason: FailureReason): void {
    peer.outage = null;
    peer.retryInMs = 0;
    this.noteProgress(peer);
    peer.cancels.clear();
    if (peer.activeBatch?.offered) this.failFiles(peer.activeBatch.files, reason);
    for (const batch of [...peer.inBatches.values()]) this.failInBatch(batch, reason);
    this.wake(peer.id);
  }

  private failQueued(peer: Peer, reason: FailureReason): void {
    const batches = peer.activeBatch ? [peer.activeBatch, ...peer.batches] : [...peer.batches];
    const texts = peer.activeText ? [peer.activeText, ...peer.texts] : [...peer.texts];
    peer.batches = [];
    peer.texts = [];
    for (const batch of batches) this.failFiles(batch.files, reason);
    for (const text of texts) this.finishText(text, "failed", reason);
    this.wake(peer.id);
  }

  private failFiles(files: OutFile[], reason: FailureReason): void {
    for (const file of files) file.tracked.set("failed", reason);
  }

  private wake(peerId: string): void {
    for (const resume of this.peers.get(peerId)?.waiters.splice(0) ?? []) resume();
  }

  private async until(peer: Peer, condition: () => boolean): Promise<void> {
    while (!condition()) await new Promise<void>((resume) => peer.waiters.push(resume));
  }

  /** Resolves with a working connection, or null once givenUp turns true. */
  private async connect(peer: Peer, givenUp: () => boolean): Promise<Connection | null> {
    while (!givenUp()) {
      const conn = peer.conn;
      if (conn?.ready && conn.link.isOpen) {
        // Left over from before the peer slept or lost Wi-Fi. If anything is
        // still using it, the grace period decides instead.
        if (conn.link.isHealthy || this.isInUse(peer, conn)) return conn;
        this.closeConnection(peer);
      } else if (conn) {
        await this.until(peer, () => givenUp() || peer.conn !== conn || conn.ready);
        // Open on paper only; the link is about to report its end.
        if (peer.conn === conn && conn.ready && !conn.link.isOpen) {
          await this.until(peer, () => givenUp() || peer.conn !== conn);
        }
      } else if (peer.retryInMs > 0) {
        await this.until(peer, () => givenUp() || peer.conn !== null || peer.retryInMs <= 0);
      } else {
        const opened = this.openConnection(peer, randomId());
        void opened?.link.offer();
      }
    }
    return null;
  }

  private send(conn: Connection, message: ControlMessage): boolean {
    return conn.link.send(encodeControl(message));
  }

  // --- Sending ---

  private enqueueFiles(peerInfo: PeerInfo, batchId: string, files: OutFile[]): void {
    const peer = this.peer(peerInfo.id);
    peer.left = false;
    // Retrying several files of one batch should ask the receiver only once.
    const open = [peer.activeBatch, ...peer.batches].find((batch) => batch?.batchId === batchId && !batch.offered);
    if (open && open.files.some((file) => !file.tracked.done)) open.files.push(...files);
    else peer.batches.push({ batchId, files, offered: false, conn: null, unansweredMs: 0 });
    for (const file of files) {
      this.outgoing.set(file.tracked.transfer.id, file);
      file.tracked.publish();
    }
    void this.runBatches(peer);
  }

  private async runBatches(peer: Peer): Promise<void> {
    if (peer.sendingBatches) return;
    peer.sendingBatches = true;
    // Lets a caller that retries files in a loop finish filling the batch.
    await Promise.resolve();
    for (let batch = peer.batches.shift(); batch; batch = peer.batches.shift()) {
      peer.activeBatch = batch;
      await this.runBatch(peer, batch);
      peer.activeBatch = null;
    }
    peer.sendingBatches = false;
    this.closeIfUnneeded(peer);
  }

  private async runBatch(peer: Peer, batch: OutBatch): Promise<void> {
    const finished = () => batch.files.every((file) => file.tracked.done);
    const probes = new Map<OutFile, boolean>();

    while (!finished()) {
      if (!batch.offered && !peer.conn?.ready) for (const file of batch.files) file.tracked.set("connecting");
      const conn = await this.connect(peer, finished);
      if (!conn) return;
      // connect() resolves a moment later, the link may be gone again.
      if (peer.conn !== conn) continue;
      if (!batch.offered) {
        // A dropped folder looks like a file until it is read. Find out before
        // asking the receiver to accept it.
        const unprobed = batch.files.filter((file) => !probes.has(file) && !file.tracked.done);
        for (const file of unprobed) {
          probes.set(file, false);
          void canRead(file.file).then((readable) => {
            probes.set(file, true);
            if (!readable) file.tracked.set("failed", "unreadable");
            this.wake(peer.id);
          });
        }
        if (unprobed.length > 0) {
          await this.until(peer, () => unprobed.every((file) => file.tracked.done || probes.get(file)));
          continue;
        }
      }
      this.offerFiles(conn, batch);

      while (peer.conn === conn && !finished()) {
        const next = batch.files.find((file) => file.offset !== null && !file.tracked.done);
        if (!next) {
          await this.until(
            peer,
            () => peer.conn !== conn || finished() || batch.files.some((f) => f.offset !== null && !f.tracked.done)
          );
          continue;
        }
        for (const file of batch.files) if (file !== next && file.offset !== null) file.tracked.set("waiting");
        await this.runFile(peer, conn, batch, next);
      }
    }
  }

  private offerFiles(conn: Connection, batch: OutBatch): void {
    batch.files = batch.files.filter((file) => !file.tracked.done);
    batch.offered = true;
    batch.conn = conn;
    for (let start = 0; start < batch.files.length; start += FILES_PER_OFFER_MESSAGE) {
      const files = batch.files.slice(start, start + FILES_PER_OFFER_MESSAGE).map(
        ({ wireId, attempt, file }): OfferedFile => ({
          id: wireId,
          attempt,
          name: sanitizeFileName(file.name),
          size: file.size,
          mime: sanitizeMimeType(file.type),
        })
      );
      const more = start + files.length < batch.files.length;
      this.send(conn, { t: "offer", batch: batch.batchId, files, more });
    }
    for (const file of batch.files) {
      file.offset = null;
      if (!file.accepted) file.tracked.set("waiting");
    }
  }

  private async runFile(peer: Peer, conn: Connection, batch: OutBatch, file: OutFile): Promise<void> {
    const offset = file.offset!;
    const stream: OutStream = { id: conn.nextStream++, file, sent: offset, confirmed: offset, ended: false };
    const { size } = file.file;
    // The receiver has every byte that was confirmed, so after an interruption
    // the next connection carries on from there.
    const stopped = () => file.tracked.done || peer.conn !== conn;
    const failUnreadable = () => {
      this.abortOutFile(file, "unreadable");
      file.tracked.set("failed", "unreadable");
    };
    conn.outStream = stream;
    conn.silentMs = 0;
    file.tracked.startAt(offset);
    file.tracked.set("transferring");
    this.send(conn, { t: "start", batch: batch.batchId, file: file.wireId, stream: stream.id, offset });

    while (stream.sent < size && !stopped()) {
      let block: Uint8Array | null | undefined;
      const length = Math.min(READ_BLOCK_SIZE, size - stream.sent);
      void readBlock(file.file, stream.sent, length).then((result) => {
        block = result;
        this.wake(peer.id);
      });
      // A read can hang (cloud drives); a cancel or a dead link must still get through.
      await this.until(peer, () => block !== undefined || stopped());
      if (stopped()) break;
      if (!block) {
        failUnreadable();
        break;
      }
      keepSample(file, stream.sent, block);
      for (let at = 0; at < block.byteLength; at += CHUNK_SIZE) {
        await this.until(
          peer,
          () => stopped() || (!conn.link.isCongested && stream.sent - stream.confirmed < MAX_UNCONFIRMED_BYTES)
        );
        if (stopped()) break;
        const chunk = block.subarray(at, at + CHUNK_SIZE);
        if (!conn.link.send(encodeChunk(stream.id, chunk))) {
          // The link is going down and will say so.
          await this.until(peer, stopped);
          break;
        }
        stream.sent += chunk.byteLength;
        file.sentBytes = Math.max(file.sentBytes, stream.sent);
      }
    }

    // A file that came out of a single read cannot be a mix of two versions.
    if (!stopped() && (offset > 0 || size > READ_BLOCK_SIZE)) {
      let unchanged: boolean | undefined;
      void matchesSamples(file).then((result) => {
        unchanged = result;
        this.wake(peer.id);
      });
      await this.until(peer, () => unchanged !== undefined || stopped());
      if (!stopped() && !unchanged) failUnreadable();
    }
    if (!stopped()) {
      stream.ended = file.sentAll = true;
      this.send(conn, { t: "end", stream: stream.id });
      await this.until(peer, stopped);
    }
    if (conn.outStream === stream) conn.outStream = null;
  }

  /** Tells the receiver, if it has heard of this file at all. The caller sets the final status. */
  private abortOutFile(file: OutFile, reason: CancelReason): void {
    const peer = this.peers.get(file.peer.id);
    const batch = peer?.activeBatch;
    if (!peer || !batch?.offered || !batch.files.includes(file)) return;
    const message: ControlMessage = { t: "cancel", side: "sender", batch: batch.batchId, file: file.wireId, reason };
    peer.cancels.set(file.wireId, message);
    if (peer.conn?.ready) this.send(peer.conn, message);
    else if (peer.outage) void this.reconnect(peer);
  }

  private enqueueText(text: OutText): void {
    this.outgoing.set(text.tracked.transfer.id, text);
    if (text.tracked.transfer.size > MAX_TEXT_BYTES) {
      this.finishText(text, "failed", "too-large");
      return;
    }
    const peer = this.peer(text.peer.id);
    peer.left = false;
    peer.texts.push(text);
    text.tracked.publish();
    void this.runTexts(peer);
  }

  /** Separate from the file queue, so a note overtakes long files and unanswered offers. */
  private async runTexts(peer: Peer): Promise<void> {
    if (peer.sendingTexts) return;
    peer.sendingTexts = true;
    for (let text = peer.texts.shift(); text; text = peer.texts.shift()) {
      peer.activeText = text;
      await this.runText(peer, text);
      peer.activeText = null;
    }
    peer.sendingTexts = false;
    this.closeIfUnneeded(peer);
  }

  private async runText(peer: Peer, text: OutText): Promise<void> {
    const { tracked, content } = text;
    if (!peer.conn?.ready) tracked.set("connecting");
    let conn: Connection | null;
    // connect() resolves a moment later, the link may be gone again.
    do conn = await this.connect(peer, () => tracked.done);
    while (conn && peer.conn !== conn);
    if (!conn) return;
    const { link } = conn;

    const id = conn.nextText++;
    text.sentOn = { conn, wireId: id };
    conn.silentMs = 0;
    tracked.set("transferring");
    for (let seq = 0, start = 0; seq === 0 || start < content.length; seq++, start += TEXT_CHUNK_LENGTH) {
      await this.until(peer, () => tracked.done || !link.isCongested);
      if (tracked.done) return;
      const data = content.slice(start, start + TEXT_CHUNK_LENGTH);
      this.send(conn, { t: "text", id, seq, data, last: start + TEXT_CHUNK_LENGTH >= content.length });
    }
    await this.until(peer, () => tracked.done);
  }

  private finishText(text: OutText, status: "complete" | "failed" | "cancelled", reason?: FailureReason): void {
    if (text.tracked.done) return;
    text.tracked.set(status, reason);
    text.settle(status === "complete");
  }

  // --- Messages from the peer ---

  private handleMessage(peer: Peer, conn: Connection, data: unknown): void {
    if (peer.conn !== conn) return;
    conn.silentMs = 0;
    if (data instanceof ArrayBuffer) {
      if (conn.ready) this.handleChunk(conn, data);
      return;
    }
    if (typeof data !== "string") return;
    const message = parseControl(data);
    if (!conn.ready) {
      if (message?.t === "hello") return this.handleHello(peer, conn, message.page);
      const version = versionOf(data);
      // Neither side would understand the other, now or after a reconnect.
      if (version !== null && version !== WIRE_VERSION) this.endPeer(peer, "connect-failed");
      return;
    }
    if (!message) return;

    switch (message.t) {
      case "bye":
        return this.endPeer(peer, "connection-lost");
      case "resume":
        for (const batch of [...peer.inBatches.values()]) {
          if (batch.wireId !== message.batch) this.failInBatch(batch, "connection-lost");
        }
        return;
      case "offer":
        return this.handleOffer(peer, conn, message);
      case "start":
        return this.handleStart(peer, conn, message);
      case "end":
        return this.handleEnd(conn, message.stream);
      case "text":
        return this.handleText(peer, conn, message);
      case "cancel":
        if (message.side === "receiver") return this.handleReceiverCancel(peer, message);
        this.handleSenderCancel(peer, message);
        this.send(conn, { t: "cancelled", file: message.file });
        return;
      case "cancelled":
        peer.cancels.delete(message.file);
        return;
      case "accept":
        return this.handleAccept(peer, conn, message);
      case "decline": {
        const batch = peer.activeBatch;
        if (batch?.conn !== conn || batch.batchId !== message.batch) return;
        for (const file of batch.files) if (!file.accepted) file.tracked.set("declined");
        return this.wake(peer.id);
      }
      case "progress": {
        const stream = conn.outStream;
        if (stream?.id !== message.stream || message.bytes <= stream.confirmed || message.bytes > stream.sent) return;
        stream.confirmed = message.bytes;
        this.noteProgress(peer);
        stream.file.tracked.progress(message.bytes);
        return this.wake(peer.id);
      }
      case "ack": {
        const stream = conn.outStream;
        if (stream?.id !== message.stream || !stream.ended) return;
        this.noteProgress(peer);
        stream.file.tracked.set("complete");
        return this.wake(peer.id);
      }
      case "text-ack": {
        const text = peer.activeText;
        if (text?.sentOn?.conn !== conn || text.sentOn.wireId !== message.id) return;
        this.finishText(text, "complete");
        return this.wake(peer.id);
      }
    }
  }

  private handleHello(peer: Peer, conn: Connection, page: string): void {
    // Same device, but its page was reloaded and remembers nothing.
    if (peer.page !== null && peer.page !== page) {
      this.failOffered(peer, "connection-lost");
      for (const batch of [...peer.inBatches.values()]) this.dropInBatch(batch);
    }
    peer.page = page;
    peer.outage = null;
    peer.retryInMs = 0;
    conn.ready = true;
    conn.openMs = 0;
    for (const cancel of peer.cancels.values()) this.send(conn, cancel);
    const batch = peer.activeBatch;
    const continues = batch?.offered && batch.files.some((file) => !file.tracked.done);
    this.send(conn, { t: "resume", batch: continues ? batch.batchId : null });
    this.wake(peer.id);
  }

  private handleAccept(peer: Peer, conn: Connection, message: ControlMessage & { t: "accept" }): void {
    const batch = peer.activeBatch;
    if (batch?.conn !== conn || batch.batchId !== message.batch) return;
    const files = new Map(batch.files.map((file) => [file.wireId, file]));
    for (const { id, offset, done } of message.files) {
      const file = files.get(id);
      if (!file || file.tracked.done || file.offset !== null) continue;
      file.accepted = true;
      if (done ? !file.sentAll : offset > file.sentBytes) {
        // Claims to hold bytes that we never sent.
        this.abortOutFile(file, "integrity");
        file.tracked.set("failed", "integrity");
      } else if (done) {
        this.noteProgress(peer);
        file.tracked.set("complete");
      } else {
        file.offset = offset;
      }
    }
    this.wake(peer.id);
  }

  private handleReceiverCancel(peer: Peer, message: ControlMessage & { t: "cancel" }): void {
    const batch = peer.activeBatch;
    if (batch?.batchId !== message.batch) return;
    const tracked = batch.files.find((file) => file.wireId === message.file)?.tracked;
    if (message.reason === "user") tracked?.set("cancelled");
    else if (message.reason === "declined") tracked?.set("declined");
    else tracked?.set("failed", message.reason);
    this.wake(peer.id);
  }

  // --- Receiving ---

  private handleOffer(peer: Peer, conn: Connection, message: ControlMessage & { t: "offer" }): void {
    if (conn.refusedBatch === message.batch) {
      if (!message.more) conn.refusedBatch = null;
      return;
    }
    let batch = peer.inBatches.get(message.batch);
    if (!batch) {
      batch = { peer, wireId: message.batch, files: new Map(), arriving: null, expiresInMs: null };
      this.makeRoom(peer);
      peer.inBatches.set(message.batch, batch);
    }
    batch.arriving ??= [];
    batch.arriving.push(...message.files);
    batch.expiresInMs = null;

    const known = batch.files;
    // Files that were refused come back under new ids when they are retried, so
    // their old records must not use up the limit.
    const isKnown = (id: string) => (known.get(id)?.state ?? "refused") !== "refused";
    const kept = [...known.keys()].filter(isKnown).length;
    const added = batch.arriving.filter((file) => !isKnown(file.id)).length;
    const inPlay = [...peer.inBatches.values()].filter(isInPlay).length;
    // Repeating a known id adds nothing to the batch, but still takes memory here.
    const isTooLong = batch.arriving.length > MAX_FILES_PER_BATCH || kept + added > MAX_FILES_PER_BATCH;
    if (inPlay > MAX_BATCHES_PER_PEER || isTooLong) {
      batch.arriving = null;
      if (message.more) conn.refusedBatch = message.batch;
      this.send(conn, { t: "decline", batch: message.batch });
      if (known.size === 0) peer.inBatches.delete(message.batch);
      else this.settleInBatch(batch);
      return;
    }
    if (message.more) return;
    const files = batch.arriving;
    batch.arriving = null;
    this.compareOffer(conn, batch, files);
    this.settleInBatch(batch);
  }

  /** Forgets the longest settled batch when there are too many. */
  private makeRoom(peer: Peer): void {
    if (peer.inBatches.size < MAX_RECORDS_PER_PEER) return;
    const oldest = [...peer.inBatches.values()].find((batch) => !isInPlay(batch));
    if (oldest) this.dropInBatch(oldest);
  }

  /** Sorts an offer into what to continue silently, what is over, and what to ask about. */
  private compareOffer(conn: Connection, batch: InBatch, offered: OfferedFile[]): void {
    const { peer } = batch;
    const seen = new Set(offered.map((file) => file.id));
    const unknown: InFile[] = [];
    const resumed: InFile[] = [];
    const ended: InFile[] = [];

    for (const file of [...batch.files.values()]) {
      if (seen.has(file.offered.id)) continue;
      if (file.state === "refused") batch.files.delete(file.offered.id);
      else this.withdrawInFile(batch, file);
    }
    for (const entry of offered) {
      let file = batch.files.get(entry.id);
      if (file && (file.offered.name !== entry.name || file.offered.size !== entry.size)) {
        // Not the file the user agreed to, and not one to append to.
        this.withdrawInFile(batch, file);
        file.sink?.discard();
        file = undefined;
      }
      const isRetry = file !== undefined && entry.attempt > file.offered.attempt;
      if (file?.verdict && !isRetry) {
        ended.push(file);
      } else if (!file || file.state === "refused") {
        unknown.push(this.addInFile(batch, entry));
      } else {
        file.offered = entry;
        if (file.state === "failed") this.expectInFile(batch, file);
        // Still being decided on in the offer that is already open.
        if (file.state !== "offered") resumed.push(file);
      }
    }

    if (ended.length > 0 && ended.length === offered.length && ended.every((file) => file.verdict === "declined")) {
      this.send(conn, { t: "decline", batch: batch.wireId });
    } else {
      for (const file of ended) this.sendVerdict(batch, file);
    }
    if (resumed.length > 0) void this.sendAccept(conn, batch, resumed);
    if (unknown.length === 0) return;

    const batchId = randomId();
    for (const file of unknown) file.batchId = batchId;
    this.offers.set(batchId, { batchId, batch, files: unknown });
    this.options.onOffer({
      batchId,
      peerId: peer.id,
      peerName: this.options.peerName(peer.id),
      files: unknown.map(({ id, offered: { name, size, mime } }) => ({ id, name, size, mimeType: mime })),
    });
  }

  private addInFile(batch: InBatch, offered: OfferedFile): InFile {
    const file: InFile = {
      id: randomId(),
      batchId: "",
      offered,
      state: "offered",
      verdict: null,
      tracked: null,
      destination: undefined,
      sink: null,
      finished: null,
      diskMs: 0,
    };
    batch.files.set(offered.id, file);
    return file;
  }

  /** Shows an agreed file as a transfer, whether it is new or continues from a partial. */
  private expectInFile(batch: InBatch, file: InFile): void {
    const { peer } = batch;
    const { name, size } = file.offered;
    const info: PeerInfo = { id: peer.id, name: this.options.peerName(peer.id) };
    file.state = "wanted";
    file.verdict = null;
    file.tracked = this.track(file.id, file.batchId, info, "receive", "file", name, size);
    file.tracked.startAt(file.sink?.written ?? 0);
    if (!peer.conn?.ready) file.tracked.set("reconnecting");
    else file.tracked.publish();
    this.incoming.set(file.id, { batch, file });
  }

  private async sendAccept(conn: Connection, batch: InBatch, files: InFile[]): Promise<void> {
    // Bytes from before an interruption may still be on their way to the disk.
    for (const file of files) {
      await file.sink?.settled();
      await file.finished;
    }
    if (batch.peer.conn !== conn) return;
    const accepted: AcceptedFile[] = [];
    for (const { offered, state, sink, tracked } of files) {
      if (state === "complete") accepted.push({ id: offered.id, offset: offered.size, done: true });
      if (state !== "wanted") continue;
      accepted.push({ id: offered.id, offset: sink?.written ?? 0, done: false });
      if (!sink) tracked!.set("queued");
    }
    for (let start = 0; start < accepted.length; start += FILES_PER_ACCEPT_MESSAGE) {
      const part = accepted.slice(start, start + FILES_PER_ACCEPT_MESSAGE);
      this.send(conn, { t: "accept", batch: batch.wireId, files: part });
    }
  }

  private handleStart(peer: Peer, conn: Connection, message: ControlMessage & { t: "start" }): void {
    if (message.stream <= conn.lastInStream) return;
    conn.lastInStream = message.stream;
    const batch = peer.inBatches.get(message.batch);
    const file = batch?.files.get(message.file);
    // Not accepted, already cancelled here, or sent twice: with no stream
    // registered, the bytes that follow are discarded.
    if (!batch || file?.state !== "wanted" || conn.inStream) return;
    const sink = (file.sink ??= this.openSink(batch, file));
    if (message.offset !== sink.written || message.offset !== sink.received) {
      this.abortInFile(batch, file, "integrity");
      return;
    }
    file.tracked!.startAt(message.offset);
    file.tracked!.set("transferring");
    conn.inStream = { id: message.stream, batch, file, sink, confirmed: message.offset, confirmedAt: Date.now() };
  }

  private openSink(batch: InBatch, file: InFile): FileSink {
    const { name, size, mime } = file.offered;
    const sink: FileSink = new FileSink(() => this.openStorage({ name, size, mime }, file.destination), {
      written: () => this.handleWritten(batch.peer, file, sink),
      failed: (reason) => this.handleSinkFailure(batch, file, sink, reason),
    });
    return sink;
  }

  private handleChunk(conn: Connection, data: ArrayBuffer): void {
    const chunk = decodeChunk(data);
    const stream = conn.inStream;
    if (!chunk || !stream || chunk.stream !== stream.id) return;
    const { batch, file, sink, confirmed } = stream;
    const received = sink.received + chunk.bytes.byteLength;
    // The second case is a sender that ignores the window and would fill our memory.
    let unstored = received - confirmed;
    for (const other of batch.peer.finishing) unstored += other.received - other.written;
    if (received > file.offered.size || unstored > MAX_UNCONFIRMED_BYTES + CHUNK_SIZE) {
      this.abortInFile(batch, file, "integrity");
      return;
    }
    sink.write(chunk.bytes);
  }

  private handleWritten(peer: Peer, file: InFile, sink: FileSink): void {
    file.diskMs = 0;
    if (file.sink !== sink || file.state === "failed") return;
    file.tracked?.progress(sink.written);
    this.noteProgress(peer);
    const stream = peer.conn?.inStream;
    if (stream?.sink !== sink) return;
    const now = Date.now();
    if (sink.written - stream.confirmed < CONFIRM_EVERY_BYTES && now - stream.confirmedAt < CONFIRM_EVERY_MS) return;
    stream.confirmed = sink.written;
    stream.confirmedAt = now;
    this.send(peer.conn!, { t: "progress", stream: stream.id, bytes: sink.written });
  }

  private handleSinkFailure(batch: InBatch, file: InFile, sink: FileSink, reason: StorageFailure): void {
    if (file.sink !== sink) return;
    // Its partial has been deleted, most likely to the relief of a full disk.
    file.sink = null;
    if (file.state === "wanted" || file.state === "finishing") this.abortInFile(batch, file, reason);
  }

  private handleEnd(conn: Connection, streamId: number): void {
    const stream = conn.inStream;
    if (stream?.id !== streamId) return;
    const { batch, file, sink } = stream;
    if (sink.received !== file.offered.size) {
      this.abortInFile(batch, file, "integrity");
      return;
    }
    // Makes way for the next file; this one may take a while to be stored.
    conn.inStream = null;
    file.state = "finishing";
    file.finished = this.finishInFile(conn, streamId, batch, file, sink);
  }

  private async finishInFile(
    conn: Connection,
    streamId: number,
    batch: InBatch,
    file: InFile,
    sink: FileSink
  ): Promise<void> {
    batch.peer.finishing.add(sink);
    const stored = await sink.finish();
    batch.peer.finishing.delete(sink);
    // Cancelled or failed meanwhile, which has also taken care of the bytes.
    if (!stored || file.state !== "finishing") return;
    if (this.disposed) {
      sink.discard();
      return;
    }
    const { peer } = batch;
    file.state = "complete";
    file.sink = null;
    if (stored.blob) this.kept.add(sink);
    this.options.onFile({
      transferId: file.id,
      peerId: peer.id,
      peerName: this.options.peerName(peer.id),
      batchId: file.batchId,
      name: stored.name ?? file.offered.name,
      size: file.offered.size,
      blob: stored.blob,
      savedTo: stored.savedTo,
      release: () => {
        if (this.kept.delete(sink)) sink.release();
      },
    });
    file.tracked!.set("complete");
    this.incoming.delete(file.id);
    // On a newer connection the sender asks, and is told that we have it.
    if (peer.conn === conn) this.send(conn, { t: "ack", stream: streamId });
    this.settleInBatch(batch);
  }

  /** Ends a file we accepted, on our initiative. */
  private abortInFile(batch: InBatch, file: InFile, verdict: "user" | "integrity" | StorageFailure): void {
    if (file.state !== "wanted" && file.state !== "finishing") return;
    file.verdict = verdict;
    if (batch.peer.conn?.ready) this.sendVerdict(batch, file);
    if (verdict === "user") this.endInFile(batch, file, "refused", "cancelled");
    else this.endInFile(batch, file, "failed", "failed", verdict);
  }

  private sendVerdict(batch: InBatch, file: InFile): void {
    const { peer, wireId } = batch;
    this.send(peer.conn!, {
      t: "cancel",
      side: "receiver",
      batch: wireId,
      file: file.offered.id,
      reason: file.verdict!,
    });
  }

  private endInFile(
    batch: InBatch,
    file: InFile,
    state: "failed" | "refused",
    status: "failed" | "cancelled",
    reason?: FailureReason,
    keepPartial = false
  ): void {
    const { conn } = batch.peer;
    if (conn?.inStream?.file === file) conn.inStream = null;
    file.state = state;
    if (!keepPartial) {
      file.sink?.discard();
      file.sink = null;
    }
    if (state === "refused") file.destination?.discard();
    this.incoming.delete(file.id);
    file.tracked?.set(status, reason);
    this.settleInBatch(batch);
  }

  /** The sender does not mean to send this any more. */
  private withdrawInFile(batch: InBatch, file: InFile): void {
    if (file.state === "wanted") this.endInFile(batch, file, "failed", "failed", "connection-lost");
    if (file.state !== "offered") return;
    batch.files.delete(file.offered.id);
    const offer = this.offers.get(file.batchId);
    if (!offer) return;
    offer.files = offer.files.filter((other) => other !== file);
    if (offer.files.length > 0) return;
    this.offers.delete(offer.batchId);
    this.options.onOfferClosed(offer.batchId);
  }

  private failInBatch(batch: InBatch, reason: FailureReason): void {
    batch.arriving = null;
    for (const file of [...batch.files.values()]) {
      if (file.state === "offered") this.withdrawInFile(batch, file);
      // One that is finishing has all its bytes and needs the peer no longer.
      else if (file.state === "wanted") this.endInFile(batch, file, "failed", "failed", reason, true);
    }
    this.settleInBatch(batch);
  }

  /** Starts the countdown to forgetting a batch once none of its files is still expected. */
  private settleInBatch(batch: InBatch): void {
    batch.expiresInMs = isInPlay(batch) ? null : (batch.expiresInMs ?? PARTIAL_KEPT_MS);
  }

  private dropInBatch(batch: InBatch): void {
    batch.peer.inBatches.delete(batch.wireId);
    for (const file of batch.files.values()) {
      if (file.state === "finishing" && !this.disposed) continue;
      file.sink?.discard();
      file.sink = null;
      if (file.state !== "complete") file.destination?.discard();
    }
  }

  private handleSenderCancel(peer: Peer, message: ControlMessage & { t: "cancel" }): void {
    const batch = peer.inBatches.get(message.batch);
    const file = batch?.files.get(message.file);
    if (!batch || !file) return;
    if (file.state === "offered") {
      this.withdrawInFile(batch, file);
    } else if (file.state === "wanted" || file.state === "finishing") {
      if (message.reason === "user" || message.reason === "declined") {
        this.endInFile(batch, file, "refused", "cancelled");
      } else {
        this.endInFile(batch, file, "failed", "failed", message.reason);
      }
    } else if (file.state === "failed") {
      file.sink?.discard();
      file.sink = null;
    }
    this.settleInBatch(batch);
  }

  private handleText(peer: Peer, conn: Connection, message: ControlMessage & { t: "text" }): void {
    if (message.seq === 0) conn.inText = { id: message.id, parts: [], length: 0 };
    const text = conn.inText;
    if (text?.id !== message.id || text.parts.length !== message.seq) return;
    text.parts.push(message.data);
    // A UTF-16 unit never takes less than one byte, so this bounds memory
    // before the exact check below.
    text.length += message.data.length;
    if (text.length > MAX_TEXT_BYTES) {
      conn.inText = null;
      return;
    }
    if (!message.last) return;
    conn.inText = null;
    const content = text.parts.join("");
    if (new TextEncoder().encode(content).byteLength > MAX_TEXT_BYTES) return;
    const note = { id: randomId(), peerId: peer.id, peerName: this.options.peerName(peer.id), content };
    if (!this.options.onText(note)) return;
    this.send(conn, { t: "text-ack", id: message.id });
  }

  private track(
    id: string,
    batchId: string,
    peer: PeerInfo,
    direction: Transfer["direction"],
    kind: Transfer["kind"],
    name: string,
    size: number
  ): Tracked {
    const transfer: Transfer = {
      id,
      batchId,
      peerId: peer.id,
      peerName: peer.name,
      direction,
      kind,
      name,
      size,
      bytesTransferred: 0,
      bytesPerSecond: 0,
      status: "queued",
    };
    return new Tracked(transfer, this.options.onTransfer);
  }
}

function newOutFile(tracked: Tracked, file: File, peer: PeerInfo): OutFile {
  return {
    tracked,
    file,
    peer,
    wireId: randomId(),
    attempt: 0,
    sentBytes: 0,
    sentAll: false,
    samples: [],
    accepted: false,
    offset: null,
  };
}

/** True while the peer or the user still has something to do with it. */
function isInPlay(batch: InBatch): boolean {
  if (batch.arriving) return true;
  for (const { state } of batch.files.values()) {
    if (state === "offered" || state === "wanted" || state === "finishing") return true;
  }
  return false;
}

function isGoodbye(candidate: RTCIceCandidateInit): boolean {
  return typeof candidate.usernameFragment === "string" && candidate.usernameFragment.startsWith(GOODBYE);
}
function guarded<T>(callback: (value: T) => void): (value: T) => void {
  return (value) => {
    try {
      callback(value);
    } catch (error) {
      console.error(error);
    }
  };
}

/** crypto.randomUUID is missing on plain-http LAN addresses, which development uses. */
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readBlock(file: File, start: number, length: number): Promise<Uint8Array | null> {
  try {
    const buffer = await file.slice(start, start + length).arrayBuffer();
    return buffer.byteLength === length ? new Uint8Array(buffer) : null;
  } catch {
    return null;
  }
}

function keepSample(file: OutFile, at: number, block: Uint8Array): void {
  const last = file.samples.at(-1);
  if (last && at < last.at + file.file.size / SAMPLES_PER_FILE) return;
  file.samples.push({ at, bytes: block.slice(0, SAMPLE_BYTES) });
}

/**
 * Chrome and Safari refuse to read a file that was modified after it was
 * picked. Firefox returns the new content, so half of an old version would be
 * joined to half of a new one.
 */
async function matchesSamples({ file, samples }: OutFile): Promise<boolean> {
  const results = await Promise.all(
    samples.map(async ({ at, bytes }) => {
      const now = await readBlock(file, at, bytes.byteLength);
      return now !== null && now.every((byte, i) => byte === bytes[i]);
    })
  );
  return results.every(Boolean);
}

function canRead(file: File): Promise<boolean> {
  return new Promise((resolve) => {
    // Generous, because a cloud drive may have to fetch the file first.
    const stop = startDeadline(READ_PROBE_TIMEOUT_MS, () => resolve(false));
    // Slicing an empty file never touches the disk, reading all of it does.
    (file.size === 0 ? file : file.slice(0, 1))
      .arrayBuffer()
      .then(
        () => resolve(true),
        () => resolve(false)
      )
      .finally(stop);
  });
}

function isSignal(data: SignalPayload): boolean {
  if (typeof data !== "object" || data === null) return false;
  if (typeof data.session !== "string" || data.session === "" || data.session.length > MAX_SESSION_LENGTH) return false;
  if (data.kind === "ice-candidate") return typeof data.candidate === "object" && data.candidate !== null;
  return (data.kind === "offer" || data.kind === "answer") && typeof data.sdp === "string";
}

function keepEarlyCandidate(peer: Peer, session: string, candidate: RTCIceCandidateInit): void {
  const known = peer.early.get(session);
  if (known) {
    if (known.length < MAX_PENDING_CANDIDATES) known.push(candidate);
    return;
  }
  if (peer.early.size >= MAX_EARLY_SESSIONS) peer.early.delete(peer.early.keys().next().value!);
  peer.early.set(session, [candidate]);
}

/** Satisfies CreateTransferManager; tests pass a storage of their own. */
export function createTransferManager(options: TransferManagerOptions, open: OpenStorage = openStorage): TransferManager {
  return new Manager(options, open);
}
