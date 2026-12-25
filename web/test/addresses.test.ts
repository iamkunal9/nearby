import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lookUpAddresses } from "../src/lib/addresses";

type Handler = (event: { candidate: { candidate: string } | null }) => void;
let pc: { onicecandidate: Handler | null; close: ReturnType<typeof vi.fn> };
const srflx = (address: string) => ({ candidate: { candidate: `candidate:1 1 udp 1 ${address} 5000 typ srflx raddr 0.0.0.0 rport 0` } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("RTCPeerConnection", class {
    onicecandidate: Handler | null = null;
    close = vi.fn();
    constructor() {
      pc = this;
    }
    createDataChannel() {}
    createOffer = async () => ({});
    setLocalDescription = async () => {};
  });
});
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("lookUpAddresses", () => {
  it("finishes as soon as both are known, ignoring local candidates", async () => {
    const result = lookUpAddresses();
    pc.onicecandidate!({ candidate: { candidate: "candidate:1 1 udp 1 abc.local 5000 typ host" } });
    pc.onicecandidate!(srflx("203.0.113.5"));
    pc.onicecandidate!(srflx("2001:db8::1"));
    expect(await result).toEqual({ v4: "203.0.113.5", v6: "2001:db8::1" });
    expect(pc.close).toHaveBeenCalled();
  });

  it("returns what it has when gathering ends or takes too long", async () => {
    const ended = lookUpAddresses();
    pc.onicecandidate!(srflx("203.0.113.5"));
    pc.onicecandidate!({ candidate: null });
    expect(await ended).toEqual({ v4: "203.0.113.5" });

    const slow = lookUpAddresses();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await slow).toEqual({});
  });

  it("finds nothing where WebRTC is unavailable", async () => {
    vi.stubGlobal("RTCPeerConnection", undefined);
    expect(await lookUpAddresses()).toEqual({});
  });
});
