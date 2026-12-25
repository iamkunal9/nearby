import type { ReactNode } from "react";
import { useObjectUrl } from "../hooks/useObjectUrl";
import { canPreview } from "../lib/files";
import type { InboxFile } from "../store/useStore";
import { FileIcon } from "./icons";

const MAX_EXTENSION = 4;

function extension(name: string): string | null {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  return match && match[1].length <= MAX_EXTENSION ? match[1].toUpperCase() : null;
}

/** The face of a received file: the picture itself, else its type. */
export function FileFace({ item }: { item: InboxFile }) {
  const picture = useObjectUrl(canPreview(item.blob) ? item.blob : null);
  if (picture) return <img src={picture} alt="" className="w-full h-full object-cover" />;
  const type = extension(item.name);
  return type ? <span className="text-[12px] font-semibold">{type}</span> : <FileIcon className="w-5 h-5" />;
}

const FRAME = "overflow-hidden rounded-xl border border-edge bg-canvas flex items-center justify-center text-ink-soft";

/** Up to three files as a small stack, so a batch looks like several things. */
export function FileStack({ items }: { items: InboxFile[] }) {
  const shown = items.slice(0, 3);
  if (shown.length === 1) {
    return (
      <span className={`${FRAME} w-[52px] h-[52px] animate-land`}>
        <FileFace item={shown[0]} />
      </span>
    );
  }
  return (
    <span className="relative block w-[52px] h-[52px] animate-land">
      {shown.map((item, index) => (
        <span
          key={item.id}
          className={`${FRAME} absolute w-10 h-10 !rounded-lg shadow-sm`}
          style={{ left: index * 6, top: index * 6, zIndex: shown.length - index }}
        >
          <FileFace item={item} />
        </span>
      ))}
    </span>
  );
}

export function IconTile({ tone = "accent", children }: { tone?: "accent" | "calm" | "alert"; children: ReactNode }) {
  const colour =
    tone === "alert"
      ? "border border-alert text-alert"
      : tone === "calm"
        ? "border border-edge text-ink-soft"
        : "bg-accent-wash text-accent-strong";
  return (
    <span aria-hidden="true" className={`shrink-0 w-[52px] h-[52px] rounded-xl flex items-center justify-center ${colour}`}>
      {children}
    </span>
  );
}
