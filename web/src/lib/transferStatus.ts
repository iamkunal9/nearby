import type { DeviceType } from "./protocol";
import type { Transfer, TransferStatus } from "./transferTypes";

const FINISHED: TransferStatus[] = ["complete", "failed", "declined", "cancelled"];

export function isFinished(transfer: Transfer): boolean {
  return FINISHED.includes(transfer.status);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export function formatTimeLeft(seconds: number): string {
  if (seconds < 5) return "a few seconds left";
  if (seconds < 60) return `${Math.ceil(seconds / 5) * 5} seconds left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hr ${minutes % 60} min left`;
}

export function describeFailure(transfer: Transfer): string {
  const { peerName, direction, kind } = transfer;
  switch (transfer.reason) {
    case "offline":
      return "You were offline. Try again once you're reconnected.";
    case "connect-failed":
      return `Couldn't open a direct connection to ${peerName}. Guest and office Wi‑Fi often block traffic between devices, and so do some VPNs. Pause any VPN, or try another Wi‑Fi network or a phone hotspot.`;
    case "connection-lost":
      return `Lost the connection to ${peerName}. Keep Nearby open on both devices.`;
    case "stalled":
      return "Nothing moved for a while, so this was stopped. Keep both screens on and stay close to the router.";
    case "no-answer":
      return direction === "send" ? `${peerName} didn't answer.` : "You didn't answer in time.";
    case "unreadable":
      return "This couldn't be read. If it's a folder, zip it first. If the file has moved or changed, choose it again.";
    case "too-large":
      return kind === "text" ? "This note is over the 1 MB limit. Send it as a file instead." : "This file is too large to transfer.";
    case "integrity":
      return direction === "send"
        ? "The file didn't arrive in one piece, so it was thrown away. Send it again."
        : `The file didn't arrive in one piece, so it was thrown away. Ask ${peerName} to send it again.`;
    case "no-space":
      return direction === "send"
        ? `${peerName} ran out of storage space. Once some is freed up there, try again.`
        : `This device ran out of storage space. Free some up, then ask ${peerName} to try again.`;
    case "storage-error":
      return direction === "send"
        ? `${peerName} couldn't write this to its storage. Try again, or send it in smaller parts.`
        : `This device couldn't write to its storage. If you chose a folder, check it's still there, then ask ${peerName} to try again.`;
    default:
      return "Something went wrong with this transfer.";
  }
}

// Longer than this and a phone is likely to lock before it is done.
const LARGE_BATCH_BYTES: Record<DeviceType, number> = {
  phone: 250 * 1024 ** 2,
  tablet: 250 * 1024 ** 2,
  desktop: 1024 ** 3,
};

export function isLargeBatch(bytes: number, deviceType: DeviceType): boolean {
  return bytes > LARGE_BATCH_BYTES[deviceType];
}

/** Combined view of several files, so a batch reads as one job. */
export function summarize(transfers: Transfer[]) {
  const size = transfers.reduce((sum, t) => sum + t.size, 0);
  const moved = transfers.reduce((sum, t) => sum + (t.status === "complete" ? t.size : t.bytesTransferred), 0);
  const bytesPerSecond = transfers.reduce((sum, t) => sum + (t.status === "transferring" ? t.bytesPerSecond : 0), 0);
  return { size, moved, bytesPerSecond, fraction: size > 0 ? Math.min(moved / size, 1) : 0 };
}

const PRIORITY: TransferStatus[] = ["transferring", "reconnecting", "waiting", "connecting", "queued", "failed", "declined", "cancelled", "complete"];

/** The one transfer that best describes a group: what is moving, else what went wrong. */
export function leadTransfer(transfers: Transfer[]): Transfer | undefined {
  return [...transfers].sort((a, b) => PRIORITY.indexOf(a.status) - PRIORITY.indexOf(b.status))[0];
}
