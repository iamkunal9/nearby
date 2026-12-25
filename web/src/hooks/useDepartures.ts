import { useEffect, useRef, useState } from "react";

/** Keeps what just left `items` for a moment, so it can fade out where it was. */
export function useDepartures<T extends { id: string }>(items: T[], durationMs: number): T[] {
  const previous = useRef(items);
  const timers = useRef(new Set<number>());
  const [leaving, setLeaving] = useState<T[]>([]);

  useEffect(() => {
    const gone = previous.current.filter((old) => !items.some((item) => item.id === old.id));
    previous.current = items;
    if (gone.length === 0) return;
    setLeaving((current) => [...current, ...gone]);
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setLeaving((current) => current.filter((item) => !gone.includes(item)));
    }, durationMs);
    timers.current.add(timer);
  }, [items, durationMs]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => window.clearTimeout(timer));
  }, []);

  // One that came straight back is present again, not leaving.
  return leaving.filter((old) => !items.some((item) => item.id === old.id));
}
