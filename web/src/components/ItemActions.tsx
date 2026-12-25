import { useMemo, useState } from "react";
import { canShareFile, shareFile } from "../lib/files";
import { saveInboxFile, useStore, type InboxItem } from "../store/useStore";
import { primaryButton, secondaryButton } from "./buttons";

export function ItemActions({ item }: { item: InboxItem }) {
  const markSaved = useStore((state) => state.markSaved);
  const notify = useStore((state) => state.notify);
  const [copied, setCopied] = useState(false);
  const blob = item.kind === "file" ? item.blob : null;
  const name = item.kind === "file" ? item.name : "";
  const canShare = useMemo(() => blob !== null && canShareFile(blob, name), [blob, name]);

  if (item.kind === "text") {
    const { content } = item;
    async function handleCopy() {
      try {
        await navigator.clipboard.writeText(content);
        setCopied(true);
      } catch {
        notify("Your browser blocked copying. Select the text and copy it yourself.");
      }
    }
    return (
      <button type="button" onClick={() => void handleCopy()} className={`${copied ? secondaryButton : primaryButton} flex-1`}>
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </button>
    );
  }

  // Already where the user wanted it.
  if (blob === null) return null;

  const { id, saved } = item;
  async function handleShare(file: Blob) {
    const result = await shareFile(file, name);
    if (result === "shared") markSaved(id);
    if (result === "failed") notify(`Couldn't share ${name}. Try saving it instead.`);
  }

  return (
    <>
      <button
        type="button"
        aria-label={`${saved ? "Save again" : "Save"}: ${name}`}
        onClick={() => saveInboxFile(item)}
        className={`${saved ? secondaryButton : primaryButton} flex-1`}
      >
        {saved ? "Save again" : "Save"}
      </button>
      {canShare && (
        <button type="button" aria-label={`Share: ${name}`} onClick={() => void handleShare(blob)} className={secondaryButton}>
          Share
        </button>
      )}
    </>
  );
}
