/** A place on the user's disk they picked for a batch. Opaque to the UI except for its label. */
export interface SaveDestination {
  readonly label: string;
  /** Call when nothing will be saved here after all: picking a file has already created it, empty. */
  discard(): void;
}

export interface StoragePlan {
  /** "memory" when this browser gives pages no disk storage, e.g. some private windows. */
  where: "disk" | "memory";
  /** False when the batch will not fit, null when the browser will not say. */
  fits: boolean | null;
  availableBytes: number | null;
  /** The browser can write straight to a place the user picks (desktop Chrome and Edge). */
  canChooseDestination: boolean;
}

/** Exported by ./storage.ts. Never rejects. */
export type PlanStorage = (totalBytes: number) => Promise<StoragePlan>;

/**
 * Exported by ./storage.ts. Opens the browser's picker, so call it directly in
 * a click handler: a file picker for one file, a folder picker for several.
 * Resolves null when the user backs out or the browser refuses.
 */
export type ChooseDestination = (files: { name: string }[]) => Promise<SaveDestination | null>;
