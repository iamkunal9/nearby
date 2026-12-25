import { startDeadline } from "./deadline";
import type { SignalPayload } from "./protocol";

/** Sending pauses above the high mark and resumes once the buffer drains to the low one. */
export const BUFFERED_AMOUNT_HIGH = 1_048_576;
export const BUFFERED_AMOUNT_LOW_THRESHOLD = 262_144;

export const CONNECT_TIMEOUT_MS = 15_000;
/** "disconnected" is often a Wi-Fi blip that ICE recovers from by itself. */
export const DISCONNECT_GRACE_MS = 8_000;

/** Far more than a real peer gathers, before its description has arrived. */
export const MAX_PENDING_CANDIDATES = 64;

export const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

export type LinkDownReason = "offline" | "connect-failed" | "connection-lost" | "stalled";

export interface PeerLinkEvents {
  /** Returns false when signaling is offline. */
  signal: (data: SignalPayload) => boolean;
  open: () => void;
  message: (data: string | ArrayBuffer) => void;
  /** The send buffer has room again. */
  drain: () => void;
  /**
   * Fires at most once, and never after close(). closedByPeer: the other end
   * hung up over a working connection, as a page does when it is left.
   */
  down: (reason: LinkDownReason, closedByPeer: boolean) => void;
}

/** One RTCPeerConnection attempt with its single data channel. Never reused once down. */
export class PeerLink {
  private pc: RTCPeerConnection;
  private channel: RTCDataChannel | null = null;
  private state: "connecting" | "open" | "closed" = "connecting";
  private remoteReady = false;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private cancelConnectDeadline: () => void;
  private cancelGrace: (() => void) | null = null;
  /** The offering side has not heard back yet. */
  awaitingAnswer = false;

  /** Throws when the browser refuses to create a connection. */
  constructor(
    readonly session: string,
    private events: PeerLinkEvents
  ) {
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc.onicecandidate = (event) => {
      if (event.candidate) events.signal({ kind: "ice-candidate", candidate: event.candidate.toJSON(), session });
    };
    this.pc.onconnectionstatechange = () => this.handleConnectionState();
    this.pc.ondatachannel = (event) => {
      // The protocol uses exactly one channel; extra ones are not ours.
      if (this.channel) event.channel.close();
      else this.attachChannel(event.channel);
    };
    this.cancelConnectDeadline = startDeadline(CONNECT_TIMEOUT_MS, () => this.fail("connect-failed"));
  }

  get isOpen(): boolean {
    return this.state === "open" && this.channel?.readyState === "open";
  }

  get isClosed(): boolean {
    return this.state === "closed";
  }

  /** Open, and not showing signs of having died while nobody was looking. */
  get isHealthy(): boolean {
    const state = this.pc.connectionState;
    return this.isOpen && state !== "disconnected" && state !== "failed" && state !== "closed";
  }

  get isCongested(): boolean {
    return (this.channel?.bufferedAmount ?? 0) > BUFFERED_AMOUNT_HIGH;
  }

  async offer(): Promise<void> {
    this.awaitingAnswer = true;
    await this.negotiate(async () => {
      this.attachChannel(this.pc.createDataChannel("nearby"));
      await this.pc.setLocalDescription(await this.pc.createOffer());
      if (!this.sendDescription()) this.fail("offline");
    });
  }

  async answer(sdp: string): Promise<void> {
    await this.negotiate(async () => {
      await this.pc.setRemoteDescription({ type: "offer", sdp });
      this.flushCandidates();
      await this.pc.setLocalDescription(await this.pc.createAnswer());
      if (!this.sendDescription()) this.fail("offline");
    });
  }

  async acceptAnswer(sdp: string): Promise<void> {
    if (!this.awaitingAnswer) return;
    // Cleared before awaiting: from here on a new offer from the peer is a
    // rebuild on their side, not glare.
    this.awaitingAnswer = false;
    await this.negotiate(async () => {
      await this.pc.setRemoteDescription({ type: "answer", sdp });
      this.flushCandidates();
    });
  }

  /** Repeats our offer or answer, in case the first copy never arrived. */
  sendDescription(): boolean {
    const description = this.isClosed ? null : this.pc.localDescription;
    if (!description || (description.type !== "offer" && description.type !== "answer")) return true;
    return this.events.signal({ kind: description.type, sdp: description.sdp, session: this.session });
  }

  addCandidate(candidate: RTCIceCandidateInit): void {
    if (this.isClosed) return;
    if (!this.remoteReady) {
      if (this.pendingCandidates.length < MAX_PENDING_CANDIDATES) this.pendingCandidates.push(candidate);
      return;
    }
    // One unusable candidate is not fatal, others may still connect.
    this.pc.addIceCandidate(candidate).catch(() => {});
  }

  send(data: string | ArrayBuffer): boolean {
    if (!this.isOpen) return false;
    try {
      // The overloads of send() do not accept a union.
      if (typeof data === "string") this.channel!.send(data);
      else this.channel!.send(data);
      return true;
    } catch {
      // Deferred so callers are never re-entered while updating their state.
      queueMicrotask(() => this.fail("connection-lost"));
      return false;
    }
  }

  close(): void {
    if (this.isClosed) return;
    this.state = "closed";
    this.cancelConnectDeadline();
    this.cancelGrace?.();
    this.pc.onicecandidate = null;
    this.pc.onconnectionstatechange = null;
    this.pc.ondatachannel = null;
    if (this.channel) {
      this.channel.onopen = null;
      this.channel.onclose = null;
      this.channel.onmessage = null;
      this.channel.onbufferedamountlow = null;
      this.channel.close();
    }
    this.pc.close();
  }

  fail(reason: LinkDownReason, closedByPeer = false): void {
    if (this.isClosed) return;
    this.close();
    this.events.down(reason, closedByPeer);
  }

  private async negotiate(steps: () => Promise<void>): Promise<void> {
    try {
      await steps();
    } catch {
      this.fail("connect-failed");
    }
  }

  private flushCandidates(): void {
    this.remoteReady = true;
    for (const candidate of this.pendingCandidates.splice(0)) this.addCandidate(candidate);
  }

  private attachChannel(channel: RTCDataChannel): void {
    this.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = BUFFERED_AMOUNT_LOW_THRESHOLD;
    channel.onopen = () => this.markOpen();
    channel.onclose = () => this.fail(this.downReason(), this.pc.connectionState === "connected");
    channel.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      this.markOpen();
      this.events.message(event.data);
    };
    channel.onbufferedamountlow = () => this.events.drain();
    // A channel announced by the peer may already be open, without an event.
    if (channel.readyState === "open") this.markOpen();
  }

  private markOpen(): void {
    if (this.state !== "connecting") return;
    this.state = "open";
    this.cancelConnectDeadline();
    this.events.open();
  }

  private handleConnectionState(): void {
    const state = this.pc.connectionState;
    if (state === "failed" || state === "closed") {
      this.fail(this.downReason());
    } else if (state === "disconnected") {
      this.cancelGrace ??= startDeadline(DISCONNECT_GRACE_MS, () => this.fail(this.downReason()));
    } else if (state === "connected") {
      this.cancelGrace?.();
      this.cancelGrace = null;
    }
  }

  private downReason(): LinkDownReason {
    return this.state === "open" ? "connection-lost" : "connect-failed";
  }
}
