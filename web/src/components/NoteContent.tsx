function isUrl(text: string): boolean {
  try {
    const url = new URL(text.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function NoteContent({ content, className = "" }: { content: string; className?: string }) {
  if (isUrl(content)) {
    return (
      <a
        href={content.trim()}
        target="_blank"
        rel="noopener noreferrer"
        className={`min-h-[44px] text-accent-strong text-[14px] break-all underline ${className}`}
      >
        {content}
      </a>
    );
  }
  return <p className={`text-ink text-[14px] break-words whitespace-pre-wrap ${className}`}>{content}</p>;
}
