import { memo } from "react";
import type { InboxItem, InboxNote } from "../store/useStore";
import { NoteIcon } from "./icons";
import { IconTile } from "./FileTile";
import { ItemActions } from "./ItemActions";
import { NoteContent } from "./NoteContent";
import { RemoveButton } from "./RemoveButton";

interface Props {
  note: InboxNote;
  onOpen: (item: InboxItem) => void;
  onRemove: (ids: string[]) => void;
}

export const NoteCard = memo(function NoteCard({ note, onOpen, onRemove }: Props) {
  const name = `note from ${note.peerName}`;
  return (
    <li data-card={note.id} className="py-4 flex flex-col gap-3">
      <div className="flex gap-3 min-w-0">
        <button type="button" onClick={() => onOpen(note)} aria-label={`Open ${name}`} className="shrink-0 self-start rounded-xl">
          <IconTile>
            <NoteIcon className="w-6 h-6" />
          </IconTile>
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-ink-soft truncate">From {note.peerName}</p>
          <NoteContent content={note.content} className="line-clamp-3" />
        </div>
        <RemoveButton name={name} unsaved={false} onRemove={() => onRemove([note.id])} />
      </div>
      <div className="flex gap-2">
        <ItemActions item={note} />
      </div>
    </li>
  );
});
