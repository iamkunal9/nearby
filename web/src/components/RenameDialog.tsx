import { useState, type FormEvent } from "react";
import { cleanDeviceName, MAX_DEVICE_NAME_LENGTH } from "../lib/device";
import { primaryButton, secondaryButton } from "./buttons";
import { Dialog } from "./Dialog";

interface Props {
  name: string;
  waiting?: string | null;
  onRename: (name: string) => void;
  onClose: () => void;
}

export function RenameDialog({ name, waiting, onRename, onClose }: Props) {
  const [value, setValue] = useState(name);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!cleanDeviceName(value)) return;
    onRename(value);
    onClose();
  }

  return (
    <Dialog title="Name this device" onDismiss={onClose} waiting={waiting}>
      <form onSubmit={handleSubmit} className="px-5 pb-5 flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 text-[13px] text-ink-soft">
          Other devices will see this name
          <input
            data-autofocus
            value={value}
            maxLength={MAX_DEVICE_NAME_LENGTH}
            autoComplete="off"
            onFocus={(event) => event.target.select()}
            onChange={(event) => setValue(event.target.value)}
            className="min-h-[44px] bg-canvas text-ink text-[16px] sm:text-[14px] rounded-lg px-3 border border-edge outline-none focus:border-accent focus:[outline:2px_solid_var(--accent)]"
          />
        </label>
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="submit" disabled={!cleanDeviceName(value)} className={primaryButton}>
            Save name
          </button>
        </div>
      </form>
    </Dialog>
  );
}
