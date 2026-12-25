import { useEffect, useState } from "react";

/** True once `active` has held for `delayMs`; false as soon as it stops. */
export function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setElapsed(true), delayMs);
    return () => {
      window.clearTimeout(timer);
      setElapsed(false);
    };
  }, [active, delayMs]);
  return active && elapsed;
}

export function useViewport(): { width: number; height: number } {
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const update = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return viewport;
}

export function useLeaveWarning(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      // Older browsers only prompt when returnValue is set.
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [active]);
}

export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let stopped = false;
    let lock: WakeLockSentinel | null = null;

    async function acquire() {
      if (stopped || document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        const acquired = await navigator.wakeLock.request("screen");
        if (stopped) void acquired.release();
        else lock = acquired;
      } catch {
        // Refused, e.g. on low battery. The transfer still runs.
      }
    }

    // The browser drops the lock whenever the page is hidden.
    void acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release();
    };
  }, [active]);
}

// Browsers repeat dragover at least every 350 ms while files hang over the page.
const DRAG_OVER_GAP_MS = 700;

/** True while files from outside are being dragged over the window. */
export function useFileDrag(): boolean {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let timer = 0;
    function stop() {
      window.clearTimeout(timer);
      setDragging(false);
    }
    function handleDragOver(event: DragEvent) {
      if (!event.dataTransfer?.types.includes("Files")) return;
      window.clearTimeout(timer);
      // Leaving the window or pressing Escape is not always announced.
      timer = window.setTimeout(stop, DRAG_OVER_GAP_MS);
      setDragging(true);
    }
    function handleDragLeave(event: DragEvent) {
      if (event.relatedTarget === null) stop();
    }
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", stop);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", stop);
    };
  }, []);
  return dragging;
}

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable);
}

function isDialogOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

/**
 * Files dropped or pasted anywhere but on a device. An unhandled drop makes the
 * browser open the file in place of the app, losing everything in progress.
 */
export function useStrayFiles(onDrop: (data: DataTransfer) => void, onPaste: (files: File[]) => void): void {
  useEffect(() => {
    function handleDragOver(event: DragEvent) {
      // Already claimed by a device, or text being dragged into a field.
      if (event.defaultPrevented || isTextDrag(event)) return;
      event.preventDefault();
    }
    function handleDrop(event: DragEvent) {
      if (event.defaultPrevented || isTextDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer?.types.includes("Files") && !isDialogOpen()) onDrop(event.dataTransfer);
    }
    function isTextDrag(event: DragEvent) {
      return isEditable(event.target) && !event.dataTransfer?.types.includes("Files");
    }
    function handlePaste(event: ClipboardEvent) {
      if (isEditable(event.target) || isDialogOpen()) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length > 0) onPaste(files);
    }

    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("drop", handleDrop);
    window.addEventListener("paste", handlePaste);
    return () => {
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("drop", handleDrop);
      window.removeEventListener("paste", handlePaste);
    };
  }, [onDrop, onPaste]);
}
