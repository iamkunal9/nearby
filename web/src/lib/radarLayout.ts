// The ring is drawn from real boxes: a layout only counts as fitting when no
// device, label or "You" would touch another, long two-line names included.

interface Tier {
  bubble: number;
  labelWidth: number;
  nameLines: 1 | 2;
  labelHeight: number;
  maxRadius: number;
}

const TIERS: Tier[] = [
  { bubble: 64, labelWidth: 128, nameLines: 2, labelHeight: 54, maxRadius: 200 },
  { bubble: 56, labelWidth: 112, nameLines: 2, labelHeight: 52, maxRadius: 170 },
  { bubble: 48, labelWidth: 104, nameLines: 1, labelHeight: 36, maxRadius: 140 },
];

export const LABEL_GAP = 6;
const YOU_CLEARANCE = 6;
/** The "you" under the middle circle. */
const YOU_CAPTION = 22;

// Degrees clockwise from the top, in the order they fill up, so early arrivals
// end up far apart. Slightly uneven on purpose: an exact polygon looks like a diagram.
const SLOT_ANGLES: Record<number, number[]> = {
  3: [10, 112, 236],
  5: [8, 148, 282, 74, 216],
  8: [4, 186, 88, 274, 47, 230, 139, 317],
};
const CAPACITIES = [3, 5, 8];

export const PANEL_WIDTH = 320;
/** From here on the panel floats beside a centred ring instead of moving it. */
export const WIDE_LAYOUT = 1280;
const SIDE_BY_SIDE_LAYOUT = 768;
const HEADER_AND_FOOTER = 124;
const HINT_HEIGHT = 56;
const PHONE_HINT_HEIGHT = 48;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface RadarLayout extends Tier {
  capacity: number;
  radius: number;
  you: number;
  /** Distance from the centre to the top and bottom of everything on the ring. */
  above: number;
  below: number;
}

export function slotPoint(capacity: number, slot: number, radius: number): Point {
  const angle = ((SLOT_ANGLES[capacity]?.[slot] ?? (slot * 360) / capacity) - 90) * (Math.PI / 180);
  return { x: Math.round(radius * Math.cos(angle)), y: Math.round(radius * Math.sin(angle)) };
}

export function slotBoxes(tier: Tier, point: Point): [bubble: Box, label: Box] {
  const half = tier.bubble / 2;
  const bubble = { left: point.x - half, right: point.x + half, top: point.y - half, bottom: point.y + half };
  const top = bubble.bottom + LABEL_GAP;
  return [
    bubble,
    { left: point.x - tier.labelWidth / 2, right: point.x + tier.labelWidth / 2, top, bottom: top + tier.labelHeight },
  ];
}

/** How far from the centre, as a share of the way, something can travel before it reaches the device or its label. */
export function clearShare(tier: Tier, point: Point): number {
  const distance = Math.hypot(point.x, point.y);
  const steps = 40;
  for (let step = 1; step <= steps; step++) {
    const at = { x: (point.x * step) / steps, y: (point.y * step) / steps };
    const dot = { left: at.x - 6, right: at.x + 6, top: at.y - 6, bottom: at.y + 6 };
    if (distance === 0 || slotBoxes(tier, point).some((box) => overlaps(dot, box))) return (step - 1) / steps;
  }
  return 1;
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function layoutRing(tier: Tier, capacity: number, radius: number): RadarLayout | null {
  const you = tier.bubble >= 64 ? 48 : 40;
  const half = you / 2 + YOU_CLEARANCE;
  const boxes = Array.from({ length: capacity }, (_, slot) => slotBoxes(tier, slotPoint(capacity, slot, radius))).flat();
  const all = [{ left: -half, right: half, top: -half, bottom: half + YOU_CAPTION }, ...boxes];
  if (all.some((a, i) => all.slice(i + 1).some((b) => overlaps(a, b)))) return null;
  return {
    ...tier,
    capacity,
    radius,
    you,
    above: Math.ceil(-Math.min(...boxes.map((box) => box.top))),
    below: Math.ceil(Math.max(...boxes.map((box) => box.bottom))),
  };
}

function fitRing(tier: Tier, capacity: number, width: number, height: number): RadarLayout | null {
  const unit = Array.from({ length: capacity }, (_, slot) => slotPoint(capacity, slot, 1000));
  const widest = Math.max(...unit.map((p) => Math.abs(p.x))) / 1000;
  const highest = Math.max(...unit.map((p) => -p.y)) / 1000;
  const lowest = Math.max(...unit.map((p) => p.y)) / 1000;
  const outside = tier.bubble + LABEL_GAP + tier.labelHeight;
  const radius = Math.floor(
    Math.min(tier.maxRadius, (width - tier.labelWidth) / 2 / widest, (height - outside) / (highest + lowest))
  );
  return radius > 0 ? layoutRing(tier, capacity, radius) : null;
}

function fitSpace(width: number, height: number, peerCount: number): RadarLayout | null {
  for (const capacity of CAPACITIES) {
    if (peerCount > capacity) continue;
    for (const tier of TIERS) {
      const fit = fitRing(tier, capacity, width, height);
      if (fit) return fit;
    }
  }
  return null;
}

/** Space for the ring, for a viewport with or without the activity panel. */
export function stageSize(viewport: { width: number; height: number }, hasPanel: boolean) {
  const { width, height } = viewport;
  if (width >= SIDE_BY_SIDE_LAYOUT) {
    // On wide screens the ring always leaves room, so the panel never moves it.
    const panel = width >= WIDE_LAYOUT ? 2 * (PANEL_WIDTH + 40) : hasPanel ? PANEL_WIDTH + 48 : 24;
    return { width: width - panel, height: height - HEADER_AND_FOOTER - HINT_HEIGHT };
  }
  const below = hasPanel ? Math.min(230, height * 0.36) : PHONE_HINT_HEIGHT;
  return { width: width - 16, height: height - HEADER_AND_FOOTER - below };
}

/** Null when there are too many devices for a ring; show a list then. */
export function radarLayout(
  viewport: { width: number; height: number },
  hasPanel: boolean,
  peerCount: number
): RadarLayout | null {
  // Beside the panel the ring shrinks if it can. If the devices would not fit
  // it keeps its size and scrolls: better than turning into a list mid-transfer.
  for (const withPanel of hasPanel ? [true, false] : [false]) {
    const stage = stageSize(viewport, withPanel);
    const layout = fitSpace(stage.width, stage.height, peerCount);
    if (layout) return layout;
  }
  return null;
}

export function assignSlots(previous: Map<string, number>, ids: string[], capacity: number): Map<string, number> {
  const next = new Map<string, number>();
  for (const id of ids) {
    const slot = previous.get(id);
    if (slot !== undefined && slot < capacity) next.set(id, slot);
  }
  const taken = new Set(next.values());
  for (const id of ids) {
    if (next.has(id)) continue;
    let slot = 0;
    while (taken.has(slot)) slot++;
    taken.add(slot);
    next.set(id, slot);
  }
  return next;
}
