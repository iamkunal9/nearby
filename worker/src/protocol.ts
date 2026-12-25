export type DeviceType = "phone" | "tablet" | "desktop";

export interface PeerInfo {
  id: string;
  name: string;
  deviceType?: DeviceType;
}

export type ClientMessage = { type: "signal"; target: string; data: SignalPayload };

// "peer-joined" is an upsert: a peer that reconnects (new network, new name)
// is announced again under the same id.
export type ServerMessage =
  | { type: "peers"; peers: PeerInfo[] }
  | { type: "peer-joined"; peer: PeerInfo }
  | { type: "peer-left"; peerId: string }
  | { type: "signal"; from: string; data: SignalPayload };

// `session` identifies one RTCPeerConnection attempt, so signals belonging to
// a connection that has since been replaced can be told apart and dropped.
export type SignalPayload =
  | { kind: "offer"; sdp: string; session: string }
  | { kind: "answer"; sdp: string; session: string }
  | { kind: "ice-candidate"; candidate: RTCIceCandidateInit; session: string };

// Heartbeat: plain text frames, not JSON. The Durable Object answers with
// setWebSocketAutoResponse, so a ping does not wake a hibernating room.
export const HEARTBEAT_PING = "ping";
export const HEARTBEAT_PONG = "pong";
