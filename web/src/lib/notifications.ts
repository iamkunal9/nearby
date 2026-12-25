export type NotificationState = "on" | "off" | "blocked" | "unsupported";

// Android browsers expose Notification but throw from the constructor: there it
// only works through a service worker, which this app does not have.
let constructorFailed = false;

export function notificationState(): NotificationState {
  if (typeof Notification === "undefined" || constructorFailed || /Android/.test(navigator.userAgent)) {
    return "unsupported";
  }
  if (Notification.permission === "granted") return "on";
  return Notification.permission === "denied" ? "blocked" : "off";
}

export async function requestNotificationPermission(): Promise<NotificationState> {
  if (notificationState() === "off") {
    try {
      await Notification.requestPermission();
    } catch {
      return "unsupported";
    }
  }
  return notificationState();
}

export function notifyReceived(title: string, body: string): void {
  if (notificationState() !== "on" || !document.hidden) return;
  try {
    const notification = new Notification(title, { body });
    notification.onclick = () => window.focus();
  } catch {
    constructorFailed = true;
  }
}

// Browsers allow only a handful of live AudioContexts per page, so share one.
let audioContext: AudioContext | null = null;

export function playBlop(): void {
  try {
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    audioContext ??= new AudioCtx();
    const ctx = audioContext;
    if (ctx.state === "suspended") {
      // Without a prior tap or key press the browser holds the sound back and
      // would play it at some later, unrelated moment.
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;

    [660, 880].forEach((frequency, index) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      gain.connect(ctx.destination);

      const start = now + index * 0.09;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.2, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.08);

      oscillator.start(start);
      oscillator.stop(start + 0.09);
    });
  } catch {
    // A missing sound must never cost anyone a received file.
  }
}
