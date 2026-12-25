import { canPreview } from "../lib/files";
import type { InboxItem } from "../store/useStore";
import { formatBytes } from "../lib/transferStatus";
import { secondaryButton } from "./buttons";
import { Dialog } from "./Dialog";
import { ItemActions } from "./ItemActions";
import { NoteContent } from "./NoteContent";
import { useObjectUrl } from "../hooks/useObjectUrl";

interface Props {
  item: InboxItem;
  waiting?: string | null;
  onClose: () => void;
}

/** A closer look at something in the inbox. Closing it never removes the item. */
export function ReceiveDialog({ item, waiting, onClose }: Props) {
  const previewUrl = useObjectUrl(item.kind === "file" && canPreview(item.blob) ? item.blob : null);

  return (
    <Dialog title={`From ${item.peerName}`} onDismiss={onClose} waiting={waiting}>
      <div className="overflow-y-auto overscroll-contain px-5 flex flex-col gap-3 min-h-0">
        {item.kind === "file" ? (
          <>
            {previewUrl && (
              <img src={previewUrl} alt={item.name} className="rounded-lg max-h-[45vh] w-full object-contain" />
            )}
            <p className="font-serif text-[15px] break-all">{item.name}</p>
            <p className="text-[13px] text-ink-soft">{formatBytes(item.size)}
              {item.blob === null && ` · Saved to ${item.savedTo ?? "your folder"}`}</p>
          </>
        ) : (
          <NoteContent content={item.content} />
        )}
      </div>
      <div className="p-5 pt-3 flex flex-wrap gap-2 shrink-0">
        <ItemActions item={item} />
        <button type="button" data-autofocus onClick={onClose} className={`${secondaryButton} ml-auto`}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
