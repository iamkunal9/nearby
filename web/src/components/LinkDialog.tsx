import { useState, type FormEvent } from "react";
import { encode } from "uqr";
import { createLinkCode, formatLinkCode, linkUrl, parseLinkCode } from "../lib/link";
import type { PeerInfo } from "../lib/protocol";
import { primaryButton, quietButton, secondaryButton } from "./buttons";
import { Dialog } from "./Dialog";

interface Props {
  /** The code in use, if any. */
  code: string | null;
  /** From a link that was opened. Joining makes this device visible, so it takes a yes. */
  invitation: string | null;
  linkedPeers: PeerInfo[];
  waiting?: string | null;
  onChange: (code: string | null) => void;
  onClose: () => void;
}

/** Brings devices together that don't find each other, such as one behind a VPN. */
export function LinkDialog({ code, invitation, linkedPeers, waiting, onChange, onClose }: Props) {
  if (invitation && invitation !== code) {
    return (
      <Dialog title="Link this device?" onDismiss={onClose} dismissOnBackdrop={false} waiting={waiting}>
        <div className="px-5 pb-5 flex flex-col gap-4">
          <p className="text-[14px] text-ink-soft">
            Devices with the code <span className="text-ink font-semibold">{formatLinkCode(invitation)}</span> will see this
            one, and can send it notes and offer it files. Only continue if you know who shared it.
            {code && " This replaces the link you have now."}
          </p>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={onClose} className={secondaryButton}>
              Cancel
            </button>
            <button type="button" onClick={() => onChange(invitation)} className={primaryButton}>
              Link device
            </button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={code ? "Linked devices" : "Link a device"} onDismiss={onClose} waiting={waiting}>
      {code ? (
        <Linked code={code} linkedPeers={linkedPeers} onUnlink={() => onChange(null)} onClose={onClose} />
      ) : (
        <Unlinked onChange={onChange} />
      )}
    </Dialog>
  );
}

function Unlinked({ onChange }: { onChange: (code: string) => void }) {
  const [value, setValue] = useState("");
  const [isInvalid, setIsInvalid] = useState(false);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const code = parseLinkCode(value);
    if (code) onChange(code);
    else setIsInvalid(true);
  }

  return (
    <div className="px-5 pb-5 flex flex-col gap-4">
      <p className="text-[14px] text-ink-soft">
        Devices on the same Wi‑Fi find each other by themselves. If one is on a VPN or another network, link them once with a
        code.
      </p>
      <button type="button" onClick={() => onChange(createLinkCode())} className={primaryButton}>
        Show a code
      </button>
      <form onSubmit={handleSubmit} className="flex flex-col gap-1.5">
        <label htmlFor="link-code" className="text-[13px] text-ink-soft">
          Or enter the code from your other device
        </label>
        <div className="flex gap-2">
          <input
            id="link-code"
            value={value}
            placeholder="ABCD-2345"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={isInvalid}
            aria-describedby={isInvalid ? "link-code-error" : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              setIsInvalid(false);
            }}
            className="min-w-0 flex-1 min-h-[44px] bg-canvas text-ink text-[16px] rounded-lg px-3 border border-edge outline-none focus:border-accent focus:[outline:2px_solid_var(--accent)]"
          />
          <button type="submit" disabled={!value.trim()} className={secondaryButton}>
            Link
          </button>
        </div>
        {isInvalid && (
          <p id="link-code-error" role="alert" className="text-[13px] text-alert">
            That isn't a complete code. It has 8 letters and numbers.
          </p>
        )}
      </form>
    </div>
  );
}

interface LinkedProps {
  code: string;
  linkedPeers: PeerInfo[];
  onUnlink: () => void;
  onClose: () => void;
}

function Linked({ code, linkedPeers, onUnlink, onClose }: LinkedProps) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const url = linkUrl(code);

  function handleCopy() {
    navigator.clipboard.writeText(url).then(
      () => setCopied(true),
      () => setCopied(false)
    );
  }

  return (
    <div className="px-5 pb-5 flex flex-col gap-4">
      <p role="status" className="text-[14px] text-ink break-words">
        {linkedPeers.length > 0
          ? `Here now: ${linkedPeers.map((peer) => peer.name).join(", ")}.`
          : "No linked device is here right now."}
      </p>
      <div className="flex flex-col items-center gap-2.5">
        <QrCode text={url} />
        <p className="text-[24px] font-semibold tracking-[0.08em] select-all">{formatLinkCode(code)}</p>
        <p className="text-[13px] text-ink-soft text-center">
          Scan this with the other device, or open Nearby there and enter the code. Both stay linked until you unlink them.
        </p>
      </div>
      <button type="button" onClick={handleCopy} className={secondaryButton}>
        {copied ? "Link copied" : "Copy link"}
      </button>
      {copied === false && (
        <p role="alert" className="text-[13px] text-alert">
          Couldn't copy the link. Enter the code instead.
        </p>
      )}
      <p className="text-[13px] text-ink-soft">
        Anyone with this code can see your linked devices, so only share it with people you trust.
      </p>
      <div className="flex gap-2 justify-between">
        <button type="button" onClick={onUnlink} className={quietButton}>
          Unlink this device
        </button>
        <button type="button" onClick={onClose} className={primaryButton}>
          Done
        </button>
      </div>
    </div>
  );
}

/** Always dark on white: many cameras can't read an inverted code. */
function QrCode({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 3 });
  const path = data
    .flatMap((row, y) => row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code with the link" className="w-[184px] h-[184px] rounded-lg" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
