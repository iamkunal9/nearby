/** Where the bytes of one incoming file go. Calls never overlap. */
export interface StorageTarget {
  /** Resolves once the bytes are stored; may take over the chunks' buffers. */
  write(chunks: Uint8Array<ArrayBuffer>[], position: number): Promise<void>;
  /** Makes the file final. */
  finish(): Promise<StoredFile>;
  /** Deletes whatever exists of the file, before or after finish. */
  remove(): Promise<void>;
}

export interface StoredFile {
  /** Null when the file is already in the place the user chose. */
  blob: Blob | null;
  savedTo?: string;
  /** Set when the file had to be renamed, because the name was taken. */
  name?: string;
}

export type StorageFailure = "no-space" | "storage-error";

export class StorageError extends Error {
  constructor(readonly reason: StorageFailure) {
    super(reason);
  }
}

/** Large enough to make the round trip per write cheap, small enough to keep confirmations flowing. */
const MAX_WRITE_BYTES = 2 * 1_048_576;
/** Chunks below this are copied together, or a peer could make us track millions of tiny ones. */
const SMALL_CHUNK_BYTES = 16_384;
const COLLECT_BYTES = 65_536;
/** A download or share begun just before the item was removed still has to open the file. */
export const RELEASE_DELAY_MS = 30_000;

interface Pending {
  buffer: Uint8Array<ArrayBuffer>;
  used: number;
}

/**
 * Writes one file strictly in order, one write at a time. Whatever arrives
 * during a write is collected for the next one. After discard() or a failure
 * nothing is reported any more, however late the disk answers.
 */
export class FileSink {
  /** Bytes stored so far. A transfer can continue from here. */
  written = 0;
  /** Bytes handed over so far. */
  received = 0;
  private target: StorageTarget | null = null;
  private queue: Pending[] = [];
  private collecting: Pending | null = null;
  private working: Promise<void> | null = null;
  private dead = false;
  private stored: StoredFile | null = null;
  private released = false;

  constructor(
    private open: () => Promise<StorageTarget>,
    private events: { written: () => void; failed: (reason: StorageFailure) => void }
  ) {}

  get isBusy(): boolean {
    return this.working !== null;
  }

  /** Takes ownership of the buffer behind `bytes`. */
  write(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.dead) return;
    this.received += bytes.byteLength;
    if (bytes.byteLength >= SMALL_CHUNK_BYTES) {
      this.queue.push({ buffer: bytes, used: bytes.byteLength });
      this.collecting = null;
    } else {
      if (!this.collecting || this.collecting.used + bytes.byteLength > COLLECT_BYTES) {
        this.collecting = { buffer: new Uint8Array(COLLECT_BYTES), used: 0 };
        this.queue.push(this.collecting);
      }
      this.collecting.buffer.set(bytes, this.collecting.used);
      this.collecting.used += bytes.byteLength;
    }
    this.start(async () => {});
  }

  /** Resolves once everything handed over is stored, or never will be. */
  async settled(): Promise<void> {
    while (this.working) await this.working;
  }

  /** Resolves with the finished file, or null after a failure or discard. */
  async finish(): Promise<StoredFile | null> {
    await this.settled();
    this.start(async (target) => {
      this.stored = await target.finish();
    });
    await this.settled();
    return this.dead ? null : this.stored;
  }

  /** Abandons the file and deletes what exists of it. */
  discard(): void {
    if (this.dead) return;
    this.dead = true;
    this.queue = [];
    this.collecting = null;
    // The write in flight has to end first, or it could bring the file back.
    void this.settled().then(() => this.remove());
  }

  /** Frees the space of a finished file. Files in a place the user chose are theirs. */
  release(immediately = false): void {
    if (!this.stored?.blob) return;
    if (immediately) void this.remove();
    else setTimeout(() => void this.remove(), RELEASE_DELAY_MS);
  }

  private start(last: (target: StorageTarget) => Promise<void>): void {
    if (this.dead || this.working) return;
    this.working = this.work(last);
  }

  private async work(last: (target: StorageTarget) => Promise<void>): Promise<void> {
    // Keeps `working` set before this can possibly reset it.
    await Promise.resolve();
    try {
      this.target ??= await this.open();
      while (this.queue.length > 0 && !this.dead) {
        const chunks = this.take();
        const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
        await this.target.write(chunks, this.written);
        this.written += size;
        if (!this.dead) this.events.written();
      }
      if (!this.dead) await last(this.target);
    } catch (error) {
      if (!this.dead) {
        this.dead = true;
        this.queue = [];
        this.collecting = null;
        void this.remove();
        this.events.failed(error instanceof StorageError ? error.reason : "storage-error");
      }
    }
    this.working = null;
    // Handed over while the last step was running.
    if (this.queue.length > 0) this.start(async () => {});
  }

  private take(): Uint8Array<ArrayBuffer>[] {
    let bytes = 0;
    let count = 0;
    while (count < this.queue.length && (count === 0 || bytes + this.queue[count].used <= MAX_WRITE_BYTES)) {
      bytes += this.queue[count++].used;
    }
    this.collecting = null;
    return this.queue.splice(0, count).map(({ buffer, used }) => buffer.subarray(0, used));
  }

  private async remove(): Promise<void> {
    if (this.released) return;
    this.released = true;
    try {
      await this.target?.remove();
    } catch {
      // Still in use somewhere. The next visit clears what is left behind.
    }
  }
}
