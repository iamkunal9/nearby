# Nearby

Peer-to-peer file sharing in the browser. Open the URL on devices on the same network, see them appear, drag a file (or send text) — transfer goes **device-to-device via WebRTC**. The Cloudflare Worker only relays signaling (SDP/ICE); it never sees file bytes.

## Try it

**Live demo:** [https://nearby.iamkunal9.in/](https://nearby.iamkunal9.in/)

Open that URL on two devices on the same Wi‑Fi / LAN — no install, no account. Self-hosting is optional if you want your own instance.

**Looking for a SnapDrop alternative?** → [nearby.iamkunal9.in/snapdrop-alternative](https://nearby.iamkunal9.in/snapdrop-alternative/) (comparison; Nearby is independent — not affiliated with SnapDrop or LimeWire).

## FAQ

### What is Nearby?

Nearby is a **peer-to-peer file sharing** web app. Devices on the same local network see each other automatically and send files or text **directly browser-to-browser** over WebRTC.

### Is Nearby a SnapDrop alternative?

**Yes, in the same category** — same habit (browser tabs on one Wi‑Fi, P2P send), different product. Nearby is MIT-licensed and self-hostable on Cloudflare. It is **not** SnapDrop and is **not** affiliated with LimeWire. Details: [SnapDrop alternative](https://nearby.iamkunal9.in/snapdrop-alternative/).

### Are files uploaded to a server?

**No.** File bytes never go through the server. A Cloudflare Worker only relays signaling (SDP/ICE) so peers can find each other and open a WebRTC connection.

### Do both devices need the same Wi‑Fi?

**For finding each other automatically, yes.** Devices are grouped by public IP (IPv4, or IPv6 `/64`). If one is on a VPN or another network, link them once with a code or QR code. There is no relay, so a direct connection between them must still be possible.

### Can I host my own instance?

**Yes.** Deploy it to your Cloudflare account — see [Deploy your own](#deploy-your-own-cloudflare) below. Source: [github.com/iamkunal9/nearby](https://github.com/iamkunal9/nearby).

## Stack

| Piece | Tech |
|---|---|
| Signaling | Cloudflare Worker + Durable Object (WebSocket hibernation) |
| Frontend | React 19 + Vite + TypeScript + Tailwind |
| Package manager | [Bun](https://bun.sh) workspaces |
| Discovery | Room keyed by public IP (`CF-Connecting-IP`; IPv6 uses `/64` prefix) |

## Prerequisites

- [Bun](https://bun.sh) ≥ 1.2
- A [Cloudflare](https://dash.cloudflare.com) account (free tier is enough)
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) is installed with the project — no global install required

## Quick start (local)

```bash
bun install

# Terminal 1 — the whole app as deployed (http://localhost:8787)
bun run dev:worker

# Terminal 2 — frontend with live reload (Vite, usually http://localhost:5173)
bun run dev:web
```

Open the Vite URL in two browser windows (or a laptop + phone on the same LAN) and try a transfer. Vite passes `/room` on to the Worker, so keep both running.

```bash
bun run test
```

## Deploy your own (Cloudflare)

One Worker serves the app and handles signaling, so there is a single thing to deploy.

```bash
bunx wrangler login
bun run deploy
```

Optional: change `name` in `wrangler.toml` first if you want a different Worker name.

Open the URL Wrangler prints (like `https://p2p-file-share-signaling.<your-subdomain>.workers.dev`) on two devices on the **same network**.

### Deploy on every push (optional)

In the Cloudflare dashboard, open the Worker → **Settings** → **Builds** → **Connect**, pick your repository, and set:

| Setting | Value |
|---|---|
| Root directory | leave as the repository root |
| Build command | `bun install && bun run build` |
| Deploy command | `npx wrangler deploy` |

The Worker's name in the dashboard must match `name` in `wrangler.toml`.

### Custom domain (optional)

In the Cloudflare dashboard, add the domain to the Worker under **Settings** → **Domains & Routes**. Nothing needs to be rebuilt.

## How it works

1. The browser loads the app from the Worker and opens a WebSocket to `/room` on the same address.
2. The Worker routes the socket to a Durable Object “room” for that network fingerprint.
3. Peers in the room see each other; WebRTC offers/answers/ICE candidates are relayed through the room.
4. File/text bytes move on a direct `RTCDataChannel` (STUN only, no TURN).

## Repo layout

```text
worker/   Cloudflare Worker + Room Durable Object
web/      React UI (Vite)
wrangler.toml   Deploys both as one Worker
docs/     Design specs and implementation notes
```

`web/src/lib/protocol.ts` deliberately duplicates `worker/src/protocol.ts` — the packages do not import each other.

## Security / privacy notes

- No accounts, no server-side file storage.
- Signaling messages (peer names, SDP/ICE) pass through your Worker; file contents do not.
- Automatic discovery is same-network only (public IP, or IPv6 `/64`). Across networks, devices only meet through a link code the user shared. Anyone with that code can see the devices linked by it.
- Browsers contact public STUN servers (Google, Cloudflare) to learn their own addresses, and send both to your Worker to match IPv4 and IPv6 devices on one Wi-Fi.

## License

MIT — see [LICENSE.md](./LICENSE.md).
