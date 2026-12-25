import { describe, it, expect } from "vitest";
import { roomKeyForIp } from "../src/index";

describe("roomKeyForIp", () => {
  it("returns the full address for IPv4", () => {
    expect(roomKeyForIp("203.0.113.5")).toBe("203.0.113.5");
  });

  it("groups two IPv6 addresses on the same /64 into the same key", () => {
    const deviceA = roomKeyForIp("2405:201:5c10:20ba:b5b1:13ba:23a9:4ae5");
    const deviceB = roomKeyForIp("2405:201:5c10:20ba:9d56:353:1755:7791");
    expect(deviceA).toBe(deviceB);
  });

  it("keeps different /64 prefixes distinct", () => {
    const deviceA = roomKeyForIp("2405:201:5c10:20ba:b5b1:13ba:23a9:4ae5");
    const deviceC = roomKeyForIp("2001:db8:aaaa:bbbb:1111:2222:3333:4444");
    expect(deviceA).not.toBe(deviceC);
  });

  it("expands :: compression before taking the /64 prefix", () => {
    expect(roomKeyForIp("2405:201:5c10:20ba::1")).toBe("2405:201:5c10:20ba");
    expect(roomKeyForIp("::1")).toBe("0:0:0:0");
  });

  it("ignores case and leading zeros", () => {
    expect(roomKeyForIp("2001:0DB8:00AA:0000:1::1")).toBe("2001:db8:aa:0");
    expect(roomKeyForIp("2001:db8:aa::2")).toBe("2001:db8:aa:0");
  });

  it("maps every spelling of an IPv4-mapped address to the IPv4 room", () => {
    for (const ip of [
      "::ffff:203.0.113.5",
      "::FFFF:203.0.113.5",
      "::ffff:cb00:7105",
      "0000:0000:0000:0000:0000:ffff:cb00:7105",
    ]) {
      expect(roomKeyForIp(ip)).toBe("203.0.113.5");
    }
  });

  it("does not treat other addresses as IPv4-mapped", () => {
    expect(roomKeyForIp("64:ff9b::203.0.113.5")).toBe("64:ff9b:0:0");
  });
});
