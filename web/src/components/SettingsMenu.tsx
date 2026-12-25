import { useEffect, useRef, useState } from "react";
import { notificationState, requestNotificationPermission, type NotificationState } from "../lib/notifications";
import { secondaryButton } from "./buttons";

interface Props {
  autoDownload: boolean;
  onAutoDownloadChange: (value: boolean) => void;
}

const NOTIFICATION_HELP: Record<Exclude<NotificationState, "off">, string> = {
  on: "Notifications are on while this tab is in the background.",
  blocked: "Notifications are blocked. Allow them for this site in your browser's settings.",
  unsupported: "This browser can't show notifications for Nearby. Keep the tab open to see new files.",
};

export function SettingsMenu({ autoDownload, onAutoDownloadChange }: Props) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState(notificationState);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // Permission can change in the browser's own settings at any time.
    setNotifications(notificationState());
    function handleOutsideClick(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("click", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("click", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        aria-label="Settings"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="w-11 h-11 rounded-full flex items-center justify-center border transition-colors"
        style={{
          borderColor: open ? "var(--accent)" : "var(--canvas-deep)",
          color: open ? "var(--accent)" : "var(--ink-soft)",
        }}
      >
        <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]" fill="none">
          <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
          <path
            d="M19.4 13a7.9 7.9 0 000-2l2-1.5-2-3.4-2.3.9a7.9 7.9 0 00-1.7-1l-.3-2.5H9.9l-.3 2.5a7.9 7.9 0 00-1.7 1l-2.3-.9-2 3.4 2 1.5a7.9 7.9 0 000 2l-2 1.5 2 3.4 2.3-.9a7.9 7.9 0 001.7 1l.3 2.5h4.2l.3-2.5a7.9 7.9 0 001.7-1l2.3.9 2-3.4z"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && (
        <div
          className="absolute right-0 top-[calc(100%+10px)] w-72 rounded-xl px-4 py-2 flex flex-col gap-1 shadow-2xl z-20"
          style={{ background: "var(--canvas-raised)", border: "1px solid var(--canvas-deep)" }}
        >
          <label className="flex items-center justify-between gap-3 min-h-[44px] cursor-pointer select-none">
            <span className="text-[14px] text-ink">
              Save automatically after I accept
            </span>
            <span className="relative inline-block w-9 h-5 shrink-0">
              <input
                type="checkbox"
                className="peer sr-only"
                checked={autoDownload}
                onChange={(event) => onAutoDownloadChange(event.target.checked)}
              />
              <span
                className="absolute inset-0 rounded-full transition-colors duration-150 pointer-events-none peer-focus-visible:[box-shadow:0_0_0_2px_var(--canvas-raised),0_0_0_4px_var(--accent)]"
                style={{ background: autoDownload ? "var(--accent)" : "var(--ink-soft)" }}
              />
              <span
                className="absolute top-0.5 left-0.5 w-4 h-4 rounded-full transition-transform duration-150 pointer-events-none"
                style={{
                  background: "var(--canvas-raised)",
                  transform: autoDownload ? "translateX(16px)" : "translateX(0)",
                  boxShadow: "0 1px 2px rgba(0,0,0,0.25)",
                }}
              />
            </span>
          </label>

          {notifications === "off" ? (
            <button
              type="button"
              onClick={() => void requestNotificationPermission().then(setNotifications)}
              className={`${secondaryButton} my-2`}
            >
              Turn on notifications
            </button>
          ) : (
            <p role="status" className="py-2 text-[13px] text-ink-soft">
              {NOTIFICATION_HELP[notifications]}
            </p>
          )}
          <a
            href="/how-it-works/"
            target="_blank"
            className="min-h-[44px] flex items-center text-[14px] text-accent-strong underline underline-offset-4"
          >
            How Nearby works
          </a>
        </div>
      )}
    </div>
  );
}
