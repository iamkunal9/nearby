# Nearby

Send files and notes straight between your devices, in the browser. No app, no account, and nothing is uploaded.

**Try it:** [nearby.iamkunal9.in](https://nearby.iamkunal9.in/). Open it on two devices on the same Wi-Fi and they find each other.

![Nearby on a computer, with a phone nearby](web/public/og.png)

## Features

- **Direct transfers.** Files go from browser to browser over encrypted WebRTC. The server only helps devices connect.
- **Large files.** Received files are written to disk as they arrive, so free space is the main limit. Tested with 3.1 GB in Chromium, Firefox and WebKit on a Mac.
- **Survives dropped connections.** A transfer continues where it stopped, as long as both pages stay open.
- **Works across VPNs and networks.** Devices that can't find each other can be linked with a code, QR code or link.
- **Asks first.** Files are only sent once the receiver accepts, and only shown as delivered once they have fully arrived.
- **Save where you want.** Pick a file or folder up front in Chrome and Edge on a computer, or save everything at once.
- **Easy to self-host.** One Cloudflare Worker, within the free plan.

More detail: [how it works](https://nearby.iamkunal9.in/how-it-works/) and [Nearby compared with Snapdrop and PairDrop](https://nearby.iamkunal9.in/snapdrop-alternative/).

## FAQ

### Are files uploaded to a server?

No. The Cloudflare Worker only relays the messages two browsers need to connect. It never sees files or notes.

### Do both devices need the same Wi-Fi?

To find each other automatically, yes. If one is on a VPN, a guest network or mobile data, link them once with a code. There is no relay, so a direct connection between them must still be possible, and some networks and VPNs block that.

### Can I lock my phone during a transfer?

No. Keep the page open and the screen on, because phones pause pages in the background.

### Is Nearby a Snapdrop alternative?

Yes. It does the same job, but it is a separate project and not affiliated with Snapdrop, LimeWire or PairDrop.

## Stack

| Piece | Tech |
|---|---|
| Signaling | Cloudflare Worker + Durable Object (WebSocket hibernation) |
| Frontend | React 19 + Vite + TypeScript + Tailwind |
| Package manager | [Bun](https://bun.sh) workspaces |
| Discovery | Rooms by public IP (IPv6 uses the `/64` prefix), by IPv4 and IPv6 pair, or by link code |

## Prerequisites

- [Bun](https://bun.sh) ≥ 1.4
- A [Cloudflare](https://dash.cloudflare.com) account (free tier is enough)
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) is installed with the project, no global install required

## Quick start (local)

```bash
bun install

# Terminal 1: the whole app as deployed (http://localhost:8787)
bun run dev:worker

# Terminal 2: frontend with live reload (Vite, usually http://localhost:5173)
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

Open the URL Wrangler prints (like `https://nearby.<your-subdomain>.workers.dev`) on two devices on the **same network**.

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

`web/src/lib/protocol.ts` deliberately duplicates `worker/src/protocol.ts`, because the packages do not import each other.

## Security / privacy notes

- No accounts, no server-side file storage.
- Signaling messages (peer names, SDP/ICE) pass through your Worker; file contents do not.
- Automatic discovery is same-network only (public IP, or IPv6 `/64`). Across networks, devices only meet through a link code the user shared. Anyone with that code can see the devices linked by it.
- Browsers contact public STUN servers (Google, Cloudflare) to learn their own addresses, and send both to your Worker to match IPv4 and IPv6 devices on one Wi-Fi.
- `web/public/analytics.js` counts visits with Cloudflare Web Analytics on nearby.iamkunal9.in only. Your own copy reports nothing.

## License

MIT, see [LICENSE.md](./LICENSE.md).
