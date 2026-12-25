import { useEffect, useRef, useState } from "react";
import type { PeerInfo } from "../lib/protocol";
import { primaryButton, secondaryButton } from "./buttons";
import { Dialog } from "./Dialog";

const MAX_NOTE_BYTES = 1024 * 1024;

interface Props {
  peer: PeerInfo;
  draft: string;
  offline: boolean;
  /** On-screen keyboards have no Shift+Enter, so there Enter means a new line. */
  enterSends: boolean;
  waiting?: string | null;
  onDraftChange: (text: string) => void;
  /** Resolves with what went wrong, or null once the note was delivered. */
  onSend: (text: string) => Promise<string | null>;
  onClose: () => void;
}

export function NoteDialog({ peer, draft, offline, enterSends, waiting, onDraftChange, onSend, onClose }: Props) {
  const [text, setText] = useState(draft);
  const [state, setState] = useState<"editing" | "sending" | "failed">("editing");
  const [failure, setFailure] = useState("");
  const sendingRef = useRef(false);

  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const tooLong = text.length > MAX_NOTE_BYTES / 4 && new TextEncoder().encode(text).length > MAX_NOTE_BYTES;
  const canSend = text.trim().length > 0 && !tooLong && !offline && state !== "sending";

  async function handleSend() {
    if (!canSend || sendingRef.current) return;
    sendingRef.current = true;
    setState("sending");
    const problem = await onSend(text);
    sendingRef.current = false;
    // Closed meanwhile: by now onClose would close some other dialog.
    if (!mountedRef.current) return;
    if (problem === null) return onClose();
    setFailure(problem);
    setState("failed");
  }

  let message = "";
  if (offline) message = "You're offline. Your note is kept here until you're reconnected.";
  else if (tooLong) message = "This note is over the 1 MB limit. Shorten it, or send it as a file.";
  else if (state === "sending") message = `Sending to ${peer.name}…`;
  else if (state === "failed") message = `Not delivered. ${failure}`;
  const isProblem = offline || tooLong || state === "failed";

  return (
    <Dialog title={`Send a note to ${peer.name}`} onDismiss={onClose} waiting={waiting}>
      <div className="px-5 pb-5 flex flex-col gap-3 min-h-0">
        <textarea
          data-autofocus
          aria-label="Note"
          value={text}
          readOnly={state === "sending"}
          rows={4}
          onChange={(event) => {
            setText(event.target.value);
            onDraftChange(event.target.value);
            if (state === "failed") setState("editing");
          }}
          onKeyDown={(event) => {
            if (!enterSends || event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void handleSend();
          }}
          placeholder="Say something…"
          className="bg-canvas text-ink placeholder:text-ink-faint text-[16px] sm:text-[14px] rounded-lg p-3 resize-none border border-edge outline-none focus:border-accent focus:[outline:2px_solid_var(--accent)]"
        />
        <p role="status" className={`text-[13px] empty:hidden ${isProblem ? "text-alert" : "text-ink-soft"}`}>
          {message}
        </p>
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className={secondaryButton}>
            Close
          </button>
          <button type="button" onClick={() => void handleSend()} disabled={!canSend} className={primaryButton}>
            {state === "sending" ? "Sending…" : state === "failed" ? "Try again" : "Send note"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
