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
  { bubble: 88, labelWidth: 164, nameLines: 2, labelHeight: 66, maxRadius: 290 },
  { bubble: 72, labelWidth: 132, nameLines: 2, labelHeight: 60, maxRadius: 240 },
  { bubble: 64, labelWidth: 118, nameLines: 2, labelHeight: 54, maxRadius: 190 },
  { bubble: 56, labelWidth: 112, nameLines: 2, labelHeight: 54, maxRadius: 170 },
  { bubble: 48, labelWidth: 104, nameLines: 1, labelHeight: 36, maxRadius: 130 },
];

export const LABEL_GAP = 8;
const YOU_CLEARANCE = 8;

// Positions around the ring, filled in an order that keeps early arrivals far
// apart. The first three leave the lower half free: the instructions sit there.
const SLOT_STEPS: Record<number, number[]> = {
  3: [0, 1, 2],
  5: [0, 1, 4, 2, 3],
  8: [0, 2, 6, 4, 1, 5, 3, 7],
};
/** With no more devices than this, the lower half of the ring is free for text. */
export const TOP_SLOTS = 3;

export const PANEL_WIDTH = 340;
/** From here on the panel floats beside a centred ring instead of moving it. */
export const WIDE_LAYOUT = 1280;
const SIDE_BY_SIDE_LAYOUT = 768;
const HEADER_AND_FOOTER = 124;
const HINT_HEIGHT = 98;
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
  /** Radius of the empty middle; anything drawn inside it stays clear of labels. */
  innerRadius: number;
  /** Distance from the centre to the top and bottom of everything on the ring. */
  above: number;
  below: number;
}

export function slotPoint(capacity: number, slot: number, radius: number): Point {
  const step = SLOT_STEPS[capacity]?.[slot] ?? slot;
  const angle = (step * 2 * Math.PI) / capacity - Math.PI / 2;
  return { x: Math.round(radius * Math.cos(angle)), y: Math.round(radius * Math.sin(angle)) };
}

/** Labels point away from "You", so files travelling between two devices never cross a name. */
export const isLabelAbove = (point: Point): boolean => point.y < -1;

export function slotBoxes(tier: Tier, point: Point): [bubble: Box, label: Box] {
  const half = tier.bubble / 2;
  const bubble = { left: point.x - half, right: point.x + half, top: point.y - half, bottom: point.y + half };
  const above = isLabelAbove(point);
  const near = above ? bubble.top - LABEL_GAP : bubble.bottom + LABEL_GAP;
  return [
    bubble,
    {
      left: point.x - tier.labelWidth / 2,
      right: point.x + tier.labelWidth / 2,
      top: above ? near - tier.labelHeight : near,
      bottom: above ? near : near + tier.labelHeight,
    },
  ];
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function distanceFromCentre(box: Box): number {
  const x = Math.max(box.left, -box.right, 0);
  const y = Math.max(box.top, -box.bottom, 0);
  return Math.hypot(x, y);
}

function fitRing(tier: Tier, capacity: number, width: number, height: number): RadarLayout | null {
  const unit = Array.from({ length: capacity }, (_, slot) => {
    const step = SLOT_STEPS[capacity][slot];
    const angle = (step * 2 * Math.PI) / capacity - Math.PI / 2;
    return { x: Math.cos(angle), y: Math.sin(angle) };
  });
  const widest = Math.max(...unit.map((p) => p.x));
  const lowest = Math.max(...unit.map((p) => p.y));
  const outside = tier.bubble / 2 + LABEL_GAP + tier.labelHeight;
  const radius = Math.floor(
    Math.min(tier.maxRadius, (width - tier.labelWidth) / 2 / widest, (height - 2 * outside) / (1 + lowest))
  );
  if (radius <= 0) return null;

  const you = Math.max(40, Math.round(tier.bubble * 0.72));
  const keepClear = you / 2 + YOU_CLEARANCE;
  const boxes = Array.from({ length: capacity }, (_, slot) => slotBoxes(tier, slotPoint(capacity, slot, radius)));
  const all = [{ left: -keepClear, right: keepClear, top: -keepClear, bottom: keepClear }, ...boxes.flat()];
  if (all.some((a, i) => all.slice(i + 1).some((b) => overlaps(a, b)))) return null;

  return {
    ...tier,
    capacity,
    radius,
    you,
    innerRadius: Math.floor(Math.min(...boxes.flat().map(distanceFromCentre))) - 6,
    above: Math.ceil(-Math.min(...boxes.flat().map((box) => box.top))),
    below: Math.ceil(Math.max(...boxes.flat().map((box) => box.bottom))),
  };
}

function fitSpace(width: number, height: number, peerCount: number): RadarLayout | null {
  const best = (capacity: number) =>
    peerCount > capacity ? null : TIERS.map((tier) => fitRing(tier, capacity, width, height)).find((fit) => fit !== null);
  const five = best(5);
  const eight = best(8);
  // Room for more devices is worth nothing if it makes the ones here smaller.
  if (five && eight) return five.bubble > eight.bubble ? five : eight;
  return five ?? eight ?? best(3) ?? null;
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
