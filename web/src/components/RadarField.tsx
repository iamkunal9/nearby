import type { CSSProperties, ReactNode } from "react";

interface Props {
  name: string;
  you: number;
  /** How far the light and the pulses reach. */
  reach: number;
  /** Distance of the centre from the top of the surrounding box. */
  top: number;
  /** Not searching: offline. */
  still: boolean;
  /** Drawn between the light and "you", so files come out from under it. */
  children?: ReactNode;
}

/** This device, and the pulses that go looking for others. */
export function RadarField({ name, you, reach, top, still, children }: Props) {
  return (
    <div className="absolute left-1/2 w-0 h-0 select-none" style={{ top }}>
      <div
        aria-hidden="true"
        className="absolute rounded-full pointer-events-none"
        style={{ inset: -reach * 1.4, background: "radial-gradient(closest-side, var(--canvas-raised), transparent 88%)" }}
      />
      {!still &&
        [0, 1.3, 2.6].map((delay) => (
          <span
            key={delay}
            aria-hidden="true"
            className="absolute rounded-full border border-accent opacity-0 animate-scanpulse motion-reduce:animate-none pointer-events-none"
            style={{ inset: -you / 2, animationDelay: `${delay}s`, "--reach": reach / (you / 2) } as CSSProperties}
          />
        ))}
      {children}
      <div className="absolute rounded-full bg-canvas-raised" style={{ inset: -you / 2 }}>
        <span
          aria-hidden="true"
          className={`w-full h-full rounded-full flex items-center justify-center font-serif bg-accent-wash text-accent-strong border-[1.5px] ${still ? "border-edge" : "border-accent"}`}
          style={{ fontSize: Math.round(you * 0.36) }}
        >
          {Array.from(name)[0]}
        </span>
      </div>
      <p
        className="absolute left-0 -translate-x-1/2 text-[10.5px] leading-none tracking-[0.1em] uppercase text-ink-faint"
        style={{ top: you / 2 + 9 }}
      >
        You
      </p>
    </div>
  );
}
