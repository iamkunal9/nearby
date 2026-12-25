import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanDeviceName, detectDeviceType } from "../src/lib/device";
import { canPreview, canShareFile, downloadBlob, readDrop } from "../src/lib/files";
import { assignSlots, clearShare, PANEL_WIDTH, radarLayout, slotBoxes, slotPoint } from "../src/lib/radarLayout";
import { describeFailure, formatBytes, formatTimeLeft, isFinished, leadTransfer } from "../src/lib/transferStatus";
import type { FailureReason, Transfer } from "../src/lib/transferTypes";

describe("radar layout", () => {
  it("never moves a device when others join or leave", () => {
    const first = assignSlots(new Map(), ["a", "b"], 5);
    const joined = assignSlots(first, ["a", "b", "c"], 5);
    expect(joined.get("a")).toBe(first.get("a"));
    expect(joined.get("b")).toBe(first.get("b"));
    const left = assignSlots(joined, ["b", "c"], 5);
    expect(left.get("b")).toBe(joined.get("b"));
    expect(left.get("c")).toBe(joined.get("c"));
  });

  it("moves back inside the ring after a crowd leaves", () => {
    const crowd = assignSlots(new Map(), ["a", "b", "c", "d", "e", "f"], 6);
    expect(assignSlots(crowd, ["f"], 5).get("f")).toBe(0);
  });

  const viewports = [
    [320, 568], [375, 667], [390, 844], [430, 932], [844, 390], [768, 1024], [1024, 700], [1280, 720], [1280, 800], [1920, 1080],
  ];

  it("keeps the ring on every common screen, and lists what would not fit", () => {
    for (const [width, height] of viewports) {
      // Only a phone on its side is too low for a ring.
      expect(radarLayout({ width, height }, false, 5) === null, `${width}x${height}`).toBe(height < 400);
      expect(radarLayout({ width, height }, false, 9)).toBeNull();
    }
    expect(radarLayout({ width: 390, height: 844 }, false, 5)?.capacity).toBe(5);
    expect(radarLayout({ width: 1280, height: 800 }, false, 6)?.capacity).toBe(8);
  });

  it("keeps full rings free of overlap, two-line names and the panel included", () => {
    let checked = 0;
    for (const [width, height] of viewports) {
      for (const hasPanel of [false, true]) {
        for (let count = 1; count <= 8; count++) {
          const layout = radarLayout({ width, height }, hasPanel, count);
          if (!layout) continue;
          checked++;
          const you = { left: -layout.you / 2, right: layout.you / 2, top: -layout.you / 2, bottom: layout.you / 2 + 20 };
          const devices = Array.from({ length: layout.capacity }, (_, slot) =>
            slotBoxes(layout, slotPoint(layout.capacity, slot, layout.radius))
          );
          const boxes = [you, ...devices.flat()];
          const where = `${count} on ${width}x${height}`;
          boxes.forEach((a, i) =>
            boxes.slice(i + 1).forEach((b) => {
              expect(a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom, where).toBe(true);
            })
          );
          for (const [, label] of devices) {
            expect(label.right, where).toBeLessThanOrEqual(width >= 1280 ? width / 2 - PANEL_WIDTH - 36 : width / 2);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(80);
  });

  it("stops what travels to a device short of its name", () => {
    const layout = radarLayout({ width: 1280, height: 800 }, false, 3)!;
    for (let slot = 0; slot < layout.capacity; slot++) {
      const point = slotPoint(layout.capacity, slot, layout.radius);
      const share = clearShare(layout, point);
      expect(share).toBeGreaterThan(0.3);
      const end = { x: point.x * share, y: point.y * share };
      for (const box of slotBoxes(layout, point)) {
        expect(end.x < box.left || end.x > box.right || end.y < box.top || end.y > box.bottom).toBe(true);
      }
    }
  });

  it("does not move or resize the ring when the panel opens on a phone or wide screen", () => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }, { width: 1920, height: 1080 }]) {
      expect(radarLayout(viewport, true, 3)).toEqual(radarLayout(viewport, false, 3));
    }
  });
});

describe("device", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5, "phone"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari", 5, "phone"],
    ["Mozilla/5.0 (Linux; Android 14; SM-X910) Safari", 5, "tablet"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5, "tablet"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0, "desktop"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10, "desktop"],
  ])("recognises %s with %i touch points as %s", (userAgent, maxTouchPoints, expected) => {
    expect(detectDeviceType({ userAgent, maxTouchPoints })).toBe(expected);
  });

  it("never leaves half an emoji at the cut", () => {
    expect(() => encodeURIComponent(cleanDeviceName(`${"x".repeat(39)}😀`))).not.toThrow();
  });
});

describe("files", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("reads every dropped file and tells folders apart", () => {
    const file = new File(["x"], "a.txt");
    const other = new File(["y"], "b.txt");
    const item = (entry: object, value: File) => ({ kind: "file", webkitGetAsEntry: () => entry, getAsFile: () => value });
    const data = {
      items: [
        item({ isDirectory: false, name: "a.txt" }, file),
        item({ isDirectory: true, name: "Photos" }, new File([], "Photos")),
        item({ isDirectory: false, name: "b.txt" }, other),
      ],
    } as unknown as DataTransfer;
    expect(readDrop(data)).toEqual({ files: [file, other], folders: ["Photos"] });
  });

  it("keeps a download URL alive well past the click", () => {
    vi.useFakeTimers();
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    downloadBlob(new Blob(["x"]), "x.txt");
    vi.advanceTimersByTime(60_000);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10 * 60_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:x");
  });
});

describe("large files", () => {
  const sized = (size: number, type = "image/png") => {
    const blob = new Blob(["x"], { type });
    Object.defineProperty(blob, "size", { value: size });
    return blob;
  };

  it("previews only pictures small enough to decode", () => {
    expect(canPreview(sized(5e6))).toBe(true);
    expect(canPreview(sized(5e8))).toBe(false);
    expect(canPreview(sized(5e6, "video/mp4"))).toBe(false);
    expect(canPreview(null)).toBe(false);
  });

  it("does not hand gigabytes to the share sheet, nor even ask about them", () => {
    const canShare = vi.fn(() => true);
    Object.assign(navigator, { canShare });
    try {
      expect(canShareFile(sized(5e6), "a.png")).toBe(true);
      expect(canShareFile(sized(5e9), "b.png")).toBe(false);
      expect(canShare).toHaveBeenCalledTimes(1);
    } finally {
      delete (navigator as any).canShare;
    }
  });
});

describe("wording", () => {
  it("formats sizes and times", () => {
    expect(formatBytes(2.5 * 1024 ** 3)).toBe("2.5 GB");
    expect(formatTimeLeft(42)).toBe("45 seconds left");
    expect(formatTimeLeft(200)).toBe("3 min left");
  });

  it("explains every failure reason differently", () => {
    const reasons: FailureReason[] = [
      "offline", "connect-failed", "connection-lost", "stalled", "no-answer", "unreadable", "too-large", "integrity",
      "no-space", "storage-error",
    ];
    const texts = reasons.map((reason) => describeFailure({ reason, peerName: "Phone", direction: "send", kind: "file" } as Transfer));
    expect(new Set(texts).size).toBe(reasons.length);
    expect(texts[1]).toMatch(/guest/i);
    const mine = describeFailure({ reason: "no-space", peerName: "Phone", direction: "receive", kind: "file" } as Transfer);
    expect(mine).toMatch(/^This device ran out/);
  });

  it("counts an interrupted transfer as running, ahead of what waits behind it", () => {
    const paused = { status: "reconnecting" } as Transfer;
    expect(isFinished(paused)).toBe(false);
    expect(leadTransfer([{ status: "queued" } as Transfer, paused])).toBe(paused);
  });
});
