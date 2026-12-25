import type { CSSProperties } from "react";
import type { Point } from "../lib/radarLayout";
import type { Transfer } from "../lib/transferTypes";

const TRIP_SECONDS = 2;

/** Files on their way between "You" (the origin) and a device, in the direction they really go. */
export function TravellingFiles({ point, transfer }: { point: Point; transfer: Transfer | undefined }) {
  if (transfer?.status === "reconnecting") {
    // The way is still known, but nothing moves along it.
    return (
      <>
        {[0.42, 0.52, 0.62].map((share, index) => (
          <span
            key={share}
            aria-hidden="true"
            className="absolute w-1.5 h-1.5 -m-[3px] rounded-full bg-edge animate-searching motion-reduce:animate-none"
            style={{ left: point.x * share, top: point.y * share, animationDelay: `${index * 0.2}s` }}
          />
        ))}
      </>
    );
  }
  if (transfer?.status !== "transferring") return null;

  const start = transfer.direction === "send" ? { x: 0, y: 0 } : point;
  const end = transfer.direction === "send" ? point : { x: 0, y: 0 };
  const path = {
    "--start-x": `${start.x}px`,
    "--start-y": `${start.y}px`,
    "--end-x": `${end.x}px`,
    "--end-y": `${end.y}px`,
    // Where it rests when motion is reduced.
    transform: `translate(${point.x / 2}px, ${point.y / 2}px)`,
  } as CSSProperties;

  return (
    <>
      {[0, TRIP_SECONDS / 2].map((delay) => (
        <span
          key={delay}
          aria-hidden="true"
          data-travelling={transfer.direction}
          className={`absolute w-4 h-5 -ml-2 -mt-2.5 rounded-[4px] bg-accent-fill animate-travel motion-reduce:animate-none ${delay > 0 ? "motion-reduce:hidden" : ""}`}
          style={{ ...path, animationDelay: `${-delay}s` }}
        >
          <span className="absolute left-1 right-1 top-[6px] h-[1.5px] bg-on-accent opacity-80" />
          <span className="absolute left-1 right-1 top-[10px] h-[1.5px] bg-on-accent opacity-80" />
        </span>
      ))}
    </>
  );
}
