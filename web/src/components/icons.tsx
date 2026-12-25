import type { DeviceType } from "../lib/protocol";

const DEVICE_PATHS: Record<DeviceType, string> = {
  phone: "M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2",
  tablet: "M5 3h14a1 1 0 011 1v16a1 1 0 01-1 1H5a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2",
  desktop: "M4 5h16a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zM12 16v4M8 20h8",
};

function Icon({ path, className }: { path: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
      <path d={path} stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DeviceIcon({ type, className }: { type: DeviceType; className?: string }) {
  return <Icon path={DEVICE_PATHS[type]} className={className} />;
}

export const CheckIcon = (props: { className?: string }) => <Icon path="M5 12.5l4.5 4.5L19 7" {...props} />;
export const PencilIcon = (props: { className?: string }) => <Icon path="M4 20l1-4L16.5 4.5l3 3L8 19l-4 1zM14 7l3 3" {...props} />;
export const FileIcon = (props: { className?: string }) => (
  <Icon path="M7 3h7l4 4v13a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1zM14 3v4h4" {...props} />
);
export const NoteIcon = (props: { className?: string }) => (
  <Icon path="M5 4h14a1 1 0 011 1v10a1 1 0 01-1 1h-8l-5 4v-4H5a1 1 0 01-1-1V5a1 1 0 011-1zM8 8h8M8 12h5" {...props} />
);
export const SaveIcon = (props: { className?: string }) => <Icon path="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" {...props} />;
export const SendIcon = (props: { className?: string }) => <Icon path="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 19.5h14" {...props} />;
export const TrashIcon = (props: { className?: string }) => (
  <Icon path="M5 7h14M10 7V4.5h4V7M7 7l.8 12a1 1 0 001 1h6.4a1 1 0 001-1L17 7M10.5 11v5M13.5 11v5" {...props} />
);
export const CloseIcon = (props: { className?: string }) => <Icon path="M7 7l10 10M17 7L7 17" {...props} />;
export const ChevronIcon = (props: { className?: string }) => <Icon path="M7 10l5 5 5-5" {...props} />;
export const PauseIcon = (props: { className?: string }) => <Icon path="M9.5 7v10M14.5 7v10" {...props} />;
export const AlertIcon = (props: { className?: string }) => <Icon path="M12 6v7M12 17.5v.01" {...props} />;
