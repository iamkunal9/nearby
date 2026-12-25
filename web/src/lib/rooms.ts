import { lookUpAddresses, type PublicAddresses } from "./addresses";
import type { ClientMessage, PeerInfo, ServerMessage } from "./protocol";
import { SignalingClient, type SignalingOptions } from "./signaling";

/** A copy that took another room's route arrives well within this. */
const DUPLICATE_WINDOW_MS = 10_000;
/** Lookups go over UDP, so one kind of address missing may just be a lost packet. */
export const LOOKUP_RETRY_DELAYS_MS = [2000, 8000, 30_000];

/**
 * network: devices that reach the server from the same address.
 * dual:    devices on the same Wi-Fi, whether they reach it over IPv4 or IPv6.
 * link:    devices the user linked with a code, wherever they are.
 */
type RoomKind = "network" | "dual" | "link";

interface Room {
  client: SignalingClient;
  peers: Map<string, PeerInfo>;
}

/** Every room this device is in, presented as one. A device in several counts once. */
export class Rooms {
  private rooms = new Map<RoomKind, Room>();
  private started = false;
  private linkCode: string | null = null;
  private dualKey = "";
  private lookup = 0;
  private lookupTimer: ReturnType<typeof setTimeout> | undefined;
  /** The network may be a different one after losing the connection. */
  private addressesStale = true;
  private seen = new Map<string, { room: Room; at: number }>();

  onMessage: (message: ServerMessage) => void = () => {};
  /** A room connected or disconnected; see isOpen. */
  onStatus: () => void = () => {};
  /** Ids of the devices currently present through the link code. */
  onLinkedPeers: (ids: string[]) => void = () => {};

  constructor(
    private url: string,
    private peerId: string,
    private deviceName: string,
    private options: SignalingOptions,
    private findAddresses: () => Promise<PublicAddresses> = lookUpAddresses
  ) {}

  connect(): void {
    if (this.started) return;
    this.started = true;
    const network = this.open("network");
    network.client.onOpen = () => {
      this.onStatus();
      if (this.addressesStale) void this.updateDual();
    };
    network.client.onClose = () => {
      this.addressesStale = true;
      this.onStatus();
    };
    if (this.linkCode) this.open("link", { link: this.linkCode });
  }

  close(): void {
    this.started = false;
    this.lookup++;
    clearTimeout(this.lookupTimer);
    for (const { client } of this.rooms.values()) client.close();
    this.rooms.clear();
    this.seen.clear();
  }

  isOpen(): boolean {
    return [...this.rooms.values()].some(({ client }) => client.isOpen());
  }

  reconnectNow(): void {
    for (const { client } of this.rooms.values()) client.reconnectNow();
  }

  setDeviceName(name: string): void {
    this.deviceName = name;
    for (const { client } of this.rooms.values()) client.setDeviceName(name);
  }

  setLinkCode(code: string | null): void {
    if (code === this.linkCode) return;
    this.linkCode = code;
    if (!this.started) return;
    this.leave("link");
    if (code) this.open("link", { link: code });
  }

  /**
   * Goes through every room the target is in. Switching networks or a VPN on
   * leaves dead sockets behind that still look open, on either side.
   */
  send(message: ClientMessage): boolean {
    const rooms = [...this.rooms.values()];
    const shared = rooms.filter(({ client, peers }) => client.isOpen() && peers.has(message.target));
    const routes = shared.length > 0 ? shared : rooms;
    return routes.map(({ client }) => client.send(message)).some(Boolean);
  }

  private open(kind: RoomKind, params?: Record<string, string>): Room {
    const client = new SignalingClient(this.url, this.peerId, this.deviceName, { ...this.options, room: params });
    const room: Room = { client, peers: new Map() };
    client.onOpen = client.onClose = () => this.onStatus();
    client.onMessage = (message) => this.handle(room, message);
    this.rooms.set(kind, room);
    client.connect();
    return room;
  }

  private leave(kind: RoomKind): void {
    const room = this.rooms.get(kind);
    if (!room) return;
    this.rooms.delete(kind);
    room.client.close();
    for (const peerId of room.peers.keys()) {
      if (!this.isPresent(peerId)) this.onMessage({ type: "peer-left", peerId });
    }
    if (kind === "link") this.reportLinked();
    this.onStatus();
  }

  private isPresent(peerId: string): boolean {
    return [...this.rooms.values()].some(({ peers }) => peers.has(peerId));
  }

  private async updateDual(attempt = 0): Promise<void> {
    this.addressesStale = false;
    clearTimeout(this.lookupTimer);
    const lookup = ++this.lookup;
    const { v4, v6 } = await this.findAddresses();
    if (lookup !== this.lookup) return;
    if (!v4 || !v6) {
      // A shared room from before stays: at worst nobody else is in it.
      const delay = LOOKUP_RETRY_DELAYS_MS[attempt];
      if (delay) this.lookupTimer = setTimeout(() => void this.updateDual(attempt + 1), delay);
      return;
    }
    const key = `${v4}|${v6}`;
    if (key === this.dualKey) return;
    this.dualKey = key;
    this.leave("dual");
    this.open("dual", { v4, v6 });
  }

  private handle(room: Room, message: ServerMessage): void {
    switch (message.type) {
      case "peers": {
        room.peers = new Map(message.peers.map((peer) => [peer.id, peer]));
        const all = new Map<string, PeerInfo>();
        // This list is the newest, so its names win.
        for (const { peers } of [...this.rooms.values(), room]) peers.forEach((peer, id) => all.set(id, peer));
        this.onMessage({ type: "peers", peers: [...all.values()] });
        break;
      }
      case "peer-joined":
        room.peers.set(message.peer.id, message.peer);
        this.onMessage(message);
        break;
      case "peer-left":
        room.peers.delete(message.peerId);
        if (!this.isPresent(message.peerId)) this.onMessage(message);
        break;
      case "signal":
        if (!this.isCopy(room, message)) this.onMessage(message);
        return;
      default:
        return;
    }
    if (room === this.rooms.get("link")) this.reportLinked();
  }

  /** The same signal by way of another room. Repeats in one room are deliberate. */
  private isCopy(room: Room, message: ServerMessage): boolean {
    const now = Date.now();
    for (const [key, { at }] of this.seen) if (now - at > DUPLICATE_WINDOW_MS) this.seen.delete(key);
    const key = JSON.stringify(message);
    const first = this.seen.get(key);
    if (first && first.room !== room && first.room.client.isOpen()) return true;
    this.seen.set(key, { room, at: now });
    return false;
  }

  private reportLinked(): void {
    this.onLinkedPeers([...(this.rooms.get("link")?.peers.keys() ?? [])]);
  }
}
