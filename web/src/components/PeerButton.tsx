import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type TouchEvent } from "react";
import { DEVICE_LABELS } from "../lib/device";
import type { PeerInfo } from "../lib/protocol";
import type { RadarLayout } from "../lib/radarLayout";
import { isFinished, leadTransfer, summarize } from "../lib/transferStatus";
import type { Transfer } from "../lib/transferTypes";
import { CheckIcon } from "./icons";

interface Props {
  peer: PeerInfo;
  /** What this device is doing now, plus anything that just ended. */
  transfers: Transfer[];
  /** Null in the list. */
  radar: RadarLayout | null;
  offline: boolean;
  menuOpen: boolean;
  /** Files are being dragged over the window: say that this is where they can go. */
  isTarget: boolean;
  /** The only one here, so a drop anywhere is meant for it. */
  isOnlyTarget: boolean;
  onActivate: (anchor: HTMLElement) => void;
  onNote: (anchor: HTMLElement) => void;
  onDropFiles: (data: DataTransfer) => void;
}

const RING_RADIUS = 27.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const LONG_PRESS_MS = 610;
const LONG_PRESS_MOVE_TOLERANCE = 10;
const LIST_BUBBLE = 48;

function statusLabel(peer: PeerInfo, lead: Transfer | undefined, fraction: number, offline: boolean): string {
  const isSend = lead?.direction === "send";
  switch (lead?.status) {
    case "transferring":
      return `${isSend ? "Sending" : "Receiving"} ${Math.floor(fraction * 100)}%`;
    case "reconnecting":
      return "Reconnecting…";
    case "waiting":
      return isSend ? "Waiting for OK" : "Asking you";
    case "connecting":
      return "Connecting…";
    case "queued":
      return "Starting…";
    case "complete":
      return isSend ? "Sent" : "Received";
    case "failed":
      return isSend ? "Not sent" : "Not received";
    case "declined":
      return "Declined";
    case "cancelled":
      return "Cancelled";
    default:
      return offline ? "Unavailable" : DEVICE_LABELS[peer.deviceType ?? "desktop"];
  }
}

/** The one transfer a device's bubble reports, with the progress of its whole batch. */
export function peerActivity(transfers: Transfer[]) {
  const running = transfers.filter((t) => !isFinished(t));
  const lead = leadTransfer(running.length > 0 ? running : transfers);
  // Finished files of the same batch count, or progress would restart per file.
  const { fraction } = summarize(lead ? transfers.filter((t) => t.batchId === lead.batchId) : []);
  return { lead, fraction };
}

export function PeerButton({
  peer,
  transfers,
  radar,
  offline,
  menuOpen,
  isTarget,
  isOnlyTarget,
  onActivate,
  onNote,
  onDropFiles,
}: Props) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const longPressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const touchStart = useRef({ x: 0, y: 0 });

  const { lead, fraction: moved } = peerActivity(transfers);
  const isComplete = lead?.status === "complete";
  const isPaused = lead?.status === "reconnecting";
  const fraction = isComplete ? 1 : isPaused || lead?.status === "transferring" ? moved : 0;
  const isProblem = lead?.status === "failed";
  const isHot = isTarget && (isDragOver || isOnlyTarget);

  useEffect(() => {
    if (!isTarget) setIsDragOver(false);
  }, [isTarget]);

  function cancelLongPress() {
    if (longPressTimer.current !== null) window.clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  }

  function handleTouchStart(event: TouchEvent) {
    const touch = event.touches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY };
    longPressed.current = false;
    cancelLongPress();
    longPressTimer.current = window.setTimeout(() => {
      longPressed.current = true;
      onNote(buttonRef.current!);
    }, LONG_PRESS_MS);
  }

  function handleTouchMove(event: TouchEvent) {
    const touch = event.touches[0];
    const distance = Math.hypot(touch.clientX - touchStart.current.x, touch.clientY - touchStart.current.y);
    if (distance > LONG_PRESS_MOVE_TOLERANCE) cancelLongPress();
  }

  function handleClick() {
    // Lifting the finger after a long press also counts as a click.
    if (longPressed.current) longPressed.current = false;
    else onActivate(buttonRef.current!);
  }

  function handleContextMenu(event: MouseEvent) {
    event.preventDefault();
    cancelLongPress();
    if (!longPressed.current) onNote(buttonRef.current!);
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setIsDragOver(false);
    onDropFiles(event.dataTransfer);
  }

  const size = radar?.bubble ?? LIST_BUBBLE;
  let face = <>{Array.from(peer.name)[0]}</>;
  if (isComplete && !isTarget) {
    face = (
      <span className="animate-land">
        <CheckIcon className="w-5 h-5 text-accent-strong" />
      </span>
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      aria-disabled={offline}
      title={peer.name}
      style={radar ? { width: radar.labelWidth } : undefined}
      className={`group relative flex items-center outline-none select-none touch-manipulation [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] ${
        radar
          ? "flex-col gap-1.5"
          : "gap-3 w-full min-w-0 text-left px-3 py-2 rounded-2xl hover:bg-canvas-raised"
      } ${offline ? "cursor-not-allowed" : ""}`}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={cancelLongPress}
      onTouchCancel={cancelLongPress}
      onDragOver={(event) => {
        event.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragOver(false);
      }}
      onDrop={handleDrop}
    >
      <span
        aria-hidden="true"
        style={{ width: size, height: size }}
        className={`relative shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${
          isHot ? "scale-110" : isTarget ? "scale-105" : ""
        } ${offline ? "opacity-40" : ""}`}
      >
        <svg viewBox="0 0 64 64" className="absolute inset-0 w-full h-full -rotate-90">
          <circle
            cx="32"
            cy="32"
            r={RING_RADIUS}
            fill="none"
            stroke={isTarget ? "var(--accent)" : "var(--canvas-deep)"}
            strokeWidth="3"
            strokeOpacity={isTarget && !isHot ? 0.45 : 1}
          />
          {fraction > 0 && !isTarget && (
            <circle
              cx="32"
              cy="32"
              r={RING_RADIUS}
              fill="none"
              stroke={isPaused ? "var(--edge)" : "var(--accent)"}
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE * (1 - fraction)}
            />
          )}
        </svg>
        <span
          style={{ fontSize: Math.round(size * 0.33), margin: Math.round(size * 0.094) }}
          className={`absolute inset-0 rounded-full flex items-center justify-center font-serif border-[1.5px] transition-[border-color,background-color,transform] duration-150 motion-reduce:transition-none group-focus-visible:border-accent group-focus-visible:[box-shadow:0_0_0_3px_var(--canvas),0_0_0_5px_var(--accent)] ${
            isHot
              ? "bg-accent-fill border-accent-fill text-on-accent"
              : isTarget
                ? "bg-canvas-raised border-accent"
                : "bg-canvas-raised border-canvas-deep shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
          } ${offline || isTarget ? "" : "group-hover:-translate-y-0.5 group-hover:scale-105 group-hover:border-accent motion-reduce:transform-none"}`}
        >
          {face}
        </span>
      </span>
      <span className={`flex flex-col min-w-0 ${radar ? "items-center text-center w-full" : "flex-1"}`}>
        <span
          className={`font-serif max-w-full leading-tight ${
            radar?.nameLines === 2 ? "line-clamp-2 break-words" : "truncate"
          } text-[14.5px]`}
        >
          {peer.name}
        </span>
        <span
          className={`tabular-nums leading-snug max-w-full truncate text-[12px] ${
            isProblem && !isTarget ? "text-alert" : (lead && !isPaused) || isTarget ? "text-accent-strong" : "text-ink-faint"
          }`}
        >
          {isTarget ? (isHot ? "Let go to send" : "Drop here") : statusLabel(peer, lead, fraction, offline)}
        </span>
      </span>
    </button>
  );
}
