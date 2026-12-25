import { memo, useState } from "react";
import type { DeviceType } from "../lib/protocol";
import {
  describeFailure,
  formatBytes,
  formatTimeLeft,
  isFinished,
  isLargeBatch,
  leadTransfer,
  summarize,
} from "../lib/transferStatus";
import type { FailureReason, Transfer } from "../lib/transferTypes";
import { saveInboxFile, type InboxFile, type InboxItem } from "../store/useStore";
import { iconButton, primaryButton, quietButton, secondaryButton } from "./buttons";
import { cardFiles, type BatchCardData, type CardFile } from "./cards";
import { FileFace, FileStack, IconTile } from "./FileTile";
import { AlertIcon, CheckIcon, ChevronIcon, CloseIcon, FileIcon, NoteIcon, PauseIcon, SaveIcon, SendIcon } from "./icons";
import { ItemActions } from "./ItemActions";
import { RemoveButton } from "./RemoveButton";

const FILES_PAGE = 50;
/** Batches up to this size show their files at once where there is room. */
const OPEN_FILES = 4;

export interface TransferActions {
  cancel: (ids: string[]) => void;
  retry: (ids: string[]) => void;
  dismiss: (ids: string[]) => void;
}

interface Props extends TransferActions {
  card: BatchCardData;
  peerHere: boolean;
  offline: boolean;
  deviceType: DeviceType;
  roomy: boolean;
  onOpenItem: (item: InboxItem) => void;
  onRemoveItems: (ids: string[], isWholeCard?: boolean) => void;
}

const canRetry = (t: Transfer) =>
  t.direction === "send" && t.reason !== "too-large" && ["failed", "declined", "cancelled"].includes(t.status);

const plural = (count: number) => (count === 1 ? "1 file" : `${count} files`);

function savedText(items: InboxFile[]): string {
  const unsaved = items.filter((item) => !item.saved).length;
  if (unsaved === items.length) return "not saved yet";
  if (unsaved > 0) return `${unsaved} not saved yet`;
  const places = new Set(items.map((item) => item.savedTo));
  const [place] = places;
  return places.size === 1 && place ? `Saved to ${place}` : "saved";
}

/** The line under the names: where this batch stands. */
function statusText(lead: Transfer | undefined, files: CardFile[], items: InboxFile[], arrivedSize: number): string {
  if (items.length > 0 && (!lead || isFinished(lead))) {
    const count = items.length < files.length ? `${items.length} of ${files.length} received · ` : "";
    return `${count}${formatBytes(arrivedSize)} · ${savedText(items)}`;
  }
  switch (lead?.status) {
    case "queued":
      return "Waiting for its turn";
    case "connecting":
      return `Connecting to ${lead.peerName}…`;
    case "waiting":
      return `Waiting for ${lead.peerName} to accept`;
    case "reconnecting":
      return "Paused, reconnecting…";
    case "declined":
      return "They declined";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return lead.direction === "send" ? "Not delivered" : "Not received";
    case "complete":
      return `Delivered · ${formatBytes(arrivedSize)}`;
    default:
      return "";
  }
}

function Tile({ card, lead, onOpen }: { card: BatchCardData; lead?: Transfer; onOpen: () => void }) {
  const icon = "w-6 h-6";
  if (lead && !isFinished(lead)) {
    if (lead.status === "reconnecting") return <IconTile tone="calm"><PauseIcon className={icon} /></IconTile>;
    return <IconTile>{card.direction === "send" ? <SendIcon className={icon} /> : <SaveIcon className={icon} />}</IconTile>;
  }
  if (card.items.length > 0) {
    const label = card.items.length === 1 ? `Open ${card.items[0].name}` : `Show the ${card.items.length} files`;
    return (
      <button type="button" aria-label={label} onClick={onOpen} className="shrink-0 self-start rounded-xl">
        <FileStack items={card.items} />
      </button>
    );
  }
  if (lead?.status === "failed") return <IconTile tone="alert"><AlertIcon className={icon} /></IconTile>;
  if (lead?.status === "complete") {
    return (
      <IconTile>
        <span className="animate-land">
          <CheckIcon className={icon} />
        </span>
      </IconTile>
    );
  }
  return <IconTile tone="calm">{lead?.kind === "text" ? <NoteIcon className={icon} /> : <FileIcon className={icon} />}</IconTile>;
}

export function BatchCard({
  card,
  peerHere,
  offline,
  deviceType,
  roomy,
  onOpenItem,
  onRemoveItems,
  cancel,
  retry,
  dismiss,
}: Props) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [visibleRows, setVisibleRows] = useState(FILES_PAGE);

  const { transfers, items, direction, peerName } = card;
  const files = cardFiles(card);
  const lead = leadTransfer(transfers);
  const active = transfers.filter((t) => !isFinished(t)).map((t) => t.id);
  const isActive = active.length > 0;
  const progress = summarize(transfers);
  const isBatch = files.length > 1;
  const only = files[0];
  const name = isBatch ? plural(files.length) : lead?.kind === "text" ? "Note" : (only.item ?? only.transfer!).name;

  const unsaved = items.filter((item) => !item.saved);
  const savable = items.filter((item) => item.blob !== null);
  const failed = transfers.filter((t) => t.status === "failed");
  const retryable = isActive ? [] : transfers.filter(canRetry).map((t) => t.id);
  const done = transfers.filter((t) => t.status === "complete").length;
  const arrivedSize = items.length > 0 ? items.reduce((sum, item) => sum + item.size, 0) : progress.size;
  const hasProgress = lead?.status === "transferring" || lead?.status === "reconnecting";
  const isPaused = lead?.status === "reconnecting";

  const isExpanded = isBatch && (chosen ?? (roomy && !isActive && direction === "receive" && files.length <= OPEN_FILES));

  return (
    <li data-card={card.id} className="py-4 flex flex-col gap-3">
      <div className="flex gap-3 min-w-0">
        <Tile
          card={card}
          lead={lead}
          onOpen={() => (items.length === 1 ? onOpenItem(items[0]) : setChosen(!isExpanded))}
        />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] leading-snug font-semibold truncate" title={name}>
            {name}
          </p>
          <p className="text-[13px] text-ink-soft truncate" title={peerName}>
            {direction === "send" ? "To" : "From"} {peerName}
          </p>
          {lead?.status === "transferring" ? (
            isBatch && (
              <p className="text-[13px] text-ink-soft tabular-nums">
                {done} of {files.length} done
              </p>
            )
          ) : (
            <p className={`text-[13px] ${lead?.status === "failed" && items.length === 0 ? "text-alert font-medium" : "text-ink-soft"}`}>
              {statusText(lead, files, items, arrivedSize)}
            </p>
          )}
        </div>
        {isActive ? (
          <button
            type="button"
            aria-label={`Cancel ${name}`}
            onClick={() => cancel(active)}
            className={`${secondaryButton} shrink-0 self-start !px-3 !text-[13px]`}
          >
            Cancel
          </button>
        ) : items.length > 0 ? (
            <RemoveButton
              name={name}
              unsaved={unsaved.length > 0}
              onRemove={() => {
                onRemoveItems(items.map((item) => item.id));
                if (transfers.length > 0) dismiss(transfers.map((t) => t.id));
              }}
            />
          ) : (
            <button
              type="button"
              aria-label={`Dismiss ${name}`}
              onClick={() => dismiss(transfers.map((t) => t.id))}
              className={iconButton}
            >
              <CloseIcon className="w-5 h-5" />
            </button>
          )}
      </div>

      {hasProgress && (
        <div
          role="progressbar"
          aria-label={`${direction === "send" ? "Sending" : "Receiving"} ${name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(progress.fraction * 100)}
          className="h-2 rounded-full bg-canvas-deep overflow-hidden"
        >
          <div
            className={`h-full rounded-full transition-transform duration-200 ease-linear motion-reduce:transition-none ${isPaused ? "bg-edge" : "bg-accent"}`}
            style={{ transform: `translateX(${(progress.fraction - 1) * 100}%)` }}
          />
        </div>
      )}
      {isPaused && (
        <p className="text-[13px] text-ink-soft">
          The connection dropped at {formatBytes(progress.moved)}. This continues from there by itself. Keep Nearby open on
          both devices.
        </p>
      )}
      {isActive && (lead?.status === "transferring" || isBatch) && (
        <div className="flex items-center gap-2 -my-1">
          <div className="flex-1 min-w-0 text-[13px] text-ink-soft tabular-nums">
            {lead?.status === "transferring" && (
              <>
                <p>
                  {formatBytes(progress.moved)} of {formatBytes(progress.size)}
                </p>
                <p>
                  {progress.bytesPerSecond > 0
                    ? `${formatTimeLeft((progress.size - progress.moved) / progress.bytesPerSecond)} · ${formatBytes(progress.bytesPerSecond)}/s`
                    : "Starting…"}
                </p>
              </>
            )}
          </div>
          {isBatch && <FilesToggle expanded={isExpanded} onToggle={() => setChosen(!isExpanded)} />}
        </div>
      )}
      {isActive && deviceType !== "desktop" && isLargeBatch(progress.size, deviceType) && !isPaused && (
        <p className="text-[13px] text-ink-soft">This one is big. Keep Nearby open and the screen on until it's done.</p>
      )}

      {!isActive && failed.length > 0 && (
        <p className="text-[13px] text-alert">
          {isBatch && `${failed.length} of ${files.length} failed. `}
          {describeFailure(failed[0])}
        </p>
      )}
      {retryable.length > 0 && !peerHere && !offline && (
        <p className="text-[13px] text-ink-soft">
          {peerName} isn't here any more. If it reloaded, it's back as a new device: send to that one instead.
        </p>
      )}

      {!isActive && (savable.length > 0 || retryable.length > 0 || isBatch) && (
        <div className="flex items-center gap-2">
          {savable.length === 1 && !isBatch ? (
            <ItemActions item={savable[0]} />
          ) : (
            savable.length > 0 && (
              <button
                type="button"
                onClick={() => (unsaved.length > 0 ? unsaved : savable).forEach(saveInboxFile)}
                className={`${unsaved.length > 0 ? primaryButton : secondaryButton} flex-1`}
              >
                {unsaved.length === 0
                  ? "Save all again"
                  : items.length === 1
                    ? "Save"
                    : unsaved.length === items.length
                    ? `Save all ${items.length}`
                    : `Save the other ${unsaved.length}`}
              </button>
            )
          )}
          {retryable.length > 0 && (
            <button
              type="button"
              aria-label={`Try ${name} again`}
              disabled={offline || !peerHere}
              onClick={() => retry(retryable)}
              className={`${failed.length > 0 ? primaryButton : secondaryButton} flex-1`}
            >
              {isBatch && retryable.length < files.length ? `Try ${retryable.length} again` : "Try again"}
            </button>
          )}
          {isBatch && <FilesToggle expanded={isExpanded} onToggle={() => setChosen(!isExpanded)} />}
        </div>
      )}

      {isExpanded && (
        <div>
          <ul>
            {files.slice(0, visibleRows).map((file) => (
              <FileRow
                key={file.id}
                item={file.item}
                transfer={file.transfer}
                explained={failed[0]?.reason}
                onOpen={onOpenItem}
                onRemove={onRemoveItems}
              />
            ))}
          </ul>
          {files.length > visibleRows && (
            <button type="button" className={`${quietButton} w-full`} onClick={() => setVisibleRows(visibleRows + FILES_PAGE)}>
              Show more ({files.length - visibleRows} hidden)
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function FilesToggle({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={expanded} onClick={onToggle} className={`${quietButton} shrink-0`}>
      {expanded ? "Hide files" : "Show files"}
      <ChevronIcon className={`w-4 h-4 -ml-1 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
    </button>
  );
}

function rowStatus(transfer: Transfer, explained?: FailureReason): string {
  switch (transfer.status) {
    case "transferring":
    case "reconnecting":
      return `${Math.floor(summarize([transfer]).fraction * 100)}% of ${formatBytes(transfer.size)}`;
    case "complete":
      return `${transfer.direction === "send" ? "Delivered" : "Received"} · ${formatBytes(transfer.size)}`;
    case "failed":
      // The card says why once, above; only a different reason needs saying here.
      if (transfer.reason !== explained) return describeFailure(transfer);
      return transfer.direction === "send" ? "Not delivered" : "Not received";
    case "declined":
      return "Declined";
    case "cancelled":
      return "Cancelled";
    default:
      return `Waiting · ${formatBytes(transfer.size)}`;
  }
}

interface FileRowProps extends Omit<CardFile, "id"> {
  /** The failure the card already explains. */
  explained?: FailureReason;
  onOpen: (item: InboxItem) => void;
  onRemove: (ids: string[], isWholeCard?: boolean) => void;
}

// Every event of a running transfer renders the panel. Without memo, a batch of
// hundreds of small files would redraw every row received so far each time.
const FileRow = memo(function FileRow({ item, transfer, explained, onOpen, onRemove }: FileRowProps) {
  if (!item) {
    return (
      <li className="py-1.5 min-h-[44px] flex flex-col justify-center text-[13px]">
        <p className="truncate" title={transfer!.name}>
          {transfer!.name}
        </p>
        <p className={`tabular-nums ${transfer!.status === "failed" ? "text-alert" : "text-ink-soft"}`}>{rowStatus(transfer!, explained)}</p>
      </li>
    );
  }
  const status = item.blob === null ? `Saved to ${item.savedTo ?? "your folder"}` : item.saved ? "saved" : "not saved yet";
  return (
    <li className="py-1 flex items-center min-w-0">
      <button
        type="button"
        onClick={() => onOpen(item)}
        aria-label={`Open ${item.name}`}
        className="shrink-0 w-11 h-11 rounded-lg bg-canvas border border-edge overflow-hidden flex items-center justify-center text-ink-soft hover:border-accent"
      >
        <FileFace item={item} />
      </button>
      <div className="min-w-0 flex-1 pl-3 pr-1 text-[13px]">
        <p className="truncate" title={item.name}>
          {item.name}
        </p>
        <p className="text-ink-soft truncate">
          {formatBytes(item.size)} · {status}
        </p>
      </div>
      {item.blob !== null && (
        <button
          type="button"
          aria-label={`${item.saved ? "Save again" : "Save"}: ${item.name}`}
          onClick={() => saveInboxFile(item)}
          className={`${iconButton} ${item.saved ? "" : "!text-accent-strong"}`}
        >
          {item.saved ? <CheckIcon className="w-5 h-5" /> : <SaveIcon className="w-5 h-5" />}
        </button>
      )}
      <RemoveButton name={item.name} unsaved={!item.saved} onRemove={() => onRemove([item.id], false)} />
    </li>
  );
});
