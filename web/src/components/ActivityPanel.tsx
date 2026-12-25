import { useCallback, useEffect, useRef } from "react";
import type { DeviceType, PeerInfo } from "../lib/protocol";
import { saveInboxFile, useStore, type InboxFile, type InboxItem, type InboxNote } from "../store/useStore";
import { BatchCard, type TransferActions } from "./BatchCard";
import { secondaryButton } from "./buttons";
import type { BatchCardData } from "./cards";
import { NoteCard } from "./NoteCard";

interface Props extends TransferActions {
  batches: BatchCardData[];
  notes: InboxNote[];
  peers: PeerInfo[];
  offline: boolean;
  deviceType: DeviceType;
  /** Beside the ring with room to spare, rather than a sheet over a phone. */
  roomy: boolean;
  onOpenItem: (item: InboxItem) => void;
}

const isUnsaved = (item: InboxFile) => !item.saved;

export function ActivityPanel({ batches, notes, peers, offline, deviceType, roomy, onOpenItem, cancel, retry, dismiss }: Props) {
  const removeInboxItems = useStore((state) => state.removeInboxItems);
  const panelRef = useRef<HTMLElement>(null);

  // The control that was just used disappears with its card.
  const keepFocus = useCallback(() => {
    const panel = panelRef.current;
    const isLastCard = panel && panel.querySelectorAll("[data-card]").length <= 1;
    (isLastCard ? document.querySelector<HTMLElement>("main") : panel)?.focus({ preventScroll: true });
  }, []);
  const removeItems = useCallback(
    (ids: string[], isWholeCard = true) => {
      if (isWholeCard) keepFocus();
      else panelRef.current?.focus({ preventScroll: true });
      removeInboxItems(ids);
    },
    [removeInboxItems, keepFocus]
  );

  // The user just sent or accepted the newest batch, so that is what they look for.
  const newest = batches[0]?.id;
  useEffect(() => {
    if (panelRef.current) panelRef.current.scrollTop = 0;
  }, [newest]);

  if (batches.length === 0 && notes.length === 0) return null;

  const unsaved = batches.flatMap((batch) => batch.items.filter(isUnsaved));
  const unsavedBatches = batches.filter((batch) => batch.items.some(isUnsaved)).length;

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label="Transfers and received items"
      className="animate-sheet md:animate-none relative outline-none shrink-0 overflow-y-auto overscroll-contain bg-canvas-raised border-canvas-deep border-t rounded-t-[20px] px-5 pb-[env(safe-area-inset-bottom)] max-h-[min(52dvh,380px)] shadow-[0_-8px_24px_-16px_rgba(0,0,0,0.35)] md:shadow-none md:pb-0 md:max-h-[calc(100%-1.5rem)] md:h-fit md:border md:rounded-[20px] md:w-[340px] md:mr-6 xl:absolute xl:right-9 xl:top-0 xl:mr-0"
    >
      <ul className="divide-y divide-canvas-deep">
        {batches.map((card) => (
          <BatchCard
            key={card.id}
            card={card}
            peerHere={peers.some((peer) => peer.id === card.peerId)}
            offline={offline}
            deviceType={deviceType}
            roomy={roomy}
            onOpenItem={onOpenItem}
            onRemoveItems={removeItems}
            cancel={cancel}
            retry={retry}
            dismiss={(ids) => {
              keepFocus();
              dismiss(ids);
            }}
          />
        ))}
        {/* Notes arrive unasked. At the end they can't push a button out from under a finger. */}
        {notes.map((note) => (
          <NoteCard key={note.id} note={note} onOpen={onOpenItem} onRemove={removeItems} />
        ))}
      </ul>
      {unsavedBatches > 1 && (
        <div className="border-t border-canvas-deep py-3">
          <button type="button" className={`${secondaryButton} w-full`} onClick={() => unsaved.forEach(saveInboxFile)}>
            Save everything ({unsaved.length} files)
          </button>
        </div>
      )}
    </aside>
  );
}
