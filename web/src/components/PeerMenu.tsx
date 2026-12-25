import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { FileIcon, NoteIcon } from "./icons";

interface Props {
  peerName: string;
  anchor: HTMLElement;
  onSendFiles: () => void;
  onSendNote: () => void;
  onClose: () => void;
}

const WIDTH = 168;
const MARGIN = 12;

export function PeerMenu({ peerName, anchor, onSendFiles, onSendNote, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const height = menuRef.current!.offsetHeight;
    const center = rect.left + rect.width / 2 - WIDTH / 2;
    const fitsBelow = rect.bottom + 6 + height + MARGIN <= window.innerHeight;
    setPosition({
      left: Math.max(MARGIN, Math.min(center, window.innerWidth - WIDTH - MARGIN)),
      top: fitsBelow ? rect.bottom + 6 : Math.max(MARGIN, rect.top - height - 6),
    });
    menuRef.current!.querySelector<HTMLElement>("button")!.focus({ preventScroll: true });
  }, [anchor]);

  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !anchor.contains(target)) onClose();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      anchor.focus();
      onClose();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const items = Array.from(menuRef.current!.querySelectorAll("button"));
      const other = items.find((item) => item !== document.activeElement);
      other?.focus();
    }
  }

  const itemClass =
    "min-h-[44px] w-full px-3 flex items-center gap-3 text-[14px] text-left rounded-lg outline-none hover:bg-accent-wash focus-visible:bg-accent-wash";

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Send to ${peerName}`}
      onKeyDown={handleKeyDown}
      className="fixed z-40 p-1.5 rounded-xl bg-canvas-raised border border-canvas-deep text-ink shadow-xl"
      style={{ ...position, width: WIDTH }}
    >
      <button type="button" role="menuitem" onClick={onSendFiles} className={itemClass}>
        <FileIcon className="w-[18px] h-[18px] text-ink-soft" />
        Send files
      </button>
      <button type="button" role="menuitem" onClick={onSendNote} className={itemClass}>
        <NoteIcon className="w-[18px] h-[18px] text-ink-soft" />
        Send note
      </button>
    </div>,
    document.body
  );
}
