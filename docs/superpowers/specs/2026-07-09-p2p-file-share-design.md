# P2P File Sharing App (SnapDrop-style) — Design

## Goal

A browser-based, peer-to-peer file sharing tool inspired by SnapDrop's ideology: open a URL, see devices on your local network automatically, drag a file onto one, it transfers directly device-to-device. No accounts, no file uploads to a server, no install.

## Scope

- **Platform**: Web-only (any modern browser, desktop + mobile).
- **Network model**: Same-network auto-discovery only (like original SnapDrop) — devices on the same local network see each other automatically via the signaling server grouping them into a "room" by network fingerprint.
- **IPv4 and IPv6**: devices on one Wi-Fi can reach the server over different address families. Each device looks up both of its public addresses with STUN and also joins a room named after the pair. The server verifies the address of the connection and takes only the other family's on trust, so nobody can enter without being on one of the two networks. Not covered: a device with IPv4 only and one that connected over IPv6.
- **Linked devices**: when addresses have nothing in common (a VPN, a guest network, mobile data), the user can link devices with an 8-character code, typed, scanned or opened as a link. Devices with the code see each other on any network until unlinked. Opening a link asks first. There is no relay, so a transfer still needs a direct path.
- **Server role**: Signaling-only. The server introduces peers to each other (relays WebRTC handshake messages) and never sees file contents.
- **Deployment**: 100% Cloudflare, free tier — one Cloudflare Worker that serves the frontend as static assets and handles signaling with a Durable Object.

## Tech Stack

| Layer | Choice | Notes |
|---|---|---|
| Frontend framework | React 19 + Vite + TypeScript | Static build, served by the Worker as static assets |
| Styling | Tailwind CSS | Drop-zone / device-radar UI |
| State | Zustand | Peer list, transfer progress, connection state |
| P2P transfer | WebRTC (`RTCPeerConnection` + `RTCDataChannel`) | Direct browser-to-browser, DTLS-encrypted by default |
| NAT traversal | Public STUN servers (Google/Cloudflare) | No TURN — peers connect directly or not at all. Also tells a device its public addresses |
| Signaling server | Cloudflare Worker + Durable Object, TypeScript | Native `WebSocket` API + WebSocket Hibernation API (not Node's `ws` package — doesn't run in Workers runtime) |
| Room/peer grouping | Durable Object keyed by network fingerprint derived from client IP, by an IPv4+IPv6 pair, or by a link code | Recreates SnapDrop's "devices on your network" auto-discovery |
| File chunking | Native `ArrayBuffer` slicing over DataChannel, streamed to disk as it arrives (origin private file system, or a place the user picks), in memory only where a browser offers no storage | Handles large files without exhausting RAM |
| Tooling | Bun workspaces, Wrangler CLI | One `wrangler deploy` for Worker + frontend |
| Source control | Git + GitHub (`iamkunal9` account), new repo | Commits with no author name attribution beyond the repo owner — no co-author lines |

## Architecture

```
┌─────────────┐   WebSocket (signaling only)   ┌───────────────────────┐
│  Browser A   │◄──────────────────────────────►│ Cloudflare Worker +   │
│ (React app)  │                                 │ Durable Object (room) │
└──────┬───────┘                                 └───────────┬───────────┘
       │                                                      │
       │                                                      ▼
       │                                            ┌─────────────┐
       │                                            │  Browser B   │
       │                                            │ (React app)  │
       │                                            └──────┬───────┘
       │                                                    │
       └──────────────── Direct WebRTC DataChannel ─────────┘
              (file bytes, P2P, DTLS-encrypted, chunked/streamed)
```

**Flow:**
1. Browser loads the React app from the Worker, then opens a WebSocket to `/room` on the same address.
2. The Worker routes the connection to a Durable Object instance representing that network's "room" (fingerprint derived from client IP via Cloudflare's request headers).
3. The Durable Object tracks connected peers in that room and broadcasts the peer list to everyone in it (device radar UI).
4. User picks a peer → browser creates `RTCPeerConnection`, generates SDP offer, sends via the Durable Object to the target peer.
5. Target peer replies with SDP answer + both sides exchange ICE candidates, relayed via the Durable Object.
6. Once negotiated, a direct `RTCDataChannel` opens between the two browsers — the Durable Object is no longer involved for this pair.
7. Sender slices the file into chunks, streams them over the DataChannel respecting `bufferedAmount` backpressure; receiver first accepts or declines the batch, writes chunks to disk, checks the size and acknowledges it. The sender may only be a few MB ahead of what is written. Only then does the sender show it as delivered. Received files stay in an inbox until removed.
8. Signaling WebSocket stays alive via the Hibernation API so peers remain discoverable with no ongoing Cloudflare cost while idle.

## Error Handling

- **WebRTC connection failure** (no direct path found): show a clear "couldn't connect to this device" state; since this is same-network-only by design, this should be rare, but the UI won't hang indefinitely — a timeout surfaces the failure.
- **Signaling WebSocket drop**: auto-reconnect with backoff; peer list refreshes on reconnect.
- **Transfer interruption** (peer closes tab mid-transfer): the transfer pauses and continues from the last written byte for up to about two minutes while both pages stay open. If a page is gone, it fails visibly. A partial file is never offered as complete.
- **Backpressure**: sender pauses writing to the DataChannel when `bufferedAmount` exceeds a threshold, resumes on `bufferedamountlow`, preventing memory blowup on either side for large files.

## Testing / Verification Plan

- Manual verification is central here (this is a real-time, cross-browser networking feature — automated tests alone won't catch WebRTC quirks).
- Local dev: run Worker via `wrangler dev` + Vite dev server, open two browser tabs/windows (simulating two devices), verify discovery and transfer of a small file, a large file (multi-GB), and a rapid cancel mid-transfer.
- Deployed verification: after `wrangler deploy`, open the live Cloudflare URL on two real devices on the same network, repeat the above tests against the deployed environment — this is the final acceptance check before calling it done.

## Out of Scope (for this iteration)

- Automatic discovery across networks. Linked devices are always the user's choice.
- TURN relay fallback. Linked devices without a direct path between them fail with an explanation.
- Native/mobile app wrappers.
- Persistent history, accounts, or any server-side storage of files or metadata.

## Repo / Deployment Notes

- New GitHub repo created under `iamkunal9`, initialized via `git init` + `claude init` (CLAUDE.md project docs).
- Commits must not include any author attribution/co-author line beyond the repo owner.
- Cloudflare deployment uses the user's own Cloudflare account (one Worker with a Durable Object), deployed via `wrangler deploy`, and the live deployment is the final test target.
