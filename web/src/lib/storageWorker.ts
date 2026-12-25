import type { FailedReply, WorkerRequest, WorkerReply } from "./storage";

// Writes received files to the origin private file system. Only a worker may
// hold a sync access handle, the one way to write there in every browser that
// neither needs a copy of the whole file nor waits for a commit at the end.

interface SyncAccessHandle {
  write(buffer: Uint8Array, options: { at: number }): number;
  close(): void;
}
type LocalFileHandle = FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncAccessHandle> };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(reply: WorkerReply): void;
};

let path: string[] = [];
const open = new Map<string, SyncAccessHandle>();

/** Looked up every time: clearing the site's data removes the directory under an open page. */
async function getDirectory(): Promise<FileSystemDirectoryHandle> {
  let directory = await navigator.storage.getDirectory();
  for (const name of path) directory = await directory.getDirectoryHandle(name, { create: true });
  return directory;
}

async function handle(request: WorkerRequest): Promise<void> {
  switch (request.op) {
    case "init":
      path = [request.root, request.directory];
      await getDirectory();
      return;
    case "open": {
      const file = (await (await getDirectory()).getFileHandle(request.file, { create: true })) as LocalFileHandle;
      open.set(request.file, await file.createSyncAccessHandle());
      return;
    }
    case "write": {
      const access = open.get(request.file);
      if (!access) throw new Error("not open");
      let at = request.at;
      for (const chunk of request.chunks) {
        for (let done = 0; done < chunk.byteLength; ) {
          const count = access.write(done === 0 ? chunk : chunk.subarray(done), { at });
          // Some browsers report a full disk by writing less, not by throwing.
          if (count === 0) throw new DOMException("wrote nothing", "QuotaExceededError");
          done += count;
          at += count;
        }
      }
      return;
    }
    case "close":
      open.get(request.file)?.close();
      open.delete(request.file);
      return;
    case "remove":
      open.get(request.file)?.close();
      open.delete(request.file);
      await (await getDirectory()).removeEntry(request.file);
      return;
  }
}

scope.onmessage = ({ data }) => {
  handle(data).then(
    () => scope.postMessage({ id: data.id }),
    (error: unknown) => {
      const { name = "Error", message = "" } = (error ?? {}) as Partial<Error>;
      scope.postMessage({ id: data.id, error: { name, message } } satisfies FailedReply);
    }
  );
};
