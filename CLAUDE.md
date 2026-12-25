# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

SnapDrop-style peer-to-peer file sharing web app, Cloudflare-native. Devices on the same local network (grouped by public IP) auto-discover each other and transfer files directly browser-to-browser via WebRTC. The server only relays signaling (SDP/ICE) messages — it never sees file bytes. Design spec: `docs/superpowers/specs/2026-07-09-p2p-file-share-design.md`. Implementation plan: `docs/superpowers/plans/2026-07-09-p2p-file-share.md`.

## Structure

Bun workspace with two independent packages — they do not import from each other, but ship together as one Cloudflare Worker (`wrangler.toml` at the repo root). It serves `web/dist` as static assets and handles `/room`:

- `worker/` — Cloudflare Worker + Durable Object signaling server (TypeScript). `worker/src/index.ts` routes requests to the `Room` Durable Object (`worker/src/room.ts`) named by `roomNameFor`: the verified `CF-Connecting-IP`, both address families together, or a link code. Message types are defined in `worker/src/protocol.ts`.
- `web/` — React 19 + Vite + TypeScript + Tailwind frontend. `web/src/lib/protocol.ts` hand-duplicates the worker's message types (deliberate — no cross-package import). Core logic lives in `web/src/lib/rooms.ts` (merges the rooms a device is in: its network, its IPv4+IPv6 pair, its link code), `signaling.ts` (one WebSocket) and `web/src/lib/transfers.ts` (per-peer queue, accept/decline, acks, timeouts, resume; public API in `transferTypes.ts`), on top of `webrtc.ts` (one `RTCPeerConnection` attempt), `storage.ts`/`storageWorker.ts`/`fileSink.ts` (received bytes to disk) and `wire.ts` (data-channel message format). `web/src/hooks/useNearby.ts` connects them to the store. A peer id is the SHA-256 of a private token, checked by the worker. State is in `web/src/store/useStore.ts` (Zustand).

## Commands

Run from the repo root unless noted:

- `bun run dev:worker` — builds the frontend, then runs the whole app as deployed (`wrangler dev`, port 8787)
- `bun run dev:web` — frontend with live reload (`vite`, `web/`); needs `dev:worker` running, and proxies `/room` to it
- `bun run test` — both packages' Vitest suites (`bun test` alone is Bun's built-in runner — avoid it here)
- `bun run deploy` — build and deploy everything to Cloudflare
- Per-package: `cd worker && bun run test` / `cd web && bun run test`

## Testing gotcha (Windows)

`worker/vitest.config.ts` uses `miniflare: { unsafeEphemeralDurableObjects: true }` instead of on-disk SQLite-backed Durable Object storage. This works around a Windows-specific bug in `@cloudflare/vitest-pool-workers` (SQLite file teardown fails with `EBUSY`, or open fails with `SQLITE_CANTOPEN`) — persistent DO storage tests may need to run on Linux/macOS/CI instead of locally on Windows.

## Conventions

- Git commits: author only as the repo owner — no `Co-Authored-By` trailers or other attribution.
- Automatic discovery is same-network-only by design. Across networks, devices only meet through a link code the user shared. Do not widen this or add a TURN relay without updating the design spec first.
- Never commit env files or tokens. The app needs no configuration: it connects to `/room` on its own address.
