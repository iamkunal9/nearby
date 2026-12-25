// web/test/notifications.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static instances: Array<{ title: string; options?: NotificationOptions }> = [];
  constructor(title: string, options?: NotificationOptions) {
    FakeNotification.instances.push({ title, options });
  }
}

function setHidden(value: boolean) {
  Object.defineProperty(document, "hidden", { value, configurable: true });
}

// The module remembers its AudioContext and a throwing Notification.
async function load() {
  vi.resetModules();
  return import("../src/lib/notifications");
}

beforeEach(() => {
  FakeNotification.instances = [];
  FakeNotification.permission = "granted";
  vi.stubGlobal("Notification", FakeNotification);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setHidden(false);
});

describe("notifyReceived", () => {
  it("does not create a Notification when the tab is visible", async () => {
    const { notifyReceived } = await load();
    setHidden(false);

    notifyReceived("Test", "body");

    expect(FakeNotification.instances).toHaveLength(0);
  });

  it("creates a Notification when the tab is hidden and permission is granted", async () => {
    const { notifyReceived } = await load();
    setHidden(true);

    notifyReceived("Test", "body");

    expect(FakeNotification.instances).toEqual([{ title: "Test", options: { body: "body" } }]);
  });

  it("survives a constructor that throws, and reports notifications as unsupported", async () => {
    class Throwing {
      static permission = "granted";
      constructor() {
        throw new TypeError("Illegal constructor");
      }
    }
    vi.stubGlobal("Notification", Throwing);
    const { notifyReceived, notificationState } = await load();
    setHidden(true);

    expect(() => notifyReceived("Test", "body")).not.toThrow();
    expect(notificationState()).toBe("unsupported");
  });
});

describe("notificationState", () => {
  it.each([
    ["granted", "on"],
    ["denied", "blocked"],
    ["default", "off"],
  ] as const)("maps %s to %s", async (permission, state) => {
    FakeNotification.permission = permission;
    const { notificationState } = await load();
    expect(notificationState()).toBe(state);
  });

  it("is unsupported on Android and where the API is missing", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile");
    const { notificationState } = await load();
    expect(notificationState()).toBe("unsupported");

    vi.restoreAllMocks();
    vi.stubGlobal("Notification", undefined);
    expect(notificationState()).toBe("unsupported");
  });
});

describe("playBlop", () => {
  it("reuses one AudioContext", async () => {
    const node = {
      frequency: { value: 0 },
      gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      start() {},
      stop() {},
    };
    const created = vi.fn();
    vi.stubGlobal(
      "AudioContext",
      class {
        state = "running";
        currentTime = 0;
        constructor() {
          created();
        }
        createOscillator = () => node;
        createGain = () => node;
      }
    );
    const { playBlop } = await load();
    playBlop();
    playBlop();
    expect(created).toHaveBeenCalledTimes(1);
  });

  it("never throws", async () => {
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("too many contexts");
        }
      }
    );
    const { playBlop } = await load();
    expect(() => playBlop()).not.toThrow();
  });
});
