import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { roomNameFor } from "../src/index";

const V4 = "203.0.113.5";
const V6 = "2001:db8:1:2:aaaa::1";
const V6_NEIGHBOUR = "2001:db8:1:2:bbbb::9";
const name = (ip: string, params: Record<string, string> = {}) => roomNameFor(ip, new URLSearchParams(params));

describe("roomNameFor", () => {
  it("defaults to the verified network", () => {
    expect(name(V4)).toBe(V4);
    expect(name(V6)).toBe("2001:db8:1:2");
  });

  it("brings an IPv4 and an IPv6 connection from one Wi-Fi together", () => {
    const overV4 = name(V4, { v4: V4, v6: V6 });
    expect(overV4).toBe(name(V6_NEIGHBOUR, { v4: V4, v6: V6_NEIGHBOUR }));
    expect(overV4).not.toBe(name(V4));
  });

  it("uses the verified address over a claimed one of the same family", () => {
    const real = name(V4, { v4: V4, v6: V6 });
    expect(name("198.51.100.1", { v4: V4, v6: V6 })).not.toBe(real);
    expect(name("2001:db8:9:9::1", { v4: V4, v6: V6 })).not.toBe(real);
  });

  it("treats an IPv4-mapped connection as IPv4", () => {
    expect(name(`::ffff:${V4}`, { v4: V4, v6: V6 })).toBe(name(V4, { v4: V4, v6: V6 }));
  });

  it("refuses addresses that are missing, malformed or of the wrong family", () => {
    const bad: Record<string, string>[] = [
      { v4: V4 }, { v6: V6 }, { v4: "", v6: V6 }, { v4: V6, v6: V6 }, { v4: V4, v6: V4 },
      { v4: "256.1.1.1", v6: V6 }, { v4: "01.1.1.1", v6: V6 }, { v4: V4, v6: "1:2:3" }, { v4: V4, v6: "g::1" },
      { v4: V4, v6: "1:2:3:4:5:6:7:8:9" }, { v4: V4, v6: `::ffff:${V4}` }, { v4: V4, v6: "x|y" },
    ];
    for (const params of bad) expect(name(V4, params), JSON.stringify(params)).toBeNull();
    expect(name("unknown", { v4: V4, v6: V6 })).toBeNull();
  });

  it("puts a link code before the network, and refuses malformed ones", () => {
    expect(name(V4, { link: "ABCD2345" })).toBe(name("198.51.100.1", { link: "ABCD2345" }));
    expect(name(V4, { link: "ABCD2345" })).not.toBe(name(V4, { link: "ABCD2346" }));
    for (const link of ["", "ABCD234", "ABCD23456", "abcd2345", "ABCD-234", "ABCD2340", "ABCD234I"]) {
      expect(name(V4, { link }), link).toBeNull();
    }
  });
});

describe("GET /room", () => {
  async function peersSeen(ip: string, peerId: string, params: Record<string, string>): Promise<string[]> {
    const res = await SELF.fetch(`https://example.com/room?${new URLSearchParams({ peerId, ...params })}`, {
      headers: { Upgrade: "websocket", "CF-Connecting-IP": ip },
    });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const first = new Promise<string>((resolve) =>
      ws.addEventListener("message", ({ data }) => resolve(data as string), { once: true })
    );
    ws.accept();
    return JSON.parse(await first).peers.map((peer: { id: string }) => peer.id);
  }

  it("lets linked devices on unrelated networks see each other, and nobody else", async () => {
    await peersSeen("198.51.100.201", "vpn", { link: "ABCD2345" });
    expect(await peersSeen(V6, "home", { link: "ABCD2345" })).toEqual(["vpn"]);
    expect(await peersSeen("198.51.100.201", "stranger", {})).toEqual([]);
  });

  it("answers 400 to a room that can't exist", async () => {
    const res = await SELF.fetch("https://example.com/room?peerId=a&link=nope", { headers: { Upgrade: "websocket" } });
    expect(res.status).toBe(400);
  });
});
