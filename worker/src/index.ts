import { Room } from "./room";

export { Room };

export interface Env {
  ROOM: DurableObjectNamespace;
}

// Returns the 8 hextets in canonical form (lower case, no leading zeros), so
// different spellings of one address compare equal.
function expandIPv6(ip: string): string[] {
  // A dotted-quad tail ("::ffff:203.0.113.5") stands for the last two hextets.
  const hex = ip.replace(
    /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
    (_, a, b, c, d) =>
      `${(Number(a) * 256 + Number(b)).toString(16)}:${(Number(c) * 256 + Number(d)).toString(16)}`
  );
  const [head, tail] = hex.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  const missing =
    tail === undefined ? 0 : Math.max(0, 8 - headParts.length - tailParts.length);
  return [...headParts, ...Array<string>(missing).fill("0"), ...tailParts].map((part) =>
    part.toLowerCase().replace(/^0+(?=.)/, "")
  );
}

// An IPv4-mapped address (::ffff:0:0/96) is an IPv4 client. Its /64 prefix is
// all zeros, which would put every such client on the internet in one room.
function mappedIPv4(hextets: string[]): string | null {
  if (hextets.length !== 8 || hextets.slice(0, 6).join(":") !== "0:0:0:0:0:ffff") return null;
  return hextets
    .slice(6)
    .flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 0xff])
    .join(".");
}

// IPv4 NAT means every device on a LAN shares one public IP, so the raw
// address is a valid room key. IPv6 gives each device on the same LAN its
// own address, so devices only share a network if they share their /64
// prefix (the first 4 hextets) - use that as the room key instead.
export function roomKeyForIp(ip: string): string {
  if (!ip.includes(":")) return ip;
  const hextets = expandIPv6(ip);
  return mappedIPv4(hextets) ?? hextets.slice(0, 4).join(":");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/room") {
      return new Response("Not found", { status: 404 });
    }

    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const id = env.ROOM.idFromName(roomKeyForIp(ip));
    const stub = env.ROOM.get(id);
    return stub.fetch(request);
  },
};
