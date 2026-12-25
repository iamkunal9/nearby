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

// Same alphabet and length as web/src/lib/link.ts.
const LINK_CODE_PATTERN = /^[2-9A-HJKMNP-TV-Z]{8}$/;

function isIPv4(ip: string): boolean {
  const parts = ip.split(".");
  return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function isIPv6(ip: string): boolean {
  if (ip.length > 45 || !/^[0-9a-f:]+$/i.test(ip) || !ip.includes(":")) return false;
  const hextets = expandIPv6(ip);
  return hextets.length === 8 && hextets.every((part) => /^[0-9a-f]{1,4}$/.test(part)) && !mappedIPv4(hextets);
}

/**
 * The room for a request, or null if it asks for one it can't have.
 *
 * - By default, the network the request verifiably comes from.
 * - `v4` and `v6`: the device's two public addresses. Devices on one Wi-Fi can
 *   reach us over different address families, and meet in the room named after
 *   both. The address in the family of the connection is always the verified
 *   one, so only the other is taken on trust, and nobody gets into a room
 *   without really being on one of its two networks.
 * - `link`: a code shared between devices whose addresses have nothing in
 *   common, such as one behind a VPN. Knowing it is the permission.
 */
export function roomNameFor(ip: string, params: URLSearchParams): string | null {
  const code = params.get("link");
  if (code !== null) return LINK_CODE_PATTERN.test(code) ? `link:${code}` : null;

  const verified = roomKeyForIp(ip);
  const v4 = params.get("v4");
  const v6 = params.get("v6");
  if (v4 === null && v6 === null) return verified;
  if (!v4 || !v6 || !isIPv4(v4) || !isIPv6(v6)) return null;
  if (isIPv4(verified)) return `dual:${verified}|${roomKeyForIp(v6)}`;
  if (isIPv6(ip)) return `dual:${v4}|${verified}`;
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/room") {
      return new Response("Not found", { status: 404 });
    }

    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const name = roomNameFor(ip, url.searchParams);
    if (name === null) return new Response("Invalid room", { status: 400 });
    const id = env.ROOM.idFromName(name);
    const stub = env.ROOM.get(id);
    return stub.fetch(request);
  },
};
