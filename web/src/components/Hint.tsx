import { useDelayedFlag } from "../hooks/usePageGuards";
import type { PeerInfo } from "../lib/protocol";
import { secondaryButton } from "./buttons";

const HELP_DELAY_MS = 10_000;

interface Props {
  peers: PeerInfo[];
  /** This device can drag files; the others tap. */
  canDrag: boolean;
  isDropping: boolean;
}

/** What to do here, for a room with devices in it. */
export function Hint({ peers, canDrag, isDropping }: Props) {
  const only = peers.length === 1 ? peers[0] : undefined;
  if (!canDrag) {
    return <p className="font-serif text-[17px] text-ink text-center px-4">Tap {only ? "the" : "a"} device to send something</p>;
  }
  // The dashed outline is the usual sign for "files can be dropped here".
  return (
    <div
      className={`text-center rounded-[20px] border-[1.5px] border-dashed px-6 py-3.5 max-w-[440px] transition-colors ${
        isDropping ? "border-accent" : "border-edge"
      }`}
    >
      <p
        className={`font-serif text-[20px] leading-snug break-words line-clamp-2 ${isDropping ? "text-accent-strong" : "text-ink"}`}
      >
        {isDropping
          ? only
            ? `Drop anywhere to send to ${only.name}`
            : "Drop on the device to send to"
          : only
            ? "Drop files anywhere on this page"
            : "Drop files onto a device"}
      </p>
      <p className="mt-0.5 text-[14px] text-ink-soft">
        {isDropping ? (only ? "You can check before anything is sent." : "Nothing is sent until you let go.") : `Or click ${only ? "the device" : "one"} to choose files or write a note`}
      </p>
    </div>
  );
}

/** What this site is, for someone who has just arrived. Opens a tab, as leaving would take this device away. */
export function About() {
  return (
    <p className="px-4 max-w-[440px] text-center text-[14px] text-ink-soft [text-wrap:balance]">
      Send files and notes straight between your devices. Nothing is uploaded.{" "}
      <a href="/how-it-works/" target="_blank" className="text-accent-strong underline underline-offset-4">
        How it works
      </a>
    </p>
  );
}

/** Nobody else is here yet: say how to change that. */
export function EmptyRoom({ connected, onLink }: { connected: boolean; onLink: () => void }) {
  const showHelp = useDelayedFlag(connected, HELP_DELAY_MS);

  return (
    <div role="status" className="text-[14px] text-ink-soft max-w-[440px]">
      <div className="text-center flex flex-col gap-1.5 [text-wrap:balance]">
        <p>{connected ? "Looking for devices…" : "Connecting…"}</p>
        <p className="font-serif text-[20px] sm:text-[24px] leading-snug text-ink">
          Open <span className="text-accent-strong [overflow-wrap:anywhere]">{window.location.host}</span> on another device
        </p>
        <p>It appears here by itself when both are on the same Wi‑Fi.</p>
      </div>
      {showHelp && (
        <div className="mt-6 text-[13px] animate-land">
          <h2 className="font-serif text-[17px] text-ink">Not showing up?</h2>
          <ul className="list-disc pl-5 mt-1.5 flex flex-col gap-1.5">
            <li>Put both devices on the same Wi‑Fi, not mobile data or a guest network.</li>
            <li>Reload this page on the other device and keep it open.</li>
            <li>On a VPN, iCloud Private Relay or different networks? Link the devices with a code.</li>
          </ul>
          <button type="button" onClick={onLink} className={`${secondaryButton} mt-3 w-full`}>
            Link a device
          </button>
        </div>
      )}
    </div>
  );
}
