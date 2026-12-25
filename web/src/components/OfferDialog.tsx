import { useEffect, useRef, useState } from "react";
import type { DeviceType } from "../lib/protocol";
import { chooseDestination, planStorage } from "../lib/storage";
import type { SaveDestination, StoragePlan } from "../lib/storageTypes";
import { formatBytes, isLargeBatch } from "../lib/transferStatus";
import type { IncomingOffer } from "../lib/transferTypes";
import { primaryButton, quietButton, secondaryButton } from "./buttons";
import { Dialog } from "./Dialog";

// The dialog opens unasked, possibly under a finger already on its way down.
const ARM_DELAY_MS = 700;
const LISTED_FILES = 50;

interface Props {
  offer: IncomingOffer;
  moreWaiting: number;
  deviceType: DeviceType;
  onAccept: (destination?: SaveDestination) => void;
  onDecline: () => void;
}

/** Render with key={offer.batchId}: every offer needs its own delay and focus. */
export function OfferDialog({ offer, moreWaiting, deviceType, onAccept, onDecline }: Props) {
  const totalSize = offer.files.reduce((sum, file) => sum + file.size, 0);
  const isLarge = isLargeBatch(totalSize, deviceType);
  const isTouch = deviceType !== "desktop";
  const [plan, setPlan] = useState<StoragePlan | null>(null);
  const [choosing, setChoosing] = useState(false);

  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    void planStorage(totalSize).then((result) => mountedRef.current && setPlan(result));
    return () => {
      mountedRef.current = false;
    };
  }, [totalSize]);

  const isFull = plan?.fits === false;
  const inMemory = plan?.where === "memory" && isLarge;
  const spaceUnknown = plan?.where === "disk" && plan.fits === null && isLarge;
  const canChoose = plan?.canChooseDestination === true && (isLarge || isFull);

  // Anything the plan adds moves the buttons, so then the wait starts over.
  const arrangement = [isFull, inMemory, spaceUnknown, canChoose].join();
  const [armedFor, setArmedFor] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setArmedFor(arrangement), ARM_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [arrangement]);
  const armed = armedFor === arrangement && !choosing;

  async function handleChoose() {
    setChoosing(true);
    const destination = await chooseDestination(offer.files);
    // The sender may have given up while the picker was open.
    if (!mountedRef.current) return destination?.discard();
    setChoosing(false);
    if (destination) onAccept(destination);
  }

  const what = offer.files.length === 1 ? "a file" : `${offer.files.length} files`;
  const hidden = offer.files.length - LISTED_FILES;

  const decline = (
    <button
      type="button"
      aria-disabled={!armed}
      onClick={() => armed && onDecline()}
      className={`${isFull ? primaryButton : secondaryButton} flex-1`}
    >
      Decline
    </button>
  );
  const accept = (
    <button
      type="button"
      aria-disabled={!armed}
      onClick={() => armed && onAccept()}
      className={`${isFull ? quietButton : primaryButton} flex-1`}
    >
      {isFull ? "Accept anyway" : "Accept"}
    </button>
  );

  return (
    <Dialog
      title={`${offer.peerName} wants to send you ${what}`}
      onDismiss={() => armed && onDecline()}
      dismissOnBackdrop={false}
    >
      <div className={`px-5 overflow-y-auto overscroll-contain shrink ${offer.files.length > 1 ? "min-h-[56px]" : "min-h-[24px]"}`} tabIndex={offer.files.length > 5 ? 0 : undefined}>
        <ul className="flex flex-col gap-1.5">
          {offer.files.slice(0, LISTED_FILES).map((file) => (
            <li key={file.id} className="flex justify-between gap-3 text-[14px]">
              <span className="break-all line-clamp-2">{file.name}</span>
              <span className="shrink-0 text-ink-soft text-[13px] tabular-nums">{formatBytes(file.size)}</span>
            </li>
          ))}
          {hidden > 0 && <li className="text-[13px] text-ink-soft">and {hidden} more</li>}
        </ul>
      </div>
      <div className="p-5 pt-3 flex flex-col gap-3 shrink-0">
        {offer.files.length > 1 && <p className="text-[13px] text-ink-soft">{formatBytes(totalSize)} in total</p>}
        {isFull && (
          <p className="text-[13px] rounded-xl border border-alert px-3 py-2.5">
            <span className="font-semibold text-alert">Not enough space here.</span> This needs {formatBytes(totalSize)}
            {plan.availableBytes !== null && ` and about ${formatBytes(plan.availableBytes)} is free`}. Decline, free some up,
            then ask {offer.peerName} to try again.
          </p>
        )}
        {inMemory && !isFull && (
          <p className="text-[13px] rounded-xl bg-accent-wash px-3 py-2.5">
            {formatBytes(totalSize)} is a lot for {isTouch ? `a ${deviceType}'s browser` : "a browser"} to hold. It may run
            out of memory before you can save. Close other tabs first, or ask for fewer files at a time.
          </p>
        )}
        {spaceUnknown && (
          <p className="text-[13px] text-ink-soft">
            This browser won't say how much space is free. Check there's room for {formatBytes(totalSize)}.
          </p>
        )}
        {isLarge && isTouch && !isFull && (
          <p className="text-[13px] text-ink-soft">Keep Nearby open and the screen on until it's done.</p>
        )}
        <div className="flex gap-2">
          {decline}
          {accept}
        </div>
        {canChoose && (
          <button
            type="button"
            aria-disabled={!armed}
            onClick={() => armed && void handleChoose()}
            className={secondaryButton}
          >
            Choose where to save…
          </button>
        )}
        {moreWaiting > 0 && (
          <p className="text-[13px] text-ink-soft text-center">
            {moreWaiting === 1 ? "1 more request is" : `${moreWaiting} more requests are`} waiting
          </p>
        )}
      </div>
    </Dialog>
  );
}
