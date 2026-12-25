import {
  type ClientMessage,
  type DeviceType,
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  type ServerMessage,
} from "./protocol";

const INITIAL_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 10000;
/** A socket that lived this long was a real connection, so backoff starts over. */
const STABLE_CONNECTION_MS = 10_000;
export const CONNECT_TIMEOUT_MS = 10_000;
export const PING_INTERVAL_MS = 25_000;
export const PONG_TIMEOUT_MS = 10_000;
/** Used on return to the page, when someone is looking and waiting. */
export const PROBE_TIMEOUT_MS = 3000;
/** A timer this late means the page was frozen and proves nothing about the server. */
const FROZEN_MARGIN_MS = 2000;

export interface SignalingOptions {
  /** Proves to the server that a second socket for the same peer id is ours. */
  token: string;
  deviceType?: DeviceType;
  /** Which room to join, see roomNameFor in the worker. Default: this network's. */
  room?: Record<string, string>;
}

type Timer = ReturnType<typeof setTimeout>;

export class SignalingClient {
  private ws: WebSocket | null = null;
  /** The socket being opened. `ws` keeps working until this one has taken over. */
  private next: WebSocket | null = null;
  private started = false;
  private reconnectTimer: Timer | null = null;
  private connectTimer: Timer | null = null;
  private pingTimer: Timer | null = null;
  private pongTimer: Timer | null = null;
  private pongDeadline = 0;
  /** Servers from before the heartbeat never answer; their silence means nothing. */
  private serverAnswersPings = false;
  private reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
  private openedAt = 0;

  onMessage: (message: ServerMessage) => void = () => {};
  onOpen: () => void = () => {};
  onClose: () => void = () => {};

  constructor(
    private baseUrl: string,
    private peerId: string,
    private deviceName: string,
    private options: SignalingOptions
  ) {}

  connect(): void {
    this.started = true;
    if (!this.ws && !this.next) this.openSocket();
  }

  isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** Call when the page becomes visible or the network returns. */
  reconnectNow(): void {
    if (!this.started || this.next) return;
    if (this.isOpen()) {
      // Sleep or a network change can kill a socket without a close event.
      this.ping(PROBE_TIMEOUT_MS);
      return;
    }
    this.reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
    this.replaceLostSocket();
  }

  /** Returns false when the message could not be sent. */
  send(message: ClientMessage): boolean {
    return this.sendRaw(JSON.stringify(message));
  }

  /** The server only learns a name on connecting, so this reconnects under the same id. */
  setDeviceName(name: string): void {
    if (name === this.deviceName) return;
    this.deviceName = name;
    if (this.started) this.openSocket();
  }

  close(): void {
    this.started = false;
    this.clearReconnectTimer();
    this.retireNext();
    this.retireCurrent();
  }

  private sendRaw(data: string): boolean {
    if (!this.isOpen()) return false;
    try {
      this.ws!.send(data);
      return true;
    } catch {
      return false;
    }
  }

  private openSocket(): void {
    this.clearReconnectTimer();
    this.retireNext();
    const params = [
      `peerId=${encodeURIComponent(this.peerId)}`,
      `deviceName=${encodeURIComponent(this.deviceName)}`,
      ...(this.options.deviceType ? [`deviceType=${this.options.deviceType}`] : []),
      `token=${encodeURIComponent(this.options.token)}`,
      ...Object.entries(this.options.room ?? {}).map(([key, value]) => `${key}=${encodeURIComponent(value)}`),
    ];
    const ws = new WebSocket(`${this.baseUrl}?${params.join("&")}`);
    this.next = ws;
    ws.onopen = () => {
      this.clearConnectTimer();
      // The new socket is registered by now, so the server treats the old
      // one's end as a replacement and not as this device leaving.
      this.retireCurrent();
      this.next = null;
      this.ws = ws;
      this.openedAt = Date.now();
      this.schedulePing();
      this.onOpen();
    };
    ws.onclose = () => this.handleClose(ws);
    ws.onmessage = (event: MessageEvent<unknown>) => {
      if (ws === this.ws) this.handleMessage(event.data);
    };
    this.connectTimer = setTimeout(() => {
      detach(ws);
      this.handleClose(ws);
    }, CONNECT_TIMEOUT_MS);
  }

  private handleClose(ws: WebSocket): void {
    if (ws === this.next) {
      this.clearConnectTimer();
      this.next = null;
      this.scheduleReconnect();
      // While renaming, the previous socket may still be serving us.
      if (!this.ws) this.onClose();
      return;
    }
    if (ws !== this.ws) return;
    this.ws = null;
    this.stopHeartbeat();
    if (Date.now() - this.openedAt >= STABLE_CONNECTION_MS) this.reconnectDelayMs = INITIAL_RECONNECT_DELAY_MS;
    // With a successor on its way this is just the handover.
    if (this.next) return;
    this.scheduleReconnect();
    this.onClose();
  }

  private handleMessage(data: unknown): void {
    // Whatever arrives proves that the socket is alive.
    this.clearPongTimer();
    if (data === HEARTBEAT_PONG) {
      this.serverAnswersPings = true;
      return;
    }
    if (typeof data !== "string") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) return;
    this.onMessage(parsed as ServerMessage);
  }

  private schedulePing(): void {
    if (this.pingTimer !== null) clearTimeout(this.pingTimer);
    this.pingTimer = setTimeout(() => {
      this.schedulePing();
      this.ping(PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  }

  private ping(timeoutMs: number): void {
    this.sendRaw(HEARTBEAT_PING);
    if (!this.serverAnswersPings) return;
    const deadline = Date.now() + timeoutMs;
    // Repeated probes must not keep pushing the deadline of the first one back.
    if (this.pongTimer !== null && this.pongDeadline <= deadline && this.pongDeadline > Date.now()) return;
    this.clearPongTimer();
    this.pongDeadline = deadline;
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      if (Date.now() - deadline > FROZEN_MARGIN_MS) this.ping(timeoutMs);
      else this.replaceLostSocket();
    }, timeoutMs);
  }

  /** Gives up on a socket without waiting for a close event that may never come. */
  private replaceLostSocket(): void {
    const hadSocket = this.ws !== null;
    this.retireCurrent();
    if (!this.next) this.openSocket();
    if (hadSocket) this.onClose();
  }

  private retireCurrent(): void {
    const ws = this.ws;
    this.ws = null;
    this.stopHeartbeat();
    if (ws) detach(ws);
  }

  private retireNext(): void {
    this.clearConnectTimer();
    const ws = this.next;
    this.next = null;
    if (ws) detach(ws);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) clearTimeout(this.pingTimer);
    this.pingTimer = null;
    this.clearPongTimer();
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) clearTimeout(this.pongTimer);
    this.pongTimer = null;
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    // Jitter keeps a room full of devices from returning in step after an outage.
    const delay = this.reconnectDelayMs * (0.5 + Math.random() / 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_DELAY_MS);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}

/** Silences and closes a socket whose events no longer matter. */
function detach(ws: WebSocket): void {
  ws.onopen = null;
  ws.onclose = null;
  ws.onmessage = null;
  ws.close();
}
