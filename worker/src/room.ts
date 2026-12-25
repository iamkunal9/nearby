import {
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  type ClientMessage,
  type DeviceType,
  type PeerInfo,
  type ServerMessage,
} from "./protocol";

declare global {
  // The Workers types have no WebRTC. The server relays candidates without
  // looking inside them, so an opaque object is all protocol.ts needs here.
  interface RTCIceCandidateInit {
    [key: string]: unknown;
  }
}

export interface Env {
  ROOM: DurableObjectNamespace;
}

// A socket without an attachment is not a peer: retired sockets have theirs
// cleared, so whatever still arrives on them is ignored.
interface Attachment {
  peerId: string;
  deviceName: string;
  deviceType?: DeviceType;
  token?: string;
  joinedAt?: number;
}

const DEFAULT_DEVICE_NAME = "Unknown device";
const MAX_DEVICE_NAME_LENGTH = 40;
const MAX_MESSAGE_BYTES = 64 * 1024;

// Clients ping every 25 s, but browsers throttle timers in background tabs to
// about one a minute. This allows for two throttled pings plus some slack.
const SILENT_SOCKET_TIMEOUT_MS = 150_000;

const CLOSE_REPLACED = 4001;
const CLOSE_TIMED_OUT = 4002;

const PEER_ID_PATTERN = /^[\w-]{1,64}$/;
// Ids of this form are the SHA-256 of the owner's token, see derivePeerId in
// web/src/lib/identity.ts. Older clients still pick random UUIDs.
const DERIVED_ID_PATTERN = /^[0-9a-f]{64}$/;
const TOKEN_PATTERN = /^[\x21-\x7e]{1,128}$/;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function cleanDeviceName(raw: string | null): string {
  // Bidi overrides go too: they would reorder the text around the name.
  const printable = (raw ?? "").replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, "").trim();
  // Spreading iterates code points, so an emoji is never cut in half.
  const clamped = [...printable].slice(0, MAX_DEVICE_NAME_LENGTH).join("").trim();
  return clamped || DEFAULT_DEVICE_NAME;
}

function parseDeviceType(raw: string | null): DeviceType | undefined {
  return raw === "phone" || raw === "tablet" || raw === "desktop" ? raw : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSignalPayload(data: unknown): boolean {
  if (!isObject(data) || typeof data.session !== "string") return false;
  switch (data.kind) {
    case "offer":
    case "answer":
      return typeof data.sdp === "string";
    case "ice-candidate":
      return isObject(data.candidate);
    default:
      return false;
  }
}

function parseClientMessage(message: string): ClientMessage | null {
  // The length check spares encoding a huge string just to measure it.
  if (message.length > MAX_MESSAGE_BYTES) return null;
  if (new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return null;
  }
  if (!isObject(parsed) || parsed.type !== "signal") return null;
  if (typeof parsed.target !== "string" || !PEER_ID_PATTERN.test(parsed.target)) return null;
  if (!isSignalPayload(parsed.data)) return null;
  return parsed as unknown as ClientMessage;
}

export class Room implements DurableObject {
  constructor(
    private state: DurableObjectState,
    private env: Env
  ) {
    this.state.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(HEARTBEAT_PING, HEARTBEAT_PONG)
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected websocket", { status: 426 });
    }

    // Everything is bounded before the socket is accepted: attachments have a
    // size limit, and an accepted socket without one would linger in the room.
    const params = new URL(request.url).searchParams;
    const peerId = params.get("peerId");
    if (!peerId) {
      return new Response("Missing peerId", { status: 400 });
    }
    if (!PEER_ID_PATTERN.test(peerId)) {
      return new Response("Invalid peerId", { status: 400 });
    }
    const token = params.get("token") ?? undefined;
    if (token !== undefined && !TOKEN_PATTERN.test(token)) {
      return new Response("Invalid token", { status: 400 });
    }
    if (DERIVED_ID_PATTERN.test(peerId) && (!token || (await sha256Hex(token)) !== peerId)) {
      return new Response("Token does not match peerId", { status: 403 });
    }
    const deviceName = cleanDeviceName(params.get("deviceName"));
    const deviceType = parseDeviceType(params.get("deviceType"));

    this.evictSilentSockets(peerId);
    if (this.livePeers(peerId).some(({ attachment }) => attachment.token !== token)) {
      return new Response("peerId is in use", { status: 409 });
    }

    const previous = this.state.getWebSockets(peerId);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.state.acceptWebSocket(server, [peerId]);
    server.serializeAttachment({
      peerId,
      deviceName,
      deviceType,
      token,
      joinedAt: Date.now(),
    } satisfies Attachment);
    for (const ws of previous) this.retire(ws, CLOSE_REPLACED, "Replaced by a newer connection");

    this.send(server, { type: "peers", peers: this.listPeers(peerId) });
    this.broadcast(
      { type: "peer-joined", peer: { id: peerId, name: deviceName, deviceType } },
      peerId
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    const sender = this.readAttachment(ws);
    if (!sender) return;
    const parsed = parseClientMessage(message);
    if (!parsed) return;

    for (const target of this.livePeers(parsed.target)) {
      this.send(target.ws, { type: "signal", from: sender.peerId, data: parsed.data });
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.leave(ws);
    // Before compatibility date 2026-04-07 the runtime does not answer a Close
    // frame itself, and the client would report an abnormal 1006 closure.
    // 1005, 1006 and 1015 only describe a closure and may not be sent.
    if (code === 1005 || code === 1006 || code === 1015) this.close(ws);
    else this.close(ws, code, reason);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.leave(ws);
    this.close(ws);
  }

  private leave(ws: WebSocket): void {
    const attachment = this.readAttachment(ws);
    if (!attachment) return;
    // The runtime may or may not still list the closing socket. Without its
    // attachment it can no longer count as a live socket of this peer.
    ws.serializeAttachment(null);
    this.announceLeft(attachment.peerId);
  }

  private announceLeft(peerId: string): void {
    if (this.livePeers(peerId).length > 0) return;
    this.broadcast({ type: "peer-left", peerId }, peerId);
  }

  private retire(ws: WebSocket, code: number, reason: string): void {
    ws.serializeAttachment(null);
    this.close(ws, code, reason);
  }

  // Devices that vanish without closing (sleep, lost Wi-Fi) would be listed
  // until TCP gives up. Checking when someone joins needs no alarm, so the room
  // can keep hibernating. A live client that is evicted sees the close and can
  // reconnect.
  private evictSilentSockets(joiningPeerId: string): void {
    const now = Date.now();
    const evicted = new Set<string>();
    for (const { ws, attachment } of this.livePeers()) {
      const lastPing = this.state.getWebSocketAutoResponseTimestamp(ws)?.getTime();
      // Clients from before the heartbeat never ping and send no token, so
      // their silence means nothing. Others are given time for a first ping.
      const lastSeen = lastPing ?? (attachment.token ? attachment.joinedAt : undefined);
      if (lastSeen === undefined || now - lastSeen <= SILENT_SOCKET_TIMEOUT_MS) continue;
      this.retire(ws, CLOSE_TIMED_OUT, "No heartbeat");
      evicted.add(attachment.peerId);
    }
    // The joining peer is being replaced, not leaving.
    evicted.delete(joiningPeerId);
    for (const peerId of evicted) this.announceLeft(peerId);
  }

  private readAttachment(ws: WebSocket): Attachment | null {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    return typeof attachment?.peerId === "string" ? attachment : null;
  }

  private livePeers(peerId?: string): { ws: WebSocket; attachment: Attachment }[] {
    return this.state.getWebSockets(peerId).flatMap((ws) => {
      if (ws.readyState !== WebSocket.READY_STATE_OPEN) return [];
      const attachment = this.readAttachment(ws);
      return attachment ? [{ ws, attachment }] : [];
    });
  }

  private listPeers(excludePeerId: string): PeerInfo[] {
    const peers = new Map<string, PeerInfo>();
    for (const { attachment } of this.livePeers()) {
      const { peerId: id, deviceName: name, deviceType } = attachment;
      if (id !== excludePeerId) peers.set(id, { id, name, deviceType });
    }
    return [...peers.values()];
  }

  private broadcast(message: ServerMessage, excludePeerId: string): void {
    for (const { ws, attachment } of this.livePeers()) {
      if (attachment.peerId !== excludePeerId) this.send(ws, message);
    }
  }

  // One broken socket must not keep a message from the rest of the room. Its
  // own close or error event does the cleanup.
  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch (error) {
      console.warn("Could not send to a socket", error);
    }
  }

  private close(ws: WebSocket, code?: number, reason?: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}
