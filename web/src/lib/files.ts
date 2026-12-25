// Safari and some download prompts read the URL well after the click, so it has
// to outlive the handler by a wide margin.
const REVOKE_DELAY_MS = 5 * 60 * 1000;

// Chrome silently drops downloads beyond ten started in a burst.
const DOWNLOAD_SPACING_MS = 250;

const downloadQueue: (() => void)[] = [];
let downloadsRunning = false;

function runNextDownload(): void {
  const next = downloadQueue.shift();
  downloadsRunning = next !== undefined;
  if (!next) return;
  window.setTimeout(runNextDownload, DOWNLOAD_SPACING_MS);
  next();
}

/**
 * Saves a file once earlier saves have had their turn, at once if there are
 * none. onStarted runs when the browser was really handed this file.
 * isStillWanted is asked at that moment: the user may have removed it meanwhile.
 */
export function queueDownload(blob: Blob, name: string, onStarted: () => void, isStillWanted = () => true): void {
  downloadQueue.push(() => {
    if (!isStillWanted()) return;
    downloadBlob(blob, name);
    onStarted();
  });
  if (!downloadsRunning) runNextDownload();
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

/**
 * Removing an item right after saving it must not delete the bytes the browser
 * is still copying to the downloads folder, which takes minutes for big files.
 */
export function releaseWhenCopied(release: () => void, savedAt: number | null): void {
  const wait = savedAt === null ? 0 : savedAt + REVOKE_DELAY_MS - Date.now();
  if (wait > 0) window.setTimeout(release, wait);
  else release();
}

// Decoding a picture costs memory whatever the size it is shown at.
const MAX_PREVIEW_BYTES = 20 * 1024 ** 2;

export function canPreview(blob: Blob | null): blob is Blob {
  return blob !== null && blob.type.startsWith("image/") && blob.size <= MAX_PREVIEW_BYTES;
}

// Browsers may copy a shared file into memory to hand it over.
const MAX_SHARE_BYTES = 512 * 1024 ** 2;

// Wrapping only refers to the blob; no bytes are read.
function toFile(blob: Blob, name: string): File {
  return new File([blob], name, { type: blob.type });
}

export function canShareFile(blob: Blob, name: string): boolean {
  if (blob.size > MAX_SHARE_BYTES) return false;
  try {
    return navigator.canShare?.({ files: [toFile(blob, name)] }) ?? false;
  } catch {
    return false;
  }
}

export type ShareResult = "shared" | "cancelled" | "failed";

export async function shareFile(blob: Blob, name: string): Promise<ShareResult> {
  try {
    await navigator.share({ files: [toFile(blob, name)] });
    return "shared";
  } catch (error) {
    return error instanceof Error && error.name === "AbortError" ? "cancelled" : "failed";
  }
}

/** Splits a drop into sendable files and folders. Must run inside the event handler. */
export function readDrop(data: DataTransfer): { files: File[]; folders: string[] } {
  const files: File[] = [];
  const folders: string[] = [];
  const items = Array.from(data.items ?? []).filter((item) => item.kind === "file");
  if (items.length === 0) return { files: Array.from(data.files ?? []), folders };

  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      folders.push(entry.name);
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return { files, folders };
}
