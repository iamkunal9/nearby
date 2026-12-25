import { useEffect } from "react";
import { useStore } from "../store/useStore";

const NOTICE_MS = 7000;

/**
 * On phones the message takes its own space above the panel and nothing else
 * moves; wider screens have room for it between the logo and the settings.
 */
export function StatusMessages({ dialogOpen }: { dialogOpen: boolean }) {
  const notice = useStore((state) => state.notice);
  const announcement = useStore((state) => state.announcement);
  const clearNotice = useStore((state) => state.clearNotice);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => clearNotice(notice.id), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice, clearNotice]);

  return (
    <>
      <p className="sr-only" role="status">
        {announcement}
      </p>
      <div
        role="status"
        className={`flex justify-center pointer-events-none ${
          dialogOpen ? "fixed z-[60] inset-x-4 bottom-[max(0.5rem,env(safe-area-inset-bottom))]" : "shrink-0 px-4"
        } md:fixed md:z-[60] md:px-0 md:inset-x-[112px] md:bottom-auto md:top-0 md:h-[72px] md:items-center`}
      >
        {notice && (
          <p
            key={notice.id}
            className="animate-land my-1 md:my-0 rounded-xl bg-ink text-canvas text-[13px] leading-snug px-4 py-2.5 shadow-lg max-w-xl"
          >
            {notice.text}
          </p>
        )}
      </div>
    </>
  );
}
