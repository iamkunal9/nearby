import { ICE_SERVERS } from "./webrtc";

const LOOKUP_TIMEOUT_MS = 5000;

export interface PublicAddresses {
  v4?: string;
  v6?: string;
}

/**
 * This device's public addresses, as STUN servers see them. A web page can't
 * choose between IPv4 and IPv6 for its own requests, but WebRTC tries both.
 * Resolves with whatever was found in time.
 */
export function lookUpAddresses(): Promise<PublicAddresses> {
  return new Promise((resolve) => {
    const found: PublicAddresses = {};
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    } catch {
      return resolve(found);
    }
    const timer = setTimeout(finish, LOOKUP_TIMEOUT_MS);
    function finish() {
      clearTimeout(timer);
      pc.onicecandidate = null;
      pc.close();
      resolve(found);
    }
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return finish();
      // "candidate:<id> <component> <protocol> <priority> <address> <port> typ <type> …"
      const fields = candidate.candidate.split(" ");
      if (fields[7] !== "srflx") return;
      found[fields[4].includes(":") ? "v6" : "v4"] ??= fields[4];
      if (found.v4 && found.v6) finish();
    };
    // Without a channel there is nothing to connect, and nothing is looked up.
    pc.createDataChannel("lookup");
    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .catch(finish);
  });
}
