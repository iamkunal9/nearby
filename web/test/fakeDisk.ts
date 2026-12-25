import { StorageError, type StorageFailure, type StorageTarget } from "../src/lib/fileSink";
import type { IncomingFile, OpenStorage } from "../src/lib/storage";

declare function setImmediate(callback: () => void): unknown;

interface Entry {
  name: string;
  data: Uint8Array<ArrayBuffer>;
  used: number;
  removed: boolean;
  destination?: string;
}

/** Storage whose speed and failures a test controls. Insists on orderly use. */
export class FakeDisk {
  files: Entry[] = [];
  /** Bytes asked to be written, counting any that are written twice. */
  written = 0;
  /** Writes wait here while the disk is held. */
  private waiting: (() => void)[] = [];
  private held = false;
  /** Holds only the last step of each file. */
  holdFinish = false;
  capacity = Infinity;
  finishError: StorageFailure | null = null;

  hold(): void {
    this.held = true;
  }
  release(): void {
    this.held = this.holdFinish = false;
    for (const go of this.waiting.splice(0)) go();
  }
  /** Files that still take up space. */
  get left(): string[] {
    return this.files.filter((file) => !file.removed).map((file) => file.name);
  }

  open: OpenStorage = async (file: IncomingFile, destination): Promise<StorageTarget> => {
    const entry: Entry = {
      name: file.name,
      data: new Uint8Array(file.size),
      used: 0,
      removed: false,
      destination: destination?.label,
    };
    this.files.push(entry);
    let busy = false;
    const exclusively = async (action: () => void, held = this.held) => {
      if (busy) throw new Error("overlapping calls");
      if (entry.removed) throw new Error("used after removal");
      busy = true;
      await new Promise<void>((resolve) => {
        if (held) this.waiting.push(resolve);
        else setImmediate(resolve);
      });
      busy = false;
      action();
    };
    return {
      write: (chunks, position) =>
        exclusively(() => {
          if (position !== entry.used) throw new Error("gap or overlap");
          for (const chunk of chunks) {
            if (entry.used + chunk.byteLength > this.capacity) throw new StorageError("no-space");
            entry.data.set(chunk, entry.used);
            entry.used += chunk.byteLength;
            this.written += chunk.byteLength;
          }
        }),
      finish: async () => {
        await exclusively(() => {
          if (this.finishError) throw new StorageError(this.finishError);
        }, this.held || this.holdFinish);
        if (destination) return { blob: null, savedTo: destination.label };
        return { blob: new Blob([entry.data], { type: file.mime }) };
      },
      remove: async () => {
        if (busy) throw new Error("removed during a write");
        entry.removed = true;
      },
    };
  };
}
