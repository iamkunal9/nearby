// An in-memory RTCPeerConnection: two instances connect once each has the
// other's description and one of its candidates, as real ones do. Delivery
// uses setImmediate, which the tests leave real while faking timeouts.

declare function setImmediate(callback: () => void): unknown;

const MAX_MESSAGE_SIZE = 65_536;

const sizeOf = (data: string | ArrayBuffer) =>
  typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;

export class FakeDataChannel {
  readyState = "connecting";
  binaryType = "blob";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  maxBufferedSeen = 0;
  bytesSent = 0;
  remote: FakeDataChannel | null = null;
  /** Accept sends but deliver nothing, like a peer that silently vanished. */
  frozen = false;
  private queue: (string | ArrayBuffer)[] = [];
  private pumping = false;

  constructor(readonly label: string) {}

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== "open") throw new DOMException("not open", "InvalidStateError");
    const size = sizeOf(data);
    if (size > MAX_MESSAGE_SIZE) throw new TypeError("message too large");
    this.bufferedAmount += size;
    this.bytesSent += size;
    this.maxBufferedSeen = Math.max(this.maxBufferedSeen, this.bufferedAmount);
    this.queue.push(data);
    this.pump();
  }

  thaw(): void {
    this.frozen = false;
    this.pump();
  }

  close(): void {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    const remote = this.remote;
    // What was already sent still arrives before the close does.
    const rest = this.frozen ? [] : this.queue.splice(0);
    setImmediate(() => {
      if (!remote || remote.readyState === "closed" || this.frozen) return;
      for (const data of rest) remote.onmessage?.({ data });
      if ((remote.readyState as string) === "closed") return;
      remote.readyState = "closed";
      remote.onclose?.();
    });
  }

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    setImmediate(() => {
      this.pumping = false;
      if (this.frozen || this.readyState !== "open") return;
      for (const data of this.queue.splice(0, 4)) {
        const size = sizeOf(data);
        const before = this.bufferedAmount;
        this.bufferedAmount -= size;
        if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) {
          this.onbufferedamountlow?.();
        }
        this.remote?.onmessage?.({ data });
      }
      if (this.queue.length) this.pump();
    });
  }
}

export class FakePeerConnection {
  static all: FakePeerConnection[] = [];
  /** Simulates networks where no direct path exists. */
  static blocked = false;

  static reset(): void {
    FakePeerConnection.all = [];
    FakePeerConnection.blocked = false;
  }
  static get open(): FakePeerConnection[] {
    return FakePeerConnection.all.filter((pc) => pc.connectionState !== "closed");
  }

  readonly index = FakePeerConnection.all.push(this) - 1;
  connectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  channel: FakeDataChannel | null = null;
  onicecandidate: ((event: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((event: { channel: FakeDataChannel }) => void) | null = null;
  private hasCandidate = false;

  createDataChannel(label: string): FakeDataChannel {
    return (this.channel = new FakeDataChannel(label));
  }
  async createOffer() {
    return { type: "offer", sdp: `pc:${this.index}` };
  }
  async createAnswer() {
    if (this.remoteDescription?.type !== "offer") throw new DOMException("no offer", "InvalidStateError");
    return { type: "answer", sdp: `pc:${this.index}` };
  }
  async setLocalDescription(description: { type: string; sdp: string }) {
    if (this.connectionState === "closed") throw new DOMException("closed", "InvalidStateError");
    this.localDescription = description;
    setImmediate(() => {
      // As in browsers, a description read after gathering lists the candidates.
      if (this.localDescription) this.localDescription = { ...description, sdp: `${description.sdp} +candidates` };
      const candidate = { candidate: `candidate:${this.index}`, sdpMid: "0" };
      this.onicecandidate?.({ candidate: { toJSON: () => candidate } });
      this.onicecandidate?.({ candidate: null });
    });
    this.tryConnect();
  }
  async setRemoteDescription(description: { type: string; sdp: string }) {
    if (this.connectionState === "closed") throw new DOMException("closed", "InvalidStateError");
    if (!/^pc:\d+( \+candidates)?$/.test(description.sdp)) throw new DOMException("bad sdp", "OperationError");
    if (description.type === "answer" && this.localDescription?.type !== "offer") {
      throw new DOMException("not offering", "InvalidStateError");
    }
    if (description.type === "offer" && this.localDescription) {
      throw new DOMException("glare", "InvalidStateError");
    }
    this.remoteDescription = description;
    if (description.sdp.endsWith("+candidates")) this.hasCandidate = true;
    this.tryConnect();
  }
  async addIceCandidate(candidate: RTCIceCandidateInit) {
    if (!this.remoteDescription) throw new DOMException("no remote description", "InvalidStateError");
    if (candidate.candidate !== `candidate:${this.remote?.index}`) throw new TypeError("not for this connection");
    this.hasCandidate = true;
    this.tryConnect();
  }
  close(): void {
    if (this.connectionState === "closed") return;
    this.connectionState = "closed";
    this.channel?.close();
  }

  setState(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }

  get remote(): FakePeerConnection | null {
    const index = this.remoteDescription && parseInt(this.remoteDescription.sdp.slice(3));
    return index === null ? null : FakePeerConnection.all[index];
  }

  private get ready(): boolean {
    return !!this.localDescription && this.hasCandidate && this.connectionState === "new";
  }

  private tryConnect(): void {
    const remote = this.remote;
    if (FakePeerConnection.blocked || !remote || remote.remote !== this || !this.ready || !remote.ready) return;
    const [offerer, answerer] = this.channel ? [this, remote] : [remote, this];
    const theirs = new FakeDataChannel(offerer.channel!.label);
    answerer.channel = theirs;
    theirs.remote = offerer.channel;
    offerer.channel!.remote = theirs;
    offerer.connectionState = answerer.connectionState = "connected";
    setImmediate(() => {
      if (offerer.connectionState !== "connected" || answerer.connectionState !== "connected") return;
      theirs.readyState = offerer.channel!.readyState = "open";
      offerer.onconnectionstatechange?.();
      answerer.onconnectionstatechange?.();
      answerer.ondatachannel?.({ channel: theirs });
      theirs.onopen?.();
      offerer.channel!.onopen?.();
    });
  }
}
