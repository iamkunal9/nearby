import type { CSSProperties } from "react";
import { clearShare, type Point, type RadarLayout } from "../lib/radarLayout";
import type { Transfer } from "../lib/transferTypes";

const TRIP_SECONDS = 2;
const DOTS = 4;

/** Files on their way between "You" (the origin) and a device, in the direction they really go. */
export function TravellingFiles({ radar, point: device, transfer }: { radar: RadarLayout; point: Point; transfer: Transfer | undefined }) {
  // Up to the device, but never across its name.
  const share = clearShare(radar, device);
  const point = { x: device.x * share, y: device.y * share };
  if (transfer?.status === "reconnecting") {
    // The way is still known, but nothing moves along it.
    return (
      <>
        {[0.55, 0.68, 0.81].map((share, index) => (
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
      {Array.from({ length: DOTS }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          data-travelling={transfer.direction}
          className={`absolute w-[7px] h-[7px] -m-[3.5px] rounded-full bg-accent animate-travel motion-reduce:animate-none ${index > 0 ? "motion-reduce:hidden" : ""}`}
          style={{ ...path, animationDelay: `${(-index * TRIP_SECONDS) / DOTS}s` }}
        />
      ))}
    </>
  );
}
