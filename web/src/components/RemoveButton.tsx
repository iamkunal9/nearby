import { useState } from "react";
import { dangerButton, iconButton } from "./buttons";
import { TrashIcon } from "./icons";

interface Props {
  name: string;
  /** Unsaved files are gone for good, so those take a second press. */
  unsaved: boolean;
  onRemove: () => void;
}

export function RemoveButton({ name, unsaved, onRemove }: Props) {
  const [confirming, setConfirming] = useState(false);
  return (
    <button
      type="button"
      aria-label={`${confirming ? "Really remove" : "Remove"} ${name}`}
      onClick={(event) => {
        if (!unsaved) onRemove();
        // The second half of a double click is not a second decision.
        else if (confirming && event.detail < 2) onRemove();
        else setConfirming(true);
      }}
      onBlur={() => setConfirming(false)}
      className={
        confirming
          ? `${dangerButton} shrink-0 !px-3 !text-[13px]`
          : iconButton
      }
    >
      {confirming ? "Remove unsaved?" : <TrashIcon className="w-5 h-5" />}
    </button>
  );
}
