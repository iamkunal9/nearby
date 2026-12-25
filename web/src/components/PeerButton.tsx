import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type TouchEvent } from "react";
import { DEVICE_LABELS } from "../lib/device";
import type { PeerInfo } from "../lib/protocol";
import type { RadarLayout } from "../lib/radarLayout";
import { isFinished, leadTransfer, summarize } from "../lib/transferStatus";
import type { Transfer } from "../lib/transferTypes";
import { CheckIcon, DeviceIcon, SaveIcon } from "./icons";

interface Props {
  peer: PeerInfo;
  /** What this device is doing now, plus anything that just ended. */
  transfers: Transfer[];
  /** Null in the list. */
  radar: RadarLayout | null;
  labelAbove: boolean;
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

const RING_RADIUS = 30;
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
  labelAbove,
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
  if (isTarget) face = <SaveIcon className="w-[38%] h-[38%]" />;
  else if (isComplete) {
    face = (
      <span className="animate-land">
        <CheckIcon className="w-7 h-7" />
      </span>
    );
  }
  const isFilled = isHot || (isComplete && !isTarget);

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
          ? `gap-2 ${labelAbove ? "flex-col-reverse" : "flex-col"}`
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
            strokeWidth={isTarget ? 2 : 3}
            strokeDasharray={isTarget && !isHot ? "5 4.42" : undefined}
          />
          {fraction > 0 && !isTarget && (
            <circle
              cx="32"
              cy="32"
              r={RING_RADIUS}
              fill="none"
              stroke={isPaused ? "var(--edge)" : "var(--accent)"}
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE * (1 - fraction)}
            />
          )}
        </svg>
        <span
          style={{ fontSize: Math.round(size * 0.34), margin: Math.round(size * 0.09) }}
          className={`absolute inset-0 rounded-full flex items-center justify-center font-serif border-[1.5px] transition-[border-color,background-color,transform] duration-150 motion-reduce:transition-none group-focus-visible:border-accent group-focus-visible:[box-shadow:0_0_0_3px_var(--canvas),0_0_0_5px_var(--accent)] ${
            isFilled
              ? "bg-accent-fill border-accent-fill text-on-accent"
              : isTarget
                ? "bg-canvas-raised border-transparent text-accent-strong"
                : "bg-canvas-raised border-canvas-deep shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
          } ${offline || isTarget ? "" : "group-hover:scale-105 group-hover:border-accent motion-reduce:transform-none"}`}
        >
          {face}
        </span>
        {!isTarget && (
          <span className="absolute right-0 bottom-0 w-[34%] h-[34%] min-w-[20px] min-h-[20px] max-w-[26px] max-h-[26px] rounded-full bg-canvas-raised border border-edge flex items-center justify-center text-ink-soft">
            <DeviceIcon type={peer.deviceType ?? "desktop"} className="w-[62%] h-[62%]" />
          </span>
        )}
      </span>
      <span className={`flex flex-col min-w-0 ${radar ? "items-center text-center w-full" : "flex-1"}`}>
        <span
          className={`font-serif max-w-full leading-tight ${
            radar?.nameLines === 2 ? "line-clamp-2 break-words" : "truncate"
          } ${!radar || radar.bubble <= 56 ? "text-[15px]" : radar.bubble <= 72 ? "text-[17px]" : "text-[19px]"}`}
        >
          {peer.name}
        </span>
        <span
          className={`tabular-nums leading-snug max-w-full truncate ${(radar?.bubble ?? 0) >= 72 ? "text-[13px]" : "text-[12px]"} ${
            isProblem && !isTarget ? "text-alert" : (lead && !isPaused) || isTarget ? "text-accent-strong" : "text-ink-soft"
          }`}
        >
          {isTarget ? (isHot ? "Let go to send" : "Drop here") : statusLabel(peer, lead, fraction, offline)}
        </span>
      </span>
    </button>
  );
}
