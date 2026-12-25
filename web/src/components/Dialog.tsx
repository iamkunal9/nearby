import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface Props {
  title: string;
  /** Escape. */
  onDismiss: () => void;
  /** Off for dialogs that a stray tap must not answer. */
  dismissOnBackdrop?: boolean;
  /** Something waiting behind this dialog, e.g. files offered meanwhile. */
  waiting?: string | null;
  children: ReactNode;
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex="0"]';

export function Dialog({ title, onDismiss, dismissOnBackdrop = true, waiting, children }: Props) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current!;
    // Fields and safe defaults opt in; otherwise the panel itself takes focus,
    // so an Enter already on its way lands on nothing.
    (panel.querySelector<HTMLElement>("[data-autofocus]") ?? panel).focus();
    return () => {
      const target = previous?.isConnected && previous !== document.body ? previous : document.querySelector<HTMLElement>("main");
      target?.focus({ preventScroll: true });
    };
  }, []);

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onDismiss();
      return;
    }
    if (event.key !== "Tab") return;
    const items = Array.from(panelRef.current!.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) return event.preventDefault();
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panelRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // Phones get the dialog near the top, clear of the on-screen keyboard.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/50 px-4 pt-[max(9vh,env(safe-area-inset-top))] sm:py-4 text-ink"
      onKeyDown={handleKeyDown}
      onClick={(event) => {
        if (dismissOnBackdrop && event.target === event.currentTarget) onDismiss();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="bg-canvas-raised border border-canvas-deep rounded-xl w-full max-w-[400px] max-h-[80vh] overflow-y-auto flex flex-col shadow-2xl outline-none"
      >
        <h2 id={titleId} className="font-serif text-[17px] leading-snug px-5 pt-5 pb-3 break-words">
          {title}
        </h2>
        {waiting && (
          <p role="status" className="mx-5 mb-3 rounded-lg bg-accent-wash px-3 py-2 text-[13px]">
            {waiting}
          </p>
        )}
        {children}
      </div>
    </div>,
    document.body
  );
}
