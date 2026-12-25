// The control protocol spoken over the data channel. Control messages are JSON
// strings; file bytes are binary messages prefixed with a 4-byte stream id, so
// a chunk can never be credited to the wrong file. Everything here comes from
// another device and is treated as hostile until parseControl has checked it.

export const WIRE_VERSION = 2;
/** Every browser accepts messages of this size; larger ones are not portable. */
export const MAX_MESSAGE_SIZE = 65_536;
export const STREAM_HEADER_BYTES = 4;
export const CHUNK_SIZE = MAX_MESSAGE_SIZE - 1024;

export const MAX_FILES_PER_BATCH = 2000;
/** Keeps an offer message under MAX_MESSAGE_SIZE even with fully escaped names. */
export const FILES_PER_OFFER_MESSAGE = 20;
export const MAX_NAME_LENGTH = 200;
const MAX_MIME_LENGTH = 127;

/** Limit on a note, in UTF-8 bytes. */
export const MAX_TEXT_BYTES = 1_048_576;
/** In UTF-16 units; JSON may escape each to six bytes. */
export const TEXT_CHUNK_LENGTH = 8192;

/** Keeps an accept message well under MAX_MESSAGE_SIZE. */
export const FILES_PER_ACCEPT_MESSAGE = 400;

export interface OfferedFile {
  /** Chosen by the sender, stable across reconnects and retries. Means nothing beyond this peer. */
  id: string;
  /** Goes up when the user tries again, which may reopen a file that had already ended. */
  attempt: number;
  name: string;
  size: number;
  mime: string;
}

const CANCEL_REASONS = [
  "user",
  "declined",
  "no-answer",
  "unreadable",
  "integrity",
  "no-space",
  "storage-error",
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** `offset` is how much of the file the receiver has safely stored; `done` that it needs nothing more. */
export interface AcceptedFile {
  id: string;
  offset: number;
  done: boolean;
}

export type ControlMessage =
  // Always first on a new channel, in both directions. `page` changes when the
  // page is reloaded: a transfer begun with another page cannot be resumed.
  | { t: "hello"; page: string }
  // After hello: the one batch the sender will carry on with. Anything else it
  // offered on an earlier channel is over.
  | { t: "resume"; batch: string | null }
  // Repeated after a reconnect.
  | { t: "offer"; batch: string; files: OfferedFile[]; more: boolean }
  // Covers the listed files only; the rest of the batch may still be undecided.
  | { t: "accept"; batch: string; files: AcceptedFile[] }
  | { t: "decline"; batch: string }
  | { t: "start"; batch: string; file: string; stream: number; offset: number }
  | { t: "end"; stream: number }
  // Counts bytes that are stored, not merely received: it opens the sender's window.
  | { t: "progress"; stream: number; bytes: number }
  | { t: "ack"; stream: number }
  // `side` says who cancels: the "sender" of the batch or its "receiver".
  | { t: "cancel"; side: "sender" | "receiver"; batch: string; file: string; reason: CancelReason }
  // Confirms a sender's cancel, which is repeated on the next channel otherwise.
  | { t: "cancelled"; file: string }
  // The page is going away for good.
  | { t: "bye" }
  | { t: "text"; id: number; seq: number; data: string; last: boolean }
  | { t: "text-ack"; id: number };

export function encodeControl(message: ControlMessage): string {
  return JSON.stringify({ v: WIRE_VERSION, ...message });
}

/** The protocol version of a message, null when it is not one of ours at all. */
export function versionOf(raw: string): number | null {
  const version = parseObject(raw)?.v;
  return typeof version === "number" ? version : null;
}

function parseObject(raw: string): Record<string, unknown> | null {
  if (raw.length > MAX_MESSAGE_SIZE) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseControl(raw: string): ControlMessage | null {
  const m = parseObject(raw);
  if (m?.v !== WIRE_VERSION) return null;

  switch (m.t) {
    case "hello":
      return isKey(m.page) ? { t: "hello", page: m.page } : null;
    case "resume":
      return m.batch === null || isKey(m.batch) ? { t: "resume", batch: m.batch } : null;
    case "bye":
      return { t: "bye" };
    case "offer": {
      if (!isKey(m.batch) || !Array.isArray(m.files) || typeof m.more !== "boolean") return null;
      if (m.files.length === 0 || m.files.length > MAX_FILES_PER_BATCH) return null;
      const files: OfferedFile[] = [];
      for (const entry of m.files as unknown[]) {
        const file = parseOfferedFile(entry);
        if (!file) return null;
        files.push(file);
      }
      return { t: "offer", batch: m.batch, files, more: m.more };
    }
    case "accept": {
      if (!isKey(m.batch) || !Array.isArray(m.files) || m.files.length > MAX_FILES_PER_BATCH) return null;
      const files: AcceptedFile[] = [];
      for (const entry of m.files as unknown[]) {
        if (typeof entry !== "object" || entry === null) return null;
        const { id, offset, done } = entry as Record<string, unknown>;
        if (!isKey(id) || !isSize(offset) || typeof done !== "boolean") return null;
        files.push({ id, offset, done });
      }
      return { t: "accept", batch: m.batch, files };
    }
    case "decline":
      return isKey(m.batch) ? { t: "decline", batch: m.batch } : null;
    case "start":
      return isKey(m.batch) && isKey(m.file) && isId(m.stream) && isSize(m.offset)
        ? { t: "start", batch: m.batch, file: m.file, stream: m.stream, offset: m.offset }
        : null;
    case "end":
    case "ack":
      return isId(m.stream) ? { t: m.t, stream: m.stream } : null;
    case "progress":
      return isId(m.stream) && isSize(m.bytes) ? { t: "progress", stream: m.stream, bytes: m.bytes } : null;
    case "cancel": {
      const reason = CANCEL_REASONS.find((known) => known === m.reason);
      if (!reason || !isKey(m.batch) || !isKey(m.file)) return null;
      if (m.side !== "sender" && m.side !== "receiver") return null;
      return { t: "cancel", side: m.side, batch: m.batch, file: m.file, reason };
    }
    case "cancelled":
      return isKey(m.file) ? { t: "cancelled", file: m.file } : null;
    case "text":
      return isId(m.id) && isId(m.seq) && typeof m.data === "string" && typeof m.last === "boolean"
        ? { t: "text", id: m.id, seq: m.seq, data: m.data, last: m.last }
        : null;
    case "text-ack":
      return isId(m.id) ? { t: "text-ack", id: m.id } : null;
    default:
      return null;
  }
}

function parseOfferedFile(entry: unknown): OfferedFile | null {
  if (typeof entry !== "object" || entry === null) return null;
  const { id, attempt, name, size, mime } = entry as Record<string, unknown>;
  if (!isKey(id) || !isId(attempt) || typeof name !== "string" || !isSize(size) || typeof mime !== "string") return null;
  return { id, attempt, name: sanitizeFileName(name), size, mime: sanitizeMimeType(mime) };
}

function isId(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 0xffffffff;
}

function isKey(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{1,64}$/.test(value);
}

function isSize(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** Drops path parts, control characters and bidi overrides that disguise an extension. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const clean = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .replace(/[. ]+$/, "");
  if (clean === "") return "file";
  if (clean.length <= MAX_NAME_LENGTH) return clean;

  const dot = clean.lastIndexOf(".");
  const extension = dot > 0 && clean.length - dot <= 20 ? clean.slice(dot) : "";
  // A cut through a surrogate pair would leave half a character behind.
  const stem = clean.slice(0, MAX_NAME_LENGTH - extension.length).replace(/[\ud800-\udbff]$/, "");
  return stem + extension;
}

export function sanitizeMimeType(mime: string): string {
  return mime.length <= MAX_MIME_LENGTH && /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : "";
}

export function encodeChunk(stream: number, bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(STREAM_HEADER_BYTES + bytes.byteLength);
  new DataView(buffer).setUint32(0, stream);
  new Uint8Array(buffer).set(bytes, STREAM_HEADER_BYTES);
  return buffer;
}

export function decodeChunk(buffer: ArrayBuffer): { stream: number; bytes: Uint8Array<ArrayBuffer> } | null {
  if (buffer.byteLength <= STREAM_HEADER_BYTES) return null;
  return { stream: new DataView(buffer).getUint32(0), bytes: new Uint8Array(buffer, STREAM_HEADER_BYTES) };
}
