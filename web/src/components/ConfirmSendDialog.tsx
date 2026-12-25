import type { PeerInfo } from "../lib/protocol";
import { formatBytes } from "../lib/transferStatus";
import { primaryButton, secondaryButton } from "./buttons";
import { Dialog } from "./Dialog";

interface Props {
  peer: PeerInfo;
  files: File[];
  waiting?: string | null;
  onSend: () => void;
  onClose: () => void;
}

/** For files pasted or dropped without pointing at a device. */
export function ConfirmSendDialog({ peer, files, waiting, onSend, onClose }: Props) {
  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  const what = files.length === 1 ? files[0].name : `${files.length} files`;
  return (
    <Dialog title={`Send to ${peer.name}?`} onDismiss={onClose} waiting={waiting}>
      <div className="px-5 pb-5 flex flex-col gap-4">
        <p className="text-[14px] break-all">
          {what} <span className="text-ink-soft">({formatBytes(totalSize)})</span>
        </p>
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="button" data-autofocus onClick={onSend} className={primaryButton}>
            Send
          </button>
        </div>
      </div>
    </Dialog>
  );
}
