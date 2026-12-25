import { useDelayedFlag } from "../hooks/usePageGuards";
import type { PeerInfo } from "../lib/protocol";

const HELP_DELAY_MS = 10_000;
// Relative keeps it above the radar's light, which reaches down here.
const line = "relative text-[13px] leading-relaxed text-ink-faint text-center px-4 [text-wrap:balance]";
const link = "text-ink-soft underline decoration-canvas-deep underline-offset-4 hover:text-accent-strong hover:decoration-accent";

interface Props {
  peers: PeerInfo[];
  /** This device can drag files; the others tap. */
  canDrag: boolean;
  isDropping: boolean;
}

/** What to do here, for a room with devices in it. */
export function Hint({ peers, canDrag, isDropping }: Props) {
  const only = peers.length === 1 ? peers[0] : undefined;
  if (!canDrag) return <p className={line}>Tap {only ? "the" : "a"} device to send files or a note</p>;
  if (isDropping) {
    return (
      <p className={`${line} !text-accent-strong break-words line-clamp-2`}>
        {only ? `Drop anywhere to send to ${only.name}` : "Drop on the device to send to"}
      </p>
    );
  }
  return (
    <p className={line}>
      Click {only ? "the" : "a"} device to send files or a note
      <span aria-hidden="true" className="mx-2.5 opacity-50">
        ·
      </span>
      {only ? "Or drop files anywhere" : "Or drop files on one"}
    </p>
  );
}

/** Nobody else is here yet: say how to change that. */
export function EmptyRoom({ connected, onLink }: { connected: boolean; onLink: () => void }) {
  const showHelp = useDelayedFlag(connected, HELP_DELAY_MS);

  return (
    <div role="status" className="flex flex-col items-center gap-1">
      <p className={line}>{connected ? "Looking for devices on this Wi‑Fi…" : "Connecting…"}</p>
      <p className={`${line} !text-[14px] !text-ink-soft`}>
        Open <span className="font-serif text-[15px] text-ink [overflow-wrap:anywhere]">{window.location.host}</span> on another
        device
      </p>
      {showHelp && (
        <p className={`${line} mt-2 max-w-[400px] animate-land`}>
          Not showing up? Reload it there and check the Wi‑Fi. On a VPN or another network,{" "}
          <button type="button" onClick={onLink} className={link}>
            link it with a code
          </button>
          .
        </p>
      )}
    </div>
  );
}

/** What this site is, for someone who has just arrived. Opens a tab, as leaving would take this device away. */
export function About() {
  return (
    <p className={line}>
      Files go straight between your devices. Nothing is uploaded.{" "}
      <a href="/how-it-works/" target="_blank" className={link}>
        How it works
      </a>
    </p>
  );
}
