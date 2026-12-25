import { StorageError, type StorageTarget, type StoredFile } from "./fileSink";
import type { ChooseDestination, PlanStorage, SaveDestination } from "./storageTypes";
import { sanitizeFileName } from "./wire";

export interface IncomingFile {
  name: string;
  size: number;
  mime: string;
}

/** Rejects with a StorageError when the file cannot be stored. */
export type OpenStorage = (file: IncomingFile, destination?: SaveDestination) => Promise<StorageTarget>;

export type WorkerCommand =
  | { op: "init"; root: string; directory: string }
  | { op: "open" | "close" | "remove"; file: string }
  | { op: "write"; file: string; at: number; chunks: Uint8Array<ArrayBuffer>[] };
export type WorkerRequest = WorkerCommand & { id: number };
export interface FailedReply {
  id: number;
  error: { name: string; message: string };
}
export type WorkerReply = { id: number } | FailedReply;

/**
 * Creating and reopening a file on disk costs one to five milliseconds, which adds up
 * for a folder of photos' thumbnails or source files but not for anything that
 * takes longer than that to arrive.
 */
const SMALL_FILE_BYTES = 1_048_576;
/** For all small files held at once, until the user removes them. Later ones go to disk. */
const SMALL_FILES_TOTAL_BYTES = 64 * 1_048_576;
/** Without disk storage, bytes are folded into Blobs, which the browser may page out. */
const FOLD_BYTES = 8 * 1_048_576;

const ROOT_DIRECTORY = "nearby-received";
const LOCK_PREFIX = "nearby-received:";
const PROBE_TIMEOUT_MS = 5000;

export const openStorage: OpenStorage = async (file, destination) => {
  if (destination instanceof PickedFolder) return openInFolder(destination, file);
  if (destination instanceof PickedFile && !destination.used) return openPickedFile(destination, file);
  if (file.size <= SMALL_FILE_BYTES && smallFileBytes + file.size <= SMALL_FILES_TOTAL_BYTES) {
    smallFileBytes += file.size;
    return new MemoryTarget(file, () => (smallFileBytes -= file.size));
  }
  const disk = await getDisk();
  return disk ? DiskTarget.open(disk, file) : new MemoryTarget(file, () => {});
};

let smallFileBytes = 0;

class MemoryTarget implements StorageTarget {
  private parts: Blob[] = [];
  private block: Uint8Array<ArrayBuffer> | null = null;
  private used = 0;
  private removed = false;

  constructor(
    private file: IncomingFile,
    private onRemoved: () => void
  ) {}

  async write(chunks: Uint8Array<ArrayBuffer>[], position: number): Promise<void> {
    for (const chunk of chunks) {
      for (let done = 0; done < chunk.byteLength; ) {
        this.block ??= new Uint8Array(Math.min(FOLD_BYTES, this.file.size - position));
        const part = chunk.subarray(done, done + this.block.byteLength - this.used);
        this.block.set(part, this.used);
        this.used += part.byteLength;
        done += part.byteLength;
        position += part.byteLength;
        if (this.used === this.block.byteLength) this.fold();
      }
    }
  }

  async finish(): Promise<StoredFile> {
    return { blob: new File(this.parts, this.file.name, { type: this.file.mime }) };
  }

  async remove(): Promise<void> {
    if (this.removed) return;
    this.removed = true;
    this.parts = [];
    this.block = null;
    this.onRemoved();
  }

  private fold(): void {
    this.parts.push(new Blob([this.block!]));
    this.block = null;
    this.used = 0;
  }
}

// --- Origin private file system ---

interface Disk {
  getFile(entry: string): Promise<File>;
  request(command: WorkerCommand, transfer?: Transferable[]): Promise<void>;
}

class DiskTarget implements StorageTarget {
  private constructor(
    private disk: Disk,
    private file: IncomingFile,
    private entry: string
  ) {}

  static async open(disk: Disk, file: IncomingFile): Promise<DiskTarget> {
    // The real name may be one the file system refuses.
    const entry = randomName();
    await disk.request({ op: "open", file: entry }).catch((error) => fail(error, file.size));
    return new DiskTarget(disk, file, entry);
  }

  async write(chunks: Uint8Array<ArrayBuffer>[], at: number): Promise<void> {
    const command: WorkerCommand = { op: "write", file: this.entry, at, chunks };
    const buffers = chunks.map((chunk) => chunk.buffer);
    await this.disk.request(command, buffers).catch((error) => fail(error, this.file.size - at));
  }

  async finish(): Promise<StoredFile> {
    await this.disk.request({ op: "close", file: this.entry });
    const stored = await this.disk.getFile(this.entry);
    if (stored.size !== this.file.size) throw new StorageError("storage-error");
    // Refers to the file on disk; nothing is read here.
    return { blob: new File([stored], this.file.name, { type: this.file.mime }) };
  }

  remove(): Promise<void> {
    return this.disk.request({ op: "remove", file: this.entry });
  }
}

let disk: Promise<Disk | null> | null = null;

/** Null where pages get no disk storage. Also clears what crashed or closed tabs left behind. */
export function getDisk(): Promise<Disk | null> {
  disk ??= openDisk().catch(() => null);
  return disk;
}

const getRoot = async () =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT_DIRECTORY, { create: true });

async function openDisk(): Promise<Disk | null> {
  if (typeof Worker === "undefined" || typeof navigator === "undefined") return null;
  if (!navigator.storage?.getDirectory || !navigator.locks) return null;

  const root = await getRoot();
  const name = randomName();
  const getFile: Disk["getFile"] = async (entry) => {
    const directory = await (await getRoot()).getDirectoryHandle(name);
    return (await directory.getFileHandle(entry)).getFile();
  };
  // The lock comes first: a directory without one is fair game for other tabs.
  await holdLock(LOCK_PREFIX + name);

  const worker = new Worker(new URL("./storageWorker.ts", import.meta.url), { type: "module" });
  const waiting = new Map<number, { resolve: () => void; reject: (error: unknown) => void }>();
  let nextId = 0;
  let broken = false;
  worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if ("error" in data) call?.reject(new DOMException(data.error.message, data.error.name));
    else call?.resolve();
  };
  const breakDown = () => {
    broken = true;
    worker.terminate();
    for (const { reject } of waiting.values()) reject(new StorageError("storage-error"));
    waiting.clear();
  };
  worker.onerror = breakDown;

  const request: Disk["request"] = (command, transfer = []) =>
    new Promise((resolve, reject) => {
      if (broken) return reject(new StorageError("storage-error"));
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ ...command, id } satisfies WorkerRequest, transfer);
    });

  // Some private windows offer all of this and then fail, or never answer.
  const timer = setTimeout(breakDown, PROBE_TIMEOUT_MS);
  try {
    await request({ op: "init", root: ROOT_DIRECTORY, directory: name });
    await request({ op: "open", file: "probe" });
    await request({ op: "write", file: "probe", at: 0, chunks: [new Uint8Array([1])] });
    await request({ op: "close", file: "probe" });
    if ((await (await getFile("probe")).arrayBuffer()).byteLength !== 1) throw new StorageError("storage-error");
    await request({ op: "remove", file: "probe" });
    void removeOrphans(root, name);
    return { getFile, request };
  } catch (error) {
    breakDown();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves once held. The browser lets go when the page ends, however it ends. */
function holdLock(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(name, () => {
        resolve();
        return new Promise(() => {});
      })
      .catch(reject);
  });
}

async function removeOrphans(root: FileSystemDirectoryHandle, own: string): Promise<void> {
  try {
    const names: string[] = [];
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    for (const name of names) {
      if (name === own) continue;
      await navigator.locks.request(LOCK_PREFIX + name, { ifAvailable: true }, async (lock) => {
        if (lock) await root.removeEntry(name, { recursive: true }).catch(() => {});
      });
    }
  } catch {
    // Only costs space, until the next visit.
  }
}

// --- A place the user picked ---

type Removable = FileSystemFileHandle & { remove?: () => Promise<void> };

class PickedFolder implements SaveDestination {
  constructor(readonly handle: FileSystemDirectoryHandle) {}
  get label(): string {
    return this.handle.name;
  }
  discard(): void {}
}

class PickedFile implements SaveDestination {
  /** The browser's permission is for this one file, which a failure removes. */
  used = false;
  constructor(readonly handle: Removable) {}
  get label(): string {
    return this.handle.name;
  }
  discard(): void {
    if (this.used) return;
    this.used = true;
    this.handle
      .getFile()
      .then((file) => (file.size === 0 ? this.handle.remove?.() : undefined))
      .catch(() => {});
  }
}

class PickedTarget implements StorageTarget {
  private finished = false;

  constructor(
    private stream: FileSystemWritableFileStream,
    private size: number,
    private stored: StoredFile,
    private removeFile: () => Promise<void>
  ) {}

  async write(chunks: Uint8Array<ArrayBuffer>[], position: number): Promise<void> {
    // One call per chunk would mean one round trip to the browser process each.
    // And the chunks are views, of which WebKit writes the whole buffer.
    await this.stream
      .write({ type: "write", position, data: concat(chunks) })
      .catch((error) => fail(error, this.size - position));
  }

  // Until close() the bytes sit in a temporary file next to an empty one, so a
  // crash can never leave half a file that looks whole.
  async finish(): Promise<StoredFile> {
    await this.stream.close().catch((error) => fail(error, 0));
    this.finished = true;
    return this.stored;
  }

  async remove(): Promise<void> {
    if (!this.finished) await this.stream.abort().catch(() => {});
    await this.removeFile();
  }
}

function concat(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return all;
}

async function openPickedFile(destination: PickedFile, file: IncomingFile): Promise<StorageTarget> {
  destination.used = true;
  const { handle } = destination;
  const stream = await handle.createWritable().catch((error) => fail(error, file.size));
  return new PickedTarget(stream, file.size, { blob: null, savedTo: handle.name, name: handle.name }, async () => {
    await handle.remove?.();
  });
}

let folderQueue: Promise<unknown> = Promise.resolve();

/** One at a time, or two files of the same name could both find it free. */
function openInFolder(destination: PickedFolder, file: IncomingFile): Promise<StorageTarget> {
  const opened = folderQueue.then(async () => {
    const folder = destination.handle;
    const handle = await createUnique(folder, file.name).catch((error) => fail(error, file.size));
    const remove = () => folder.removeEntry(handle.name);
    try {
      const stream = await handle.createWritable();
      return new PickedTarget(stream, file.size, { blob: null, savedTo: folder.name, name: handle.name }, remove);
    } catch (error) {
      await remove().catch(() => {});
      return fail(error, file.size);
    }
  });
  folderQueue = opened.catch(() => {});
  return opened;
}

/** What browsers refuse in a file name although this system may allow it. */
function plainName(name: string): string {
  return name
    .replace(/[:?"*|<>\\/]/g, "_")
    .replace(/^[~.]+/, "_")
    .replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, "_$1");
}

async function createUnique(folder: FileSystemDirectoryHandle, wanted: string): Promise<FileSystemFileHandle> {
  const plain = plainName(wanted);
  // Some types are refused too, such as shortcuts that could run a program.
  const candidates = [wanted, plain, `${plain}.download`];
  for (const name of candidates) {
    try {
      return await createNumbered(folder, name);
    } catch (error) {
      if ((error as Partial<Error>).name !== "TypeError") throw error;
    }
  }
  return createNumbered(folder, "file.download");
}

async function createNumbered(folder: FileSystemDirectoryHandle, wanted: string): Promise<FileSystemFileHandle> {
  let name = wanted;
  const dot = wanted.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
  for (let copy = 1; ; copy++) {
    try {
      await folder.getFileHandle(name);
    } catch (error) {
      const reason = (error as Partial<Error>).name;
      if (reason === "NotFoundError") return folder.getFileHandle(name, { create: true });
      // A folder of that name is as much in the way as a file.
      if (reason !== "TypeMismatchError") throw error;
    }
    name = `${stem} (${copy})${extension}`;
  }
}

interface PickerWindow {
  showSaveFilePicker?: (options: object) => Promise<FileSystemFileHandle>;
  showDirectoryPicker?: (options: object) => Promise<FileSystemDirectoryHandle>;
}

export const chooseDestination: ChooseDestination = async (files) => {
  const { showSaveFilePicker, showDirectoryPicker } = window as PickerWindow;
  const options = { id: "nearby", startIn: "downloads" };
  try {
    if (files.length !== 1) {
      const folder = await showDirectoryPicker?.call(window, { ...options, mode: "readwrite" });
      return folder ? new PickedFolder(folder) : null;
    }
    const suggestedName = sanitizeFileName(files[0].name);
    const file = await showSaveFilePicker?.call(window, { ...options, suggestedName }).catch((error: unknown) => {
      // The browser does not like the name; the user can still type one.
      if (error instanceof TypeError) return showSaveFilePicker.call(window, options);
      throw error;
    });
    return file ? new PickedFile(file) : null;
  } catch {
    return null;
  }
};

// --- Free space ---

/**
 * Recent Chrome versions hide the real figure from pages and always claim this
 * much is free, which says nothing about whether a file will fit.
 */
const MASKED_AVAILABLE_BYTES = 10 * 1024 ** 3;

export const planStorage: PlanStorage = async (totalBytes) => {
  const picker = typeof window === "undefined" ? {} : (window as PickerWindow);
  const canChooseDestination = !!picker.showSaveFilePicker && !!picker.showDirectoryPicker;
  const where = (await getDisk()) ? "disk" : "memory";
  const availableBytes = where === "disk" ? await freeBytes() : null;
  const fits = availableBytes === null ? null : totalBytes <= availableBytes;
  return { where, fits, availableBytes, canChooseDestination };
};

async function freeBytes(): Promise<number | null> {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota === undefined || usage === undefined) return null;
    const free = Math.max(quota - usage, 0);
    return free === MASKED_AVAILABLE_BYTES ? null : free;
  } catch {
    return null;
  }
}

/** Turns whatever the browser threw into a StorageError. */
async function fail(error: unknown, neededBytes: number): Promise<never> {
  if (error instanceof StorageError) throw error;
  if ((error as Partial<Error> | null)?.name === "QuotaExceededError") throw new StorageError("no-space");
  // Not every browser names a full disk as such.
  const free = await freeBytes();
  throw new StorageError(free !== null && free < neededBytes ? "no-space" : "storage-error");
}

function randomName(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
