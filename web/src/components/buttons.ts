const BASE =
  "min-h-[44px] rounded-xl px-4 text-[14px] font-semibold inline-flex items-center justify-center gap-2 transition-[background-color,border-color,color,opacity] duration-150 disabled:opacity-60 aria-disabled:opacity-60 disabled:cursor-not-allowed";

/** The one thing to do next. At most one per card or dialog. */
export const primaryButton = `${BASE} bg-accent-fill text-on-accent hover:bg-accent-fill-strong`;
/** A real alternative to the primary action. */
export const secondaryButton = `${BASE} border border-edge text-ink hover:border-accent hover:bg-accent-wash`;
/** Getting out, or looking closer. */
export const quietButton = `${BASE} !font-medium px-3 text-ink-soft hover:text-ink hover:bg-accent-wash`;
/** Loses something for good. */
export const dangerButton = `${BASE} bg-alert text-on-accent`;
export const iconButton =
  "shrink-0 w-11 h-11 rounded-xl inline-flex items-center justify-center text-ink-soft transition-colors hover:text-ink hover:bg-accent-wash";
