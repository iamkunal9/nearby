import { describe, expect, it } from "vitest";
import {
  decodeChunk,
  encodeChunk,
  encodeControl,
  FILES_PER_ACCEPT_MESSAGE,
  FILES_PER_OFFER_MESSAGE,
  MAX_MESSAGE_SIZE,
  MAX_NAME_LENGTH,
  parseControl,
  sanitizeFileName,
  sanitizeMimeType,
  TEXT_CHUNK_LENGTH,
  versionOf,
} from "../src/lib/wire";

describe("wire format", () => {
  it("round-trips a control message and drops unknown fields", () => {
    const raw = encodeControl({ t: "start", batch: "b", file: "f", stream: 3, offset: 4 });
    const message = { t: "start", batch: "b", file: "f", stream: 3, offset: 4 };
    expect(parseControl(raw)).toEqual(message);
    expect(parseControl(raw.replace("}", ',"extra":1}'))).toEqual(message);
  });

  it.each([
    "not json",
    "null",
    "3",
    '{"v":1,"t":"decline","batch":"b"}',
    '{"v":2,"t":"decline","batch":1}',
    '{"v":2,"t":"decline","batch":""}',
    '{"v":2,"t":"decline","batch":"../b"}',
    `{"v":2,"t":"decline","batch":"${"b".repeat(65)}"}`,
    '{"v":2,"t":"accept","batch":"b","files":[{"id":"f","offset":-1,"done":false}]}',
    '{"v":2,"t":"accept","batch":"b","files":[{"id":"f","offset":1.5,"done":false}]}',
    '{"v":2,"t":"cancel","side":"sender","batch":"b","file":"f","reason":"<b>"}',
    '{"v":2,"t":"cancel","batch":"b","file":"f","reason":"user"}',
    '{"v":2,"t":"offer","batch":"b","more":false,"files":[null]}',
    '{"v":2,"t":"offer","batch":"b","more":false,"files":[{"name":"x","size":1,"mime":"","attempt":0}]}',
    '{"v":2,"t":"__proto__"}',
  ])("rejects %s", (raw) => {
    expect(parseControl(raw)).toBeNull();
  });

  it("keeps the worst-case text chunk under the message limit", () => {
    const raw = encodeControl({ t: "text", id: 1, seq: 1, data: "\u0000".repeat(TEXT_CHUNK_LENGTH), last: true });
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThan(MAX_MESSAGE_SIZE);
  });

  it("keeps the worst-case offer and accept under the message limit", () => {
    const id = "x".repeat(64);
    const files = Array.from({ length: FILES_PER_OFFER_MESSAGE }, () => ({
      id,
      attempt: 1000,
      name: "\u4e16".repeat(MAX_NAME_LENGTH),
      size: Number.MAX_SAFE_INTEGER,
      mime: "x/" + "y".repeat(120),
    }));
    const accepted = Array.from({ length: FILES_PER_ACCEPT_MESSAGE }, () => ({
      id: id.slice(32),
      offset: Number.MAX_SAFE_INTEGER,
      done: false,
    }));
    for (const raw of [
      encodeControl({ t: "offer", batch: id, files, more: true }),
      encodeControl({ t: "accept", batch: id, files: accepted }),
    ]) {
      expect(parseControl(raw)).not.toBeNull();
      expect(new TextEncoder().encode(raw).byteLength).toBeLessThan(MAX_MESSAGE_SIZE);
    }
  });

  it("tells another version from noise", () => {
    expect(versionOf('{"v":1,"t":"offer"}')).toBe(1);
    expect(versionOf('{"t":"offer"}')).toBeNull();
    expect(versionOf("pong")).toBeNull();
  });

  it("prefixes chunks with their stream", () => {
    const decoded = decodeChunk(encodeChunk(0xfffffffe, new Uint8Array([1, 2, 3])));
    expect(decoded?.stream).toBe(0xfffffffe);
    expect([...decoded!.bytes]).toEqual([1, 2, 3]);
    expect(decodeChunk(new ArrayBuffer(3))).toBeNull();
  });
});

describe("names and types from the peer", () => {
  it.each([
    ["photo.jpg", "photo.jpg"],
    ["../../etc/passwd", "passwd"],
    ["C:\\temp\\a.txt", "a.txt"],
    ["..", "file"],
    ["", "file"],
    [".gitignore", ".gitignore"],
    ["invoice\u202egpj.exe", "invoicegpj.exe"],
    ["a\u0000b\n.txt", "ab.txt"],
    ["trailing. . ", "trailing"],
  ])("cleans %j to %j", (name, clean) => {
    expect(sanitizeFileName(name)).toBe(clean);
  });

  it("shortens long names but keeps the extension", () => {
    const name = sanitizeFileName("\u{1f600}".repeat(500) + ".jpeg");
    expect(name.length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
    expect(name.endsWith("\u{1f600}.jpeg")).toBe(true);
  });

  it("keeps only plain MIME types", () => {
    expect(sanitizeMimeType("image/svg+xml")).toBe("image/svg+xml");
    expect(sanitizeMimeType("text/html; charset=x")).toBe("");
  });
});
