// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageError, type StorageTarget } from "../src/lib/fileSink";
import { chooseDestination, openStorage, planStorage } from "../src/lib/storage";
import type { SaveDestination } from "../src/lib/storageTypes";

const named = (name: string, message = "") => new DOMException(message, name);

/** A folder on the user's disk: files change only when a stream is closed. */
class FakeFolder {
  kind = "directory";
  files = new Map<string, Uint8Array | "folder">();
  refused = /\.lnk$/;
  writeError: Error | null = null;
  constructor(readonly name = "Holiday") {}

  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (this.refused.test(name)) throw new TypeError("Name is not allowed.");
    const existing = this.files.get(name);
    if (existing === "folder") throw named("TypeMismatchError");
    if (!existing) {
      if (!options?.create) throw named("NotFoundError");
      this.files.set(name, new Uint8Array());
    }
    return this.handle(name);
  }

  async removeEntry(name: string) {
    if (!this.files.delete(name)) throw named("NotFoundError");
  }

  handle(name: string) {
    return {
      name,
      remove: () => this.removeEntry(name),
      getFile: async () => new Blob([this.files.get(name) as BlobPart]),
      createWritable: async () => {
        if (!this.files.has(name)) throw named("NotFoundError");
        const parts: Uint8Array[] = [];
        return {
          write: async ({ data }: { data: Uint8Array }) => {
            if (this.writeError) throw this.writeError;
            // As WebKit does, which ignores that a view may cover only a part.
            parts.push(new Uint8Array(data.buffer.slice(0)));
          },
          close: async () => {
            this.files.set(name, new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()));
          },
          abort: async () => {},
        };
      },
    };
  }
}

/** Like received chunks: a view behind a header. */
const text = (value: string) => [new TextEncoder().encode(`head${value}`).subarray(4)];
const incoming = (name: string, size = 5) => ({ name, size, mime: "text/plain" });
let folder: FakeFolder;

beforeEach(() => {
  folder = new FakeFolder();
  vi.stubGlobal("window", {
    showDirectoryPicker: async () => folder,
    showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
      folder.files.set(suggestedName, new Uint8Array());
      return folder.handle(suggestedName);
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const pickFolder = async () => (await chooseDestination([{ name: "a" }, { name: "b" }])) as SaveDestination;
const pickFile = async (name: string) => (await chooseDestination([{ name }])) as SaveDestination;

async function store(target: StorageTarget, value = "hello") {
  await target.write(text(value), 0);
  return target.finish();
}

describe("a folder the user picked", () => {
  it("never overwrites, not even among files arriving together", async () => {
    folder.files.set("photo.jpg", new Uint8Array([1])).set("photo (1).jpg", "folder");
    const destination = await pickFolder();
    expect(destination.label).toBe("Holiday");
    const targets = await Promise.all([1, 2].map(() => openStorage(incoming("photo.jpg"), destination)));
    const stored = await Promise.all(targets.map((target) => store(target)));
    expect(stored).toEqual([
      { blob: null, savedTo: "Holiday", name: "photo (2).jpg" },
      { blob: null, savedTo: "Holiday", name: "photo (3).jpg" },
    ]);
    expect(folder.files.get("photo.jpg")).toEqual(new Uint8Array([1]));
    expect(new TextDecoder().decode(folder.files.get("photo (3).jpg") as Uint8Array)).toBe("hello");
  });

  it("numbers names without an extension at the end", async () => {
    folder.files.set("README", new Uint8Array()).set(".env", new Uint8Array());
    const destination = await pickFolder();
    expect((await store(await openStorage(incoming("README"), destination))).name).toBe("README (1)");
    expect((await store(await openStorage(incoming(".env"), destination))).name).toBe(".env (1)");
  });

  it("stores a file whose name the browser refuses under a harmless one", async () => {
    const stored = await store(await openStorage(incoming("evil.lnk"), await pickFolder()));
    expect(stored.name).toBe("evil.lnk.download");
  });

  it("saves names the browser refuses everywhere, and does not block what follows", async () => {
    folder.refused = /[:?]|^~|^con\.|\.lnk/;
    const destination = await pickFolder();
    const names = ["Screenshot 10:32.png", "~draft?.txt", "con.txt", "a.lnk"];
    const targets = await Promise.all([...names, "fine.txt"].map((name) => openStorage(incoming(name), destination)));
    const stored = await Promise.all(targets.map((target) => store(target)));
    expect(stored.map(({ name }) => name)).toEqual([
      "Screenshot 10_32.png",
      "_draft_.txt",
      "_con.txt",
      "file.download",
      "fine.txt",
    ]);
  });

  it("leaves nothing that looks like a whole file, before or after giving up", async () => {
    const target = await openStorage(incoming("big.bin"), await pickFolder());
    await target.write(text("hel"), 0);
    expect(folder.files.get("big.bin")).toHaveLength(0);
    await target.remove();
    expect(folder.files.size).toBe(0);
  });

  it.each([
    ["QuotaExceededError", "no-space"],
    ["NotAllowedError", "storage-error"],
  ])("reports %s as %s", async (name, reason) => {
    const target = await openStorage(incoming("x"), await pickFolder());
    folder.writeError = named(name);
    const error: unknown = await target.write(text("hello"), 0).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StorageError);
    expect((error as StorageError).reason).toBe(reason);
  });
});

describe("a file the user picked", () => {
  it("is written on finish, under the name the user gave it", async () => {
    const stored = await store(await openStorage(incoming("a.txt"), await pickFile("a.txt")));
    expect(stored).toEqual({ blob: null, savedTo: "a.txt", name: "a.txt" });
  });

  it("removes the empty file the picker made when nothing is saved after all", async () => {
    const unused = await pickFile("movie.mkv");
    expect(folder.files.has("movie.mkv")).toBe(true);
    unused.discard();
    await vi.waitFor(() => expect(folder.files.has("movie.mkv")).toBe(false));

    const used = await pickFile("kept.txt");
    await store(await openStorage(incoming("kept.txt"), used));
    used.discard();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(folder.files.has("kept.txt")).toBe(true);
  });

  it("falls back to the inbox when it was used up by a failed attempt", async () => {
    const destination = await pickFile("a.txt");
    await (await openStorage(incoming("a.txt"), destination)).remove();
    expect(folder.files.size).toBe(0);
    const stored = await store(await openStorage(incoming("a.txt"), destination));
    expect(await stored.blob!.text()).toBe("hello");
  });
});

describe("choosing", () => {
  it("resolves null when the user backs out or there is no picker", async () => {
    const abort = async () => {
      throw named("AbortError");
    };
    vi.stubGlobal("window", { showDirectoryPicker: abort, showSaveFilePicker: abort });
    expect(await pickFile("a")).toBeNull();
    expect(await pickFolder()).toBeNull();
    vi.stubGlobal("window", {});
    expect(await pickFile("a")).toBeNull();
    expect(await pickFolder()).toBeNull();
  });

  it("asks again without a suggestion the browser dislikes", async () => {
    const asked: unknown[] = [];
    vi.stubGlobal("window", {
      showSaveFilePicker: async (options: { suggestedName?: string }) => {
        asked.push(options.suggestedName);
        if (options.suggestedName) throw new TypeError("bad name");
        return folder.handle("mine.txt");
      },
    });
    expect((await pickFile("evil.lnk"))?.label).toBe("mine.txt");
    expect(asked).toEqual(["evil.lnk", undefined]);
  });
});

describe("without disk storage", () => {
  it("plans for memory and does not guess", async () => {
    vi.stubGlobal("window", {});
    expect(await planStorage(5e9)).toEqual({
      where: "memory",
      fits: null,
      availableBytes: null,
      canChooseDestination: false,
    });
  });

  it("keeps large files byte-exact across folds, with name and type", async () => {
    const size = 20_000_000;
    const data = new Uint8Array(size).map((_, i) => (i * 7919) >> 8);
    const target = await openStorage({ name: "big.bin", size, mime: "image/png" });
    for (let at = 0; at < size; at += 3_333_333) await target.write([data.slice(at, at + 3_333_333)], at);
    const { blob } = await target.finish();
    expect(blob).toBeInstanceOf(File);
    expect((blob as File).name).toBe("big.bin");
    expect(blob!.type).toBe("image/png");
    const actual = new Uint8Array(await blob!.arrayBuffer());
    expect(actual).toHaveLength(size);
    expect(actual.findIndex((byte, i) => byte !== data[i])).toBe(-1);
  });
});
