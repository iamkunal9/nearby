import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useDepartures } from "../hooks/useDepartures";
import type { DeviceType, PeerInfo } from "../lib/protocol";
import { assignSlots, isLabelAbove, slotPoint, TOP_SLOTS, type Point, type RadarLayout } from "../lib/radarLayout";
import type { Transfer } from "../lib/transferTypes";
import { DeviceIcon } from "./icons";
import { peerActivity, PeerButton } from "./PeerButton";
import { PeerMenu } from "./PeerMenu";
import { RadarField } from "./RadarField";
import { TravellingFiles } from "./TravellingFiles";

const LEAVE_MS = 280;
const HINT_GAP = 16;
const HINT_ROOM = 84;

interface Props {
  myDeviceType: DeviceType;
  peers: PeerInfo[];
  /** Null when there are too many devices for the ring. */
  radar: RadarLayout | null;
  transfers: Transfer[];
  offline: boolean;
  /** Files are being dragged over the window and could be dropped on a device. */
  isDropping: boolean;
  /** A dialog has taken over; an open menu would be left behind it. */
  suspended: boolean;
  /** Instructions, shown in the ring while its lower half is free. */
  hint: ReactNode;
  onSendFiles: (peer: PeerInfo, files: File[]) => void;
  onDropFiles: (peer: PeerInfo, data: DataTransfer) => void;
  onNote: (peer: PeerInfo) => void;
  onBlocked: () => void;
}

/** Puts the middle of the bubble, not of bubble and label together, on the point. */
function placement(point: Point, radar: RadarLayout): CSSProperties {
  const left = point.x - radar.labelWidth / 2;
  const half = radar.bubble / 2;
  const top = isLabelAbove(point) ? `calc(${point.y + half}px - 100%)` : `${point.y - half}px`;
  return { top: radar.above, transform: `translate(${left}px, ${top})` };
}

/** Devices come in from outside the ring, and leave the same way. */
function outward(point: Point, radius: number): CSSProperties {
  const reach = 28 / radius;
  return { "--from-x": `${point.x * reach}px`, "--from-y": `${point.y * reach}px` } as CSSProperties;
}

export function PeerArea({
  myDeviceType,
  peers,
  radar,
  transfers,
  offline,
  isDropping,
  suspended,
  hint,
  onSendFiles,
  onDropFiles,
  onNote,
  onBlocked,
}: Props) {
  const slotsRef = useRef<Map<string, number>>(new Map());
  const slots = assignSlots(slotsRef.current, peers.map((peer) => peer.id), Math.max(radar?.capacity ?? 0, peers.length));
  slotsRef.current = slots;

  const lastPoints = useRef(new Map<string, Point>());
  const departed = useDepartures(peers, LEAVE_MS);

  const inputRef = useRef<HTMLInputElement>(null);
  const pickingFor = useRef<PeerInfo | null>(null);
  const [menu, setMenu] = useState<{ peerId: string; anchor: HTMLElement } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const menuPeer = menu && !offline ? peers.find((peer) => peer.id === menu.peerId) : undefined;

  useEffect(() => {
    if (suspended || offline) setMenu(null);
  }, [suspended, offline]);

  function handleSendFiles(peer: PeerInfo) {
    menu?.anchor.focus();
    closeMenu();
    pickingFor.current = peer;
    inputRef.current?.click();
  }

  function handleNote(peer: PeerInfo, anchor: HTMLElement) {
    // The dialog hands focus back to whatever held it, so make that the device.
    anchor.focus({ preventScroll: true });
    closeMenu();
    if (offline) onBlocked();
    else onNote(peer);
  }

  function renderPeer(peer: PeerInfo, labelAbove = false) {
    return (
      <PeerButton
        peer={peer}
        transfers={transfers.filter((t) => t.peerId === peer.id)}
        radar={radar}
        labelAbove={labelAbove}
        offline={offline}
        menuOpen={menuPeer?.id === peer.id}
        isTarget={isDropping}
        isOnlyTarget={peers.length === 1}
        onActivate={(anchor) => {
          if (offline) onBlocked();
          else setMenu(menu?.peerId === peer.id ? null : { peerId: peer.id, anchor });
        }}
        onNote={(anchor) => handleNote(peer, anchor)}
        onDropFiles={(data) => (offline ? onBlocked() : onDropFiles(peer, data))}
      />
    );
  }

  function renderRing(ring: RadarLayout) {
    const onRing = peers.map((peer) => ({ peer, point: slotPoint(ring.capacity, slots.get(peer.id)!, ring.radius) }));
    for (const { peer, point } of onRing) lastPoints.current.set(peer.id, point);
    const hintTop = ring.above + ring.innerRadius + HINT_GAP;
    const hasRoomInside =
      ring.capacity > TOP_SLOTS &&
      ring.below - ring.innerRadius - HINT_GAP >= HINT_ROOM &&
      peers.every((peer) => slots.get(peer.id)! < TOP_SLOTS);

    return (
      <>
        <div className="relative shrink-0 w-full" style={{ height: ring.above + ring.below }}>
          <RadarField radius={ring.innerRadius} you={ring.you} top={ring.above} still={offline}>
            {onRing.map(({ peer, point }) => {
              const { lead } = peerActivity(transfers.filter((t) => t.peerId === peer.id));
              return <TravellingFiles key={peer.id} point={point} transfer={lead} />;
            })}
          </RadarField>
          {departed.map((peer) => {
            const point = lastPoints.current.get(peer.id);
            if (!point) return null;
            const isAbove = isLabelAbove(point);
            return (
              <div key={peer.id} aria-hidden="true" className="absolute left-1/2 pointer-events-none" style={placement(point, ring)}>
                <div
                  className={`animate-leave flex items-center gap-2 ${isAbove ? "flex-col-reverse" : "flex-col"}`}
                  style={{ ...outward(point, ring.radius), width: ring.labelWidth }}
                >
                  <span
                    className="rounded-full border-2 border-canvas-deep bg-canvas-raised"
                    style={{ width: ring.bubble, height: ring.bubble }}
                  />
                  <span className="font-serif text-[15px] text-ink-soft truncate max-w-full">{peer.name}</span>
                </div>
              </div>
            );
          })}
          <ul>
            {onRing.map(({ peer, point }) => (
              <li
                key={peer.id}
                className="absolute left-1/2 transition-transform duration-300 ease-out motion-reduce:transition-none"
                style={placement(point, ring)}
              >
                <div className="animate-arrive" style={outward(point, ring.radius)}>
                  {renderPeer(peer, isLabelAbove(point))}
                </div>
              </li>
            ))}
          </ul>
          {hasRoomInside && (
            <div className="absolute inset-x-0 flex justify-center pointer-events-none" style={{ top: hintTop }}>
              {hint}
            </div>
          )}
        </div>
        {!hasRoomInside && hint}
      </>
    );
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        tabIndex={-1}
        aria-label="Files to send"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (pickingFor.current && files.length > 0) onSendFiles(pickingFor.current, files);
        }}
      />

      {radar ? (
        renderRing(radar)
      ) : (
        <>
          <div className={`w-full ${peers.length === 1 ? "!max-w-[260px]" : ""} max-w-[620px] mx-auto xl:max-w-[min(620px,calc(100vw-800px))] 2xl:max-w-[760px]`}>
            <h2 className="font-serif text-[18px] px-3 pb-2 flex items-center gap-2">
              <DeviceIcon type={myDeviceType} className="w-4 h-4 text-accent-strong" />
              {peers.length} {peers.length === 1 ? "device" : "devices"} nearby
            </h2>
            <ul className={`grid gap-x-3 gap-y-1 ${peers.length > 1 ? "sm:grid-cols-2" : ""}`}>
              {peers.map((peer) => (
                <li key={peer.id} className="min-w-0 animate-arrive">
                  {renderPeer(peer)}
                </li>
              ))}
            </ul>
          </div>
          {hint}
        </>
      )}

      {menu && menuPeer && (
        <PeerMenu
          peerName={menuPeer.name}
          anchor={menu.anchor}
          onSendFiles={() => handleSendFiles(menuPeer)}
          onSendNote={() => handleNote(menuPeer, menu.anchor)}
          onClose={closeMenu}
        />
      )}
    </>
  );
}
