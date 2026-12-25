import type { ReactNode } from "react";

interface Props {
  /** Nothing with text on it comes closer to the centre than this. */
  radius: number;
  you: number;
  /** Distance of the centre from the top of the surrounding box. */
  top: number;
  /** Not searching: offline. */
  still: boolean;
  /** Drawn between the field and "You", so files come out from under it. */
  children?: ReactNode;
}

/** The middle of the radar: this device, and the pulses that go looking for others. */
export function RadarField({ radius, you, top, still, children }: Props) {
  return (
    <div className="absolute left-1/2 w-0 h-0 select-none" style={{ top }}>
      <div aria-hidden="true" className="absolute rounded-full" style={{ inset: -radius }}>
        <div className="absolute inset-0 rounded-full bg-canvas-raised opacity-60 border border-canvas-deep" />
        {!still &&
          [0, 1.4, 2.8].map((delay) => (
            <span
              key={delay}
              className="absolute inset-0 rounded-full border border-accent opacity-0 animate-scanpulse motion-reduce:animate-none pointer-events-none"
              style={{ animationDelay: `${delay}s` }}
            />
          ))}
      </div>
      {children}
      <div
        className="absolute rounded-full flex items-center justify-center font-serif bg-canvas-raised"
        style={{ width: you, height: you, left: -you / 2, top: -you / 2 }}
      >
        <span
          className={`w-full h-full rounded-full flex items-center justify-center bg-accent-wash text-accent-strong border-[1.5px] ${still ? "border-edge" : "border-accent"}`}
          style={{ fontSize: Math.max(14, Math.round(you * 0.3)) }}
        >
          You
        </span>
      </div>
    </div>
  );
}
