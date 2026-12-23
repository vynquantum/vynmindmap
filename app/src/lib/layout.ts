/**
 * Layout for VynMM sheets (DESIGN.md §5.1).
 *
 * Pure geometry: a `Sheet` in → positioned boxes, edges, boundaries, summaries.
 * `layoutSheet` dispatches on the sheet's `structure` and also places floating
 * topics and the decorations (boundaries / summaries) that wrap topic groups.
 */

import type { FontStyle, Sheet, StructureId, Topic } from '../../../src/index.js';
import { clampImageSize, IMG_DEFAULT } from './images.js';
import { isTextOnLines, paletteForSheet, rootColorForSheet } from './mapAppearance.js';

export interface LaidOutNode {
  id: string;
  topic: Topic;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  side: 'root' | 'left' | 'right' | 'down' | 'up';
  color: string;
  hasHiddenChildren: boolean;
  /** Title split into rendered lines (explicit \n plus word wrap). */
  lines: string[];
  /** Vertical distance between rendered lines. */
  lineH: number;
  /** Note text drawn under the title; empty unless 'Display All Notes'. */
  noteLines: string[];
  floating?: boolean;
}

export interface LaidOutEdge {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  kind: 'bezier' | 'elbow-h' | 'elbow-v' | 'straight' | 'underline';
  width?: number;
  /** Width at the child end, when the branch narrows along its length. Absent
   * means one width end to end. See `taperPath`. */
  widthEnd?: number;
}

export interface GridLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface BoundaryBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  color: string;
}

export interface SummaryDeco {
  id: string;
  side: 'left' | 'right';
  x: number;
  y1: number;
  y2: number;
}

export interface Layout {
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  boundaries: BoundaryBox[];
  summaries: SummaryDeco[];
  /** Braces grouping children (brace maps). */
  braces: SummaryDeco[];
  /** Table/grid separator lines (matrix, tree-table). */
  gridLines: GridLine[];
  width: number;
  height: number;
  /** Translation applied during normalization (canvas = local + shift). */
  shiftX: number;
  shiftY: number;
}

// Tunables -----------------------------------------------------------------
const NODE_H = 34;
const SPACING = { row: 14, col: 26, level: 56 };
let ROW_GAP = SPACING.row;
let COL_GAP = SPACING.col;
let LEVEL_GAP = SPACING.level;
const CHAR_W = 7.6;
const PAD_X = 26;
const PAD_Y = 8;
/** Branch stroke at the root, and the hairline it tapers toward. */
const BRANCH_W = 5;
const BRANCH_FLOOR = 2;
const MIN_W = 56;
const MAX_W = 260;
const MAX_MANUAL_W = 800;
const MARGIN = 56;

const FLOAT_COLOR = '#7a8699';
const SUMMARY_COLOR = '#64748b';

/** Lines of a note painted under the title before the rest is cut, unless the
 * sheet sets `noteLines`. Four is about a sentence and a half — enough to read
 * the note at a glance without a topic turning into a paragraph. */
export const NOTE_LINES_DEFAULT = 4;

/** Painted note size when the sheet doesn't set `noteFontSize`. Smaller than
 * the title, since a note is the thing you read second. */
const NOTE_FONT_SIZE = 11;

/**
 * The size a note is painted at on a sheet, and the line box each of its lines
 * occupies.
 *
 * The measurement here and the view's `<text>` take their size and leading from
 * this one helper, so a resized note wraps where it is drawn to wrap; deriving
 * the line height from the size rather than pinning it keeps a bigger note's
 * lines from printing over each other. The range is a legibility floor and a
 * ceiling past which the note is competing with the title it belongs to.
 */
export function noteMetrics(settings?: Sheet['settings']): { size: number; lineH: number } {
  const wanted = settings?.noteFontSize;
  const size = Number.isFinite(wanted)
    ? Math.min(28, Math.max(7, Math.round(wanted as number)))
    : NOTE_FONT_SIZE;
  // 1.36 is the ratio the fixed 15px line box had at the default 11px, so a
  // sheet that never touches the setting lays out exactly as it did before.
  return { size, lineH: Math.round(size * 1.36) };
}

/**
 * Per-sheet measurement knobs, applied by `applySettings` before any placement
 * runs. They live here rather than as parameters because `sizeOf` is called
 * from every placement function and from the recursive helpers underneath them.
 *
 * ponytail: module-global, safe only because layoutSheet is synchronous and
 * runs one sheet at a time. Laying out sheets concurrently (a worker, or async
 * chunking for large maps) would have to pass these down as an options object.
 */
let uniformW = 0;
let showNotes = false;
let wrapTitles = true;
let noteMaxLines = NOTE_LINES_DEFAULT;
let noteFont = noteMetrics();

/**
 * Width of one already-wrapped line of title text.
 *
 * The default multiplies a character count by an average glyph width, which is
 * all a headless layout (tests, CLI export) can do without a font engine. It
 * overshoots real proportional text badly — every `i`, `l`, `t` and space is
 * far narrower than the average — so a box measured this way runs well past
 * the end of its own title, and anything drawn across that box (an underline,
 * a fill) runs past it too. `setTextMeasurer` lets the app swap in the real
 * thing so a topic ends where its text ends.
 */
let measureLine: (text: string, size: number, weight: string, family?: string) => number =
  estimateLine;

function estimateLine(text: string, size: number, weight: string): number {
  const heavy = weight === 'bold' || Number(weight) >= 600;
  return text.length * CHAR_W * (size / 13) * (heavy ? 1.05 : 1);
}

/** Install a real text measurer, or pass nothing to fall back to the estimate. */
export function setTextMeasurer(fn?: typeof measureLine | null): void {
  measureLine = fn ?? estimateLine;
}

/**
 * The font a title is painted with. The root and the first level are larger and
 * heavier than the rest, so measuring every topic at the body font sized their
 * boxes too small — masked, until now, by the character-count estimate running
 * equally too wide. The view renders from this same helper, so the measured
 * font and the painted font cannot drift apart again.
 */
export function titleFont(
  t: Topic,
  depth: number
): { size: number; weight: string; family?: string } {
  const f = t.style?.font;
  return {
    size: f?.size ?? (depth === 0 ? 15 : 13),
    weight: f?.weight ?? (depth === 0 ? '700' : depth === 1 ? '600' : '400'),
    family: f?.family
  };
}

/** Reset the knobs from a sheet's settings. Call once, before placement. */
function applySettings(sheet: Sheet): void {
  const density = sheet.settings?.compactMap === true ? 0.5 : 1;
  ROW_GAP = Math.round(SPACING.row * density);
  COL_GAP = Math.round(SPACING.col * density);
  LEVEL_GAP = Math.round(SPACING.level * density);

  showNotes = sheet.settings?.displayAllNotes === true;
  wrapTitles = sheet.settings?.wrapText !== false;
  const noteSetting = sheet.settings?.noteLines;
  noteMaxLines = Number.isFinite(noteSetting)
    ? Math.max(1, Math.round(noteSetting as number))
    : NOTE_LINES_DEFAULT;
  noteFont = noteMetrics(sheet.settings);
  // Measured with the knob off so the widest topic is its own natural width,
  // not a previous sheet's uniform width fed back in.
  uniformW = 0;
  if (sheet.settings?.uniformTopicLength === true) {
    let widest = 0;
    for (const t of everyTopic(sheet)) widest = Math.max(widest, sizeOf(t).w);
    uniformW = widest;
  }
}

/**
 * Honor explicit positions on attached topics ('Free Branch Position'). The
 * whole subtree moves with the topic, so a repositioned branch keeps its shape
 * and only its anchor changes; connectors are built from node coordinates, so
 * they follow on their own.
 *
 * Parents are visited before their children, so a child's own position is
 * applied on top of wherever its parent just moved it.
 */
function applyFreePositions(sheet: Sheet, nodes: LaidOutNode[]): void {
  if (sheet.settings?.freeBranchPosition !== true) return;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const t of everyTopic(sheet)) {
    const n = byId.get(t.id);
    // The root anchors the map and floating topics already place themselves.
    if (!t.position || !n || n.floating || t === sheet.rootTopic) continue;
    const dx = t.position.x - n.x;
    const dy = t.position.y - n.y;
    if (dx === 0 && dy === 0) continue;
    for (const d of subtreeOf(t)) {
      const dn = byId.get(d.id);
      if (!dn) continue;
      dn.x += dx;
      dn.y += dy;
    }
  }
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The visible part of the canvas in map coordinates, grown by `pad` on every
 * side. The padding is what makes culling invisible: a pan of less than `pad`
 * pixels only reveals boxes that were already drawn.
 */
export function viewRect(
  tx: number,
  ty: number,
  scale: number,
  viewW: number,
  viewH: number,
  pad = 400
): Rect {
  return {
    x: -tx / scale - pad,
    y: -ty / scale - pad,
    w: viewW / scale + 2 * pad,
    h: viewH / scale + 2 * pad
  };
}

/** Do two boxes meet? Edges count, so a box flush against the view is inside. */
export function touches(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** Gap kept between a moved box and whatever it was overlapping. */
const CLEAR_PAD = 8;

/**
 * Move `box` off anything it overlaps and return its new top-left. Used both
 * when layout keeps floating subtrees clear of the map and when a drop is not
 * allowed to bury an existing topic.
 *
 * ponytail: O(obstacles²) rescan, which is fine for one dropped box or a
 * handful of floating subtrees. A map that needed to separate everything at
 * once would want a spatial index instead.
 */
export function escapeOverlap(box: Rect, obstacles: readonly Rect[]): { x: number; y: number } {
  let { x, y } = box;
  const hit = () =>
    obstacles.find(
      (o) =>
        x < o.x + o.w + CLEAR_PAD &&
        o.x - CLEAR_PAD < x + box.w &&
        y < o.y + o.h + CLEAR_PAD &&
        o.y - CLEAR_PAD < y + box.h
    );
  const first = hit();
  if (!first) return { x, y };

  // Four ways out of the first obstacle; the shortest one fixes the direction.
  // Every later push then goes the same way, so a box wedged in a row of topics
  // walks clear of the row instead of bouncing between two of its neighbors.
  const ways = [
    ['x', first.x - CLEAR_PAD - (x + box.w)],
    ['x', first.x + first.w + CLEAR_PAD - x],
    ['y', first.y - CLEAR_PAD - (y + box.h)],
    ['y', first.y + first.h + CLEAR_PAD - y]
  ] as const;
  const [axis, delta] = ways.reduce((a, b) => (Math.abs(b[1]) < Math.abs(a[1]) ? b : a));
  const forward = delta > 0;

  // Each push clears at least one obstacle for good, so the list bounds the loop.
  for (let pass = 0; pass <= obstacles.length; pass++) {
    const o = hit();
    if (!o) break;
    if (axis === 'x') x = forward ? o.x + o.w + CLEAR_PAD : o.x - CLEAR_PAD - box.w;
    else y = forward ? o.y + o.h + CLEAR_PAD : o.y - CLEAR_PAD - box.h;
  }
  return { x, y };
}

/** Slide a whole placed subtree clear of `obstacles`, keeping its shape. */
function nudgeClear(group: LaidOutNode[], obstacles: readonly Rect[]): void {
  const bb = bboxOf(group);
  if (!bb) return;
  const to = escapeOverlap(
    { x: bb.minX, y: bb.minY, w: bb.maxX - bb.minX, h: bb.maxY - bb.minY },
    obstacles
  );
  const dx = to.x - bb.minX;
  const dy = to.y - bb.minY;
  if (dx === 0 && dy === 0) return;
  for (const n of group) {
    n.x += dx;
    n.y += dy;
  }
}

/** A topic and every visible descendant, the topic first. */
function* subtreeOf(t: Topic): Generator<Topic> {
  yield t;
  for (const c of visibleChildren(t)) yield* subtreeOf(c);
}

/** Every topic the sheet can place, root subtree plus floating subtrees. */
function* everyTopic(sheet: Sheet): Generator<Topic> {
  const stack: Topic[] = [sheet.rootTopic, ...(sheet.floatingTopics ?? [])];
  while (stack.length) {
    const t = stack.pop()!;
    yield t;
    // Collapsed children are unmeasured on purpose: they are not placed, so
    // they must not widen the topics that are.
    stack.push(...visibleChildren(t));
  }
}

// Sizing / wrapping ----------------------------------------------------------

export interface TopicSize {
  w: number;
  h: number;
  lines: string[];
  lineH: number;
  /** Note text rendered under the title; empty unless 'Display All Notes'. */
  noteLines: string[];
}

/**
 * Greedy word wrap against a pixel budget, honoring explicit newlines and
 * hard-breaking long words.
 *
 * The budget is pixels rather than characters because a proportional font fits
 * far more `i` than `W` on one line: counting characters breaks a narrow title
 * early and leaves the rest of the box empty, and overflows a wide one.
 */
function wrap(text: string, maxW: number, width: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    if (width(raw) <= maxW) {
      lines.push(raw);
      continue;
    }
    let cur = '';
    for (let word of raw.split(/ +/)) {
      while (width(word) > maxW) {
        // A single over-long word: flush and hard-break it.
        if (cur) {
          lines.push(cur);
          cur = '';
        }
        const head = headFitting(word, maxW, width);
        lines.push(head);
        word = word.slice(head.length);
      }
      if (!cur) cur = word;
      else if (width(cur + ' ' + word) <= maxW) cur += ' ' + word;
      else {
        lines.push(cur);
        cur = word;
      }
    }
    lines.push(cur);
  }
  return lines.length ? lines : [''];
}

/** Longest prefix of `word` that fits `maxW`, never shorter than one character
 * so a box narrower than a single glyph still terminates. */
function headFitting(word: string, maxW: number, width: (s: string) => number): string {
  let n = 1;
  while (n < word.length && width(word.slice(0, n + 1)) <= maxW) n++;
  return word.slice(0, n);
}

/**
 * Measure a topic box: wraps the title (explicit newlines + greedy word wrap)
 * to at most MAX_W, and grows the box height to fit all lines.
 */
export function sizeOf(t: Topic, depth = 1): TopicSize {
  const { size, weight, family } = titleFont(t, depth);
  const titleW = (s: string) => measureLine(s, size, weight, family);
  // Automatic topics stop expanding at MAX_W. A user-specified width is a
  // layout preference: it controls wrapping and is retained in the document.
  const requestedWidth = t.style?.width;
  const fixedWidth = Number.isFinite(requestedWidth) ? clampTopicWidth(requestedWidth!) : undefined;
  // Wrapping off: an infinite budget, so `wrap` only honors the explicit
  // newlines already in the title.
  const budget = wrapTitles ? (fixedWidth ?? MAX_W) - PAD_X : Infinity;

  const lines = wrap(t.title ?? '', budget, titleW);

  const textW = lines.reduce((m, l) => Math.max(m, titleW(l)), 0);
  const lineH = Math.max(18, size + 5);

  const note = showNotes ? (t.note?.plain ?? '').trim() : '';
  const noteW = (s: string) => measureLine(s, noteFont.size, '400', family);
  // A note wraps to the box the title sized, so a long note on a short topic
  // used to fall into a tall narrow column and then get cut. Wrapping it first
  // at the widest a topic may be, and taking the widest line it actually needs,
  // lets the box grow sideways for the note before it grows downward — as far
  // as MAX_W and no further, so one note still can't stretch past the map.
  const noteNatural = note
    ? wrap(note, MAX_W - PAD_X, noteW).reduce((m, l) => Math.max(m, noteW(l)), 0) + PAD_X
    : 0;
  const natural = Math.max(
    MIN_W,
    Math.min(wrapTitles ? MAX_W : MAX_MANUAL_W, textW + PAD_X),
    Math.min(MAX_W, noteNatural)
  );
  // Uniform length only ever widens: the shared width is the widest natural
  // width on the sheet, so no title has to re-wrap to fit it.
  // With wrapping off a requested width can no longer make the text re-flow, so
  // it acts as a minimum instead of a cap — otherwise the title would be clipped.
  const w = wrapTitles
    ? (fixedWidth ?? Math.max(natural, uniformW))
    : Math.max(fixedWidth ?? 0, natural, uniformW);

  const wrapped = note ? wrap(note, w - PAD_X, noteW) : [];
  const noteLines = wrapped.slice(0, noteMaxLines);
  // A cut note says that it was cut. Ending mid-sentence with nothing to show
  // for it reads as the whole note, which is how a truncated note misleads.
  if (wrapped.length > noteLines.length) noteLines[noteLines.length - 1] += '…';

  const minHeight = Number.isFinite(t.style?.minHeight) ? t.style!.minHeight! : 0;
  const h = Math.max(
    NODE_H,
    Math.round(minHeight),
    lines.length * lineH + noteLines.length * noteFont.lineH + PAD_Y * 2
  );
  return { w, h, lines, lineH, noteLines };
}

/**
 * Where a topic's title sits inside its box. SVG anchors text *at* the given x
 * rather than within a box, so left and right align have to inset by the same
 * padding `sizeOf` reserved when it measured the box.
 *
 * `fallback` is the alignment to use when the topic sets none. Boxed topics
 * centre; a topic drawn as text on a line passes the end its line starts from,
 * so siblings — whose boxes all share a left edge but not a width — begin at
 * one x instead of each floating in the middle of its own line.
 */
export function titleAnchor(
  align: FontStyle['align'],
  w: number,
  fallback: FontStyle['align'] = 'center'
): { anchor: 'start' | 'middle' | 'end'; x: number } {
  const a = align ?? fallback;
  if (a === 'left') return { anchor: 'start', x: PAD_X / 2 };
  if (a === 'right') return { anchor: 'end', x: w - PAD_X / 2 };
  return { anchor: 'middle', x: w / 2 };
}

/**
 * Stroke width for the branch arriving at a topic at `depth`, starting from
 * `base` at the root. A branch leaves the root thick and thins as it divides,
 * which is what reads as "drawn" rather than "plotted" — a single width for
 * every link makes a map look like a wiring diagram.
 *
 * The decay is toward a floor rather than a subtraction per level, so it
 * approaches the hairline and never reaches it: a branch forty levels deep is
 * still drawn. A `base` already at or under the floor keeps its own width as
 * the floor, so asking for a 1px map gets a 1px map rather than a 2px one.
 */
export function branchWidth(depth: number, base = BRANCH_W): number {
  const floor = Math.min(BRANCH_FLOOR, base);
  const w = floor + (base - floor) * Math.pow(0.58, Math.max(0, depth - 1));
  return Math.round(w * 10) / 10;
}

/** Back-compat width-only measure. */
export function widthOf(t: Topic): number {
  return sizeOf(t).w;
}

/** Clamp a user-requested topic width to the bounds layout enforces. */
export function clampTopicWidth(px: number): number {
  return Math.max(MIN_W, Math.min(MAX_MANUAL_W, Math.round(px)));
}

/** Clamp a user-requested topic minimum height likewise. */
export function clampTopicMinHeight(px: number): number {
  return Math.max(NODE_H, Math.round(px));
}

function mkNode(
  t: Topic,
  x: number,
  y: number,
  s: TopicSize,
  depth: number,
  side: LaidOutNode['side'],
  color: string
): LaidOutNode {
  return {
    id: t.id,
    topic: t,
    x,
    y,
    w: s.w,
    h: s.h,
    depth,
    side,
    color,
    hasHiddenChildren: hidden(t),
    lines: s.lines,
    lineH: s.lineH,
    noteLines: s.noteLines
  };
}

function visibleChildren(t: Topic): Topic[] {
  return t.collapsed ? [] : (t.children ?? []);
}
function hidden(t: Topic): boolean {
  return t.collapsed === true && (t.children?.length ?? 0) > 0;
}

interface Cursor {
  v: number;
}

/** Room a topic's picture takes above its box, where the view draws it. */
/**
 * A fresh layout with every part that came out the same swapped for the object
 * the last layout used, so the view can tell at a glance what needs redrawing.
 */
export function reuseUnchanged<T extends { id: string }>(last: Map<string, T>, now: T[]): T[] {
  const same = (a: unknown, b: unknown): boolean =>
    a === b ||
    (Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => Object.is(v, b[i])));
  const kept = now.map((n) => {
    const old = last.get(n.id);
    const keys = Object.keys(n) as (keyof T)[];
    return old && keys.length === Object.keys(old).length && keys.every((k) => same(old[k], n[k]))
      ? old
      : n;
  });
  last.clear();
  for (const n of kept) last.set(n.id, n);
  return kept;
}

type Box = Pick<LaidOutNode, 'x' | 'y' | 'w' | 'h'>;

/**
 * The box an arrow key should reach from `from`: the closest one lying wholly on
 * that side, where being out of line counts for more than being further on.
 */
export function neighbour<T extends Box>(from: Box, all: T[], key: string): T | undefined {
  const across = key === 'ArrowUp' || key === 'ArrowDown';
  const back = key === 'ArrowUp' || key === 'ArrowLeft';
  // [near edge, far edge] along the direction of travel, and across it.
  const along = (b: Box) => (across ? [b.y, b.y + b.h] : [b.x, b.x + b.w]) as [number, number];
  const side = (b: Box) => (across ? [b.x, b.x + b.w] : [b.y, b.y + b.h]) as [number, number];
  const gap = (a: [number, number], b: [number, number]) => Math.max(b[0] - a[1], a[0] - b[1]);
  let best: T | undefined;
  let bestScore = Infinity;
  for (const b of all) {
    const ahead = back ? along(from)[0] - along(b)[1] : along(b)[0] - along(from)[1];
    if (ahead < 0) continue;
    const mid = (r: [number, number]) => (r[0] + r[1]) / 2;
    const off = Math.max(0, gap(side(from), side(b)));
    // Centres only break ties between boxes that are equally in line.
    const score = ahead + 3 * off + 0.01 * Math.abs(mid(side(from)) - mid(side(b)));
    if (score < bestScore) [best, bestScore] = [b, score];
  }
  return best;
}

export function imageRoom(t: Topic): number {
  return t.image ? clampImageSize(t.image.height ?? IMG_DEFAULT.height) + 6 : 0;
}

function placeH(
  t: Topic,
  depth: number,
  side: 'left' | 'right',
  dir: 1 | -1,
  nearX: number,
  color: string,
  cursor: Cursor,
  nodes: LaidOutNode[]
): number {
  const s = sizeOf(t, depth);
  const boxLeft = dir > 0 ? nearX : nearX - s.w;
  const farX = dir > 0 ? nearX + s.w : nearX - s.w;
  const kids = visibleChildren(t);
  const above = imageRoom(t);
  const start = cursor.v;
  const from = nodes.length;
  let cy: number;
  if (kids.length === 0) {
    cy = cursor.v + above + s.h / 2;
    cursor.v += above + s.h + ROW_GAP;
  } else {
    const childNearX = farX + dir * LEVEL_GAP;
    const cys = kids.map((k) => placeH(k, depth + 1, side, dir, childNearX, color, cursor, nodes));
    cy = (cys[0]! + cys[cys.length - 1]!) / 2;
    // A parent taller than its children's span must still claim its own room,
    // on both ends: the branch moves down if its top would reach the one before.
    const short = start - (cy - s.h / 2 - above);
    if (short > 0) {
      shiftRange(nodes, from, 0, short);
      cy += short;
      cursor.v += short;
    }
    cursor.v = Math.max(cursor.v, cy + s.h / 2 + ROW_GAP);
  }
  nodes.push(mkNode(t, boxLeft, cy - s.h / 2, s, depth, side, color));
  return cy;
}

function placeV(
  t: Topic,
  depth: number,
  side: 'down' | 'up',
  dir: 1 | -1,
  nearY: number,
  color: string,
  cursor: Cursor,
  nodes: LaidOutNode[]
): number {
  const s = sizeOf(t, depth);
  const above = imageRoom(t);
  const boxTop = dir > 0 ? nearY + above : nearY - s.h;
  const farY = dir > 0 ? boxTop + s.h : boxTop - above;
  const kids = visibleChildren(t);
  const start = cursor.v;
  const from = nodes.length;
  let cx: number;
  if (kids.length === 0) {
    cx = cursor.v + s.w / 2;
    cursor.v += s.w + COL_GAP;
  } else {
    const childNearY = farY + dir * LEVEL_GAP;
    const cxs = kids.map((k) => placeV(k, depth + 1, side, dir, childNearY, color, cursor, nodes));
    cx = (cxs[0]! + cxs[cxs.length - 1]!) / 2;
    const short = start - (cx - s.w / 2);
    if (short > 0) {
      shiftRange(nodes, from, short, 0);
      cx += short;
      cursor.v += short;
    }
    cursor.v = Math.max(cursor.v, cx + s.w / 2 + COL_GAP);
  }
  nodes.push(mkNode(t, cx - s.w / 2, boxTop, s, depth, side, color));
  return cx;
}

function shiftRange(nodes: LaidOutNode[], from: number, dx: number, dy: number): void {
  for (let i = from; i < nodes.length; i++) {
    nodes[i]!.x += dx;
    nodes[i]!.y += dy;
  }
}

const colorFor = (i: number, palette: readonly string[]) => palette[i % palette.length]!;

function horizontal(sheet: Sheet, mode: 'balanced' | 'right' | 'left'): LaidOutNode[] {
  const nodes: LaidOutNode[] = [];
  const root = sheet.rootTopic;
  const rootS = sizeOf(root, 0);
  const kids = visibleChildren(root);
  const palette = paletteForSheet(sheet);

  const right: { t: Topic; i: number }[] = [];
  const left: { t: Topic; i: number }[] = [];
  kids.forEach((t, i) => {
    if (mode === 'left') left.push({ t, i });
    else if (mode === 'right') right.push({ t, i });
    else (i % 2 === 0 ? right : left).push({ t, i });
  });

  const rStart = nodes.length;
  const rc: Cursor = { v: 0 };
  for (const { t, i } of right)
    placeH(t, 1, 'right', 1, rootS.w / 2 + LEVEL_GAP, colorFor(i, palette), rc, nodes);
  shiftRange(nodes, rStart, 0, -Math.max(0, rc.v - ROW_GAP) / 2);

  const lStart = nodes.length;
  const lc: Cursor = { v: 0 };
  for (const { t, i } of left)
    placeH(t, 1, 'left', -1, -rootS.w / 2 - LEVEL_GAP, colorFor(i, palette), lc, nodes);
  shiftRange(nodes, lStart, 0, -Math.max(0, lc.v - ROW_GAP) / 2);

  nodes.push(mkNode(root, -rootS.w / 2, -rootS.h / 2, rootS, 0, 'root', rootColorForSheet(sheet)));
  return nodes;
}

function vertical(sheet: Sheet, dir: 'down' | 'up'): LaidOutNode[] {
  const nodes: LaidOutNode[] = [];
  const root = sheet.rootTopic;
  const rootS = sizeOf(root, 0);
  const d: 1 | -1 = dir === 'down' ? 1 : -1;
  const kids = visibleChildren(root);
  const palette = paletteForSheet(sheet);

  const start = nodes.length;
  const c: Cursor = { v: 0 };
  kids.forEach((t, i) =>
    placeV(
      t,
      1,
      dir,
      d,
      (d > 0 ? rootS.h / 2 : -rootS.h / 2) + d * LEVEL_GAP,
      colorFor(i, palette),
      c,
      nodes
    )
  );
  shiftRange(nodes, start, -Math.max(0, c.v - COL_GAP) / 2, 0);

  nodes.push(mkNode(root, -rootS.w / 2, -rootS.h / 2, rootS, 0, 'root', rootColorForSheet(sheet)));
  return nodes;
}

/** Place a floating topic's subtree, anchored at its stored position. */
function placeFloating(topic: Topic, index: number, nodes: LaidOutNode[], color: string): void {
  const sub: LaidOutNode[] = [];
  placeH(topic, 1, 'right', 1, 0, color, { v: 0 }, sub);
  const root = sub.find((n) => n.id === topic.id)!;
  const px = topic.position?.x ?? 360;
  const py = topic.position?.y ?? -160 + index * 90;
  const dx = px - root.x;
  const dy = py - root.y;
  for (const n of sub) {
    n.x += dx;
    n.y += dy;
    n.floating = true;
  }
  nodes.push(...sub);
}

function buildEdges(sheet: Sheet, nodes: LaidOutNode[], kind: LaidOutEdge['kind']): LaidOutEdge[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges: LaidOutEdge[] = [];
  const baseWidth = sheet.settings?.branchLineWidth ?? BRANCH_W;
  const taper = sheet.settings?.branchTaper !== false;
  for (const n of nodes) {
    for (const child of visibleChildren(n.topic)) {
      const cn = byId.get(child.id);
      if (!cn) continue;
      const color = cn.topic.style?.lineColor ?? cn.color;
      // `branchLineWidth` sets how thick a branch leaves the root; `branchTaper`
      // decides whether it thins on the way out. They are separate settings so
      // that picking a width doesn't silently flatten the map — which is what
      // happened while the width doubled as the opt-out.
      const width =
        cn.topic.style?.lineWidth ?? (taper ? branchWidth(cn.depth, baseWidth) : baseWidth);
      // A tapered branch is drawn as a shape rather than a stroke, running from
      // the width it left the parent at to the width its own children will
      // leave at — so the chain narrows continuously instead of stepping at
      // every box. A topic with an explicit line width keeps that width flat.
      const widthEnd =
        taper && cn.topic.style?.lineWidth === undefined
          ? branchWidth(cn.depth + 1, baseWidth)
          : undefined;
      if (n.side === 'down' || n.side === 'up' || cn.side === 'down' || cn.side === 'up') {
        const down = cn.y >= n.y;
        edges.push({
          id: `${n.id}->${cn.id}`,
          x1: n.x + n.w / 2,
          y1: down ? n.y + n.h : n.y,
          x2: cn.x + cn.w / 2,
          y2: down ? cn.y : cn.y + cn.h,
          color,
          // Vertical charts support straight diagonals; curves stay elbowed
          // because the bezier path is horizontal-oriented.
          kind: sheet.settings?.branchStyle === 'straight' ? 'straight' : 'elbow-v',
          width
        });
      } else if (kind === 'underline') {
        // Underlines run outward from the root, so a left-side branch mirrors
        // every anchor: the parent's outer end and the child's near/far ends.
        const right = cn.x >= n.x;
        const parentEnd = right ? n.x + n.w : n.x;
        const childNear = right ? cn.x : cn.x + cn.w;
        const childFar = right ? cn.x + cn.w : cn.x;
        // Every link is a connector branching off the parent's line, then the
        // child's own underline. The root is boxed, so it is met at its middle.
        edges.push({
          id: `${n.id}->${cn.id}-conn`,
          x1: parentEnd,
          y1: n.depth === 0 ? n.y + n.h / 2 : n.y + n.h,
          x2: childNear,
          y2: cn.y + cn.h,
          color,
          kind: styleKind(sheet, 'bezier'),
          width,
          widthEnd
        });
        edges.push({
          id: `${n.id}->${cn.id}-line`,
          x1: childNear,
          y1: cn.y + cn.h,
          x2: childFar,
          y2: cn.y + cn.h,
          color,
          kind: 'straight',
          width
        });
      } else {
        const right = cn.x >= n.x;
        edges.push({
          id: `${n.id}->${cn.id}`,
          x1: right ? n.x + n.w : n.x,
          y1: n.y + n.h / 2,
          x2: right ? cn.x : cn.x + cn.w,
          y2: cn.y + cn.h / 2,
          color,
          kind,
          width,
          widthEnd
        });
      }
    }
  }
  return edges;
}

function subtreeNodeIds(topic: Topic): string[] {
  const ids: string[] = [];
  const walk = (t: Topic) => {
    ids.push(t.id);
    for (const c of visibleChildren(t)) walk(c);
  };
  walk(topic);
  return ids;
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
function bboxOf(ns: LaidOutNode[]): BBox | null {
  if (!ns.length) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of ns) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y - imageRoom(n.topic));
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  return { minX, minY, maxX, maxY };
}

function normalize(layout: Layout): Layout {
  const { nodes, edges, boundaries, summaries, braces, gridLines } = layout;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y - imageRoom(n.topic));
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  for (const b of boundaries) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  for (const e of edges) {
    minX = Math.min(minX, e.x1, e.x2);
    minY = Math.min(minY, e.y1, e.y2);
    maxX = Math.max(maxX, e.x1, e.x2);
    maxY = Math.max(maxY, e.y1, e.y2);
  }
  const dx = MARGIN - minX,
    dy = MARGIN - minY;
  for (const n of nodes) {
    n.x += dx;
    n.y += dy;
  }
  for (const e of edges) {
    e.x1 += dx;
    e.y1 += dy;
    e.x2 += dx;
    e.y2 += dy;
  }
  for (const b of boundaries) {
    b.x += dx;
    b.y += dy;
  }
  for (const s of summaries) {
    s.x += dx;
    s.y1 += dy;
    s.y2 += dy;
  }
  for (const s of braces) {
    s.x += dx;
    s.y1 += dy;
    s.y2 += dy;
  }
  for (const l of gridLines) {
    l.x1 += dx;
    l.y1 += dy;
    l.x2 += dx;
    l.y2 += dy;
  }
  layout.width = maxX - minX + MARGIN * 2;
  layout.height = maxY - minY + MARGIN * 2;
  layout.shiftX = dx;
  layout.shiftY = dy;
  return layout;
}

// --- brace map: horizontal tree, children grouped by braces instead of lines ---
function braceMap(
  sheet: Sheet,
  side: 'left' | 'right'
): { nodes: LaidOutNode[]; braces: SummaryDeco[] } {
  const nodes = horizontal(sheet, side);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const braces: SummaryDeco[] = [];
  for (const n of nodes) {
    const kids = visibleChildren(n.topic)
      .map((c) => byId.get(c.id)!)
      .filter(Boolean);
    if (!kids.length) continue;
    const y1 = Math.min(...kids.map((k) => k.y));
    const y2 = Math.max(...kids.map((k) => k.y + k.h));
    const farX = side === 'right' ? n.x + n.w : n.x;
    const childNear =
      side === 'right'
        ? Math.min(...kids.map((k) => k.x))
        : Math.max(...kids.map((k) => k.x + k.w));
    braces.push({ id: 'brace-' + n.id, side, x: (farX + childNear) / 2, y1, y2 });
  }
  return { nodes, braces };
}

// --- fishbone / Ishikawa: spine + alternating diagonal bones --------------
function fishbone(
  sheet: Sheet,
  dir: 'left' | 'right'
): { nodes: LaidOutNode[]; edges: LaidOutEdge[] } {
  const nodes: LaidOutNode[] = [];
  const edges: LaidOutEdge[] = [];
  const root = sheet.rootTopic;
  const rootS = sizeOf(root, 0);
  const sgn = dir === 'right' ? 1 : -1;
  nodes.push(mkNode(root, -rootS.w / 2, -rootS.h / 2, rootS, 0, 'root', rootColorForSheet(sheet)));

  const bones = visibleChildren(root);
  const pairs = Math.max(1, Math.ceil(bones.length / 2));
  let spineLen = Math.max(260, pairs * 170);
  const slotW = spineLen / (pairs + 1);
  const headX = sgn > 0 ? -rootS.w / 2 : rootS.w / 2;

  const boneDX = 48;
  // How far out from the head each side of the spine is already filled. A side
  // starts at the head itself, so a wide first column can't run into the root.
  const filled = { above: 0, below: 0 };
  bones.forEach((b, i) => {
    const above = i % 2 === 0;
    const slot = Math.floor(i / 2) + 1;
    const nodesFrom = nodes.length;
    const edgesFrom = edges.length;
    // Built with the bone meeting the spine at x = 0, then slid out to its slot.
    const attachX = 0;
    const color = colorFor(i, paletteForSheet(sheet));
    const bs = sizeOf(b);
    const boneDY = Math.max(104, bs.h / 2 + 40);
    const cyB = above ? -boneDY : boneDY;
    const cxB = attachX - sgn * boneDX;
    nodes.push(mkNode(b, cxB - bs.w / 2, cyB - bs.h / 2, bs, 1, 'right', color));
    edges.push({
      id: `bone-${b.id}`,
      x1: attachX,
      y1: 0,
      x2: cxB,
      y2: cyB + (above ? bs.h / 2 : -bs.h / 2),
      color,
      kind: 'straight',
      width: 2
    });
    // Sub-bones stack outward from the bone, one box per slot, each connector
    // starting at the previous box's outer edge so none of them crosses a box
    // it doesn't touch. The walk recurses: reading a single level of children
    // dropped everything below a sub-cause off the chart without saying so.
    // Depth only sets the indent, so a deep branch leans further out along the
    // bone rather than needing geometry of its own.
    let edgeX = cxB;
    let edgeY = cyB + (above ? -bs.h / 2 : bs.h / 2);
    const stack = (parent: Topic, depth: number) => {
      for (const c of visibleChildren(parent)) {
        const cs = sizeOf(c, depth);
        const cyC = above ? edgeY - 12 - cs.h / 2 : edgeY + 12 + cs.h / 2;
        const cxC = cxB - sgn * 26 * (depth - 1);
        nodes.push(mkNode(c, cxC - cs.w / 2, cyC - cs.h / 2, cs, depth, 'right', color));
        edges.push({
          id: `fb-${c.id}`,
          x1: edgeX,
          y1: edgeY,
          x2: cxC,
          y2: above ? cyC + cs.h / 2 : cyC - cs.h / 2,
          color,
          kind: 'straight',
          width: Math.max(1, 1.5 - (depth - 2) * 0.25)
        });
        edgeX = cxC;
        edgeY = above ? cyC - cs.h / 2 : cyC + cs.h / 2;
        stack(c, depth + 1);
      }
    };
    stack(b, 2);

    // Evenly spaced slots, unless this column needs more room than that to
    // clear the one before it on the same side of the spine.
    const column = nodes.slice(nodesFrom);
    const near = Math.min(...column.map((n) => (sgn > 0 ? -(n.x + n.w) : n.x)));
    const far = Math.max(...column.map((n) => (sgn > 0 ? -n.x : n.x + n.w)));
    const side = above ? 'above' : 'below';
    const out = Math.max(slot * slotW, filled[side] + 16 - near);
    filled[side] = out + far;
    spineLen = Math.max(spineLen, out + 40);
    const dx = headX - sgn * out;
    shiftRange(nodes, nodesFrom, dx, 0);
    for (const e of edges.slice(edgesFrom)) {
      e.x1 += dx;
      e.x2 += dx;
    }
  });
  edges.unshift({
    id: 'spine',
    x1: headX,
    y1: 0,
    x2: headX - sgn * spineLen,
    y2: 0,
    color: '#64748b',
    kind: 'straight',
    width: 3
  });
  return { nodes, edges };
}

// --- timeline: an axis with milestones alternating to either side ----------
/**
 * Both timeline variants, which differ only in which way the axis runs.
 *
 * The root opens the axis; each of its children is a milestone with a marker on
 * the axis and a stem out to its box, alternating sides so a long run stays
 * readable. Everything under a milestone continues outward in the same column,
 * so depth lengthens a stem instead of needing geometry of its own — the same
 * outward stack the fishbone uses.
 */
function timeline(sheet: Sheet, dir: 'h' | 'v'): { nodes: LaidOutNode[]; edges: LaidOutEdge[] } {
  const nodes: LaidOutNode[] = [];
  const edges: LaidOutEdge[] = [];
  const root = sheet.rootTopic;
  const rootS = sizeOf(root, 0);
  const horiz = dir === 'h';
  /** Axis to the near edge of a milestone box. */
  const STEM = 44;
  /** Diameter of the marker sitting on the axis. */
  const MARKER = 7;
  /** Gap between two boxes stacked in the same column. */
  const STACK_GAP = 14;

  // A point in axis coordinates: `along` runs down the axis, `across` is the
  // offset to one side of it. Writing every position this way is the only
  // difference between the horizontal and vertical variants.
  const pt = (along: number, across: number) =>
    horiz ? { x: along, y: across } : { x: across, y: along };

  const base = sheet.settings?.branchLineWidth ?? BRANCH_W;
  const stroke = (depth: number) =>
    sheet.settings?.branchTaper === false ? base : branchWidth(depth, base);

  nodes.push(mkNode(root, -rootS.w / 2, -rootS.h / 2, rootS, 0, 'root', rootColorForSheet(sheet)));

  const palette = paletteForSheet(sheet);
  const halfRoot = (horiz ? rootS.w : rootS.h) / 2;
  let along = halfRoot + SPACING.level;

  visibleChildren(root).forEach((stop, i) => {
    const above = i % 2 === 0;
    const sgn = above ? -1 : 1;
    const color = colorFor(i, palette);

    // The milestone and every topic under it, deepest last.
    const column: { topic: Topic; depth: number; s: TopicSize }[] = [];
    const walk = (parent: Topic, depth: number) => {
      for (const c of visibleChildren(parent)) {
        column.push({ topic: c, depth, s: sizeOf(c, depth) });
        walk(c, depth + 1);
      }
    };
    column.push({ topic: stop, depth: 1, s: sizeOf(stop, 1) });
    walk(stop, 2);

    // The slot is as wide as the widest box in the column, so a long sub-topic
    // pushes the next milestone along rather than overlapping it.
    const slot = Math.max(...column.map((c) => (horiz ? c.s.w : c.s.h)));
    const center = along + slot / 2;

    // A short segment with the renderer's round caps: a dot on the axis.
    const m1 = pt(center - 0.5, 0);
    const m2 = pt(center + 0.5, 0);
    edges.push({
      id: `tl-mark-${stop.id}`,
      x1: m1.x,
      y1: m1.y,
      x2: m2.x,
      y2: m2.y,
      color,
      kind: 'straight',
      width: MARKER
    });

    // Each connector starts where the previous box ended, so none of them
    // crosses a box it doesn't touch.
    let from = 0;
    let cursor = STEM;
    for (const c of column) {
      const half = (horiz ? c.s.h : c.s.w) / 2;
      const p = pt(center, sgn * (cursor + half));
      nodes.push(mkNode(c.topic, p.x - c.s.w / 2, p.y - c.s.h / 2, c.s, c.depth, 'right', color));
      const a = pt(center, from);
      const b = pt(center, sgn * cursor);
      edges.push({
        id: `tl-${c.topic.id}`,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        color,
        kind: 'straight',
        width: stroke(c.depth)
      });
      from = sgn * (cursor + 2 * half);
      cursor += 2 * half + STACK_GAP;
    }

    along += slot + SPACING.col;
  });

  // The axis runs from the root to the last marker, with a stub so an empty map
  // still reads as a timeline rather than a lone box.
  const start = pt(halfRoot, 0);
  const end = pt(Math.max(along - SPACING.col, halfRoot + 120), 0);
  edges.unshift({
    id: 'axis',
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    color: '#64748b',
    kind: 'straight',
    width: 3
  });
  return { nodes, edges };
}

// --- matrix: columns of cells under level-1 headers ------------------------
function matrix(sheet: Sheet): { nodes: LaidOutNode[]; gridLines: GridLine[] } {
  const nodes: LaidOutNode[] = [];
  const lines: GridLine[] = [];
  const root = sheet.rootTopic;
  const cols = visibleChildren(root);
  const gap = 12;
  const indent = 20;
  const rootS = sizeOf(root, 0);
  nodes.push(mkNode(root, 0, 0, rootS, 0, 'down', rootColorForSheet(sheet)));
  const headerY = rootS.h + 20;

  // Measure every cell first so each row can size to its tallest member. A
  // column lists its whole subtree, indented, so no topic is dropped for depth.
  const colData = cols.map((c) => {
    const cells: { topic: Topic; size: ReturnType<typeof sizeOf>; depth: number }[] = [];
    const walk = (t: Topic, depth: number) => {
      cells.push({ topic: t, size: sizeOf(t, 2), depth });
      for (const g of visibleChildren(t)) walk(g, depth + 1);
    };
    for (const g of visibleChildren(c)) walk(g, 0);
    return { topic: c, header: sizeOf(c), cells };
  });
  const maxRows = Math.max(0, ...colData.map((c) => c.cells.length));
  const headerH = Math.max(NODE_H, ...colData.map((c) => c.header.h));
  const rowHs: number[] = [];
  for (let r = 0; r < maxRows; r++) {
    rowHs.push(Math.max(NODE_H, ...colData.map((c) => c.cells[r]?.size.h ?? 0)) + 10);
  }
  const rowY = (r: number) => headerY + headerH + 10 + rowHs.slice(0, r).reduce((a, b) => a + b, 0);

  let x = 0;
  colData.forEach((c, j) => {
    const cw = Math.max(c.header.w, ...c.cells.map((g) => g.size.w + g.depth * indent), 90);
    const color = colorFor(j, paletteForSheet(sheet));
    nodes.push(mkNode(c.topic, x, headerY, { ...c.header, w: cw }, 1, 'down', color));
    c.cells.forEach((g, r) => {
      const off = g.depth * indent;
      nodes.push(mkNode(g.topic, x + off, rowY(r), { ...g.size, w: cw - off }, 2, 'down', color));
    });
    if (j > 0) lines.push({ x1: x - gap / 2, y1: headerY - 6, x2: x - gap / 2, y2: rowY(maxRows) });
    x += cw + gap;
  });
  lines.push({ x1: -4, y1: headerY + headerH + 5, x2: x - gap, y2: headerY + headerH + 5 });
  return { nodes, gridLines: lines };
}

// --- tree-table: indented outline rows with separators ---------------------
function treeTable(sheet: Sheet): { nodes: LaidOutNode[]; gridLines: GridLine[] } {
  const nodes: LaidOutNode[] = [];
  const lines: GridLine[] = [];
  const indent = 28;
  let y = 0;
  const rowYs: number[] = [];
  const walk = (t: Topic, depth: number) => {
    const s = sizeOf(t, depth);
    nodes.push(
      mkNode(
        t,
        depth * indent,
        y,
        s,
        depth,
        'down',
        depth === 0 ? rootColorForSheet(sheet) : colorFor(depth - 1, paletteForSheet(sheet))
      )
    );
    y += s.h + 8;
    rowYs.push(y);
    for (const c of visibleChildren(t)) walk(c, depth + 1);
  };
  walk(sheet.rootTopic, 0);
  const fullW = Math.max(...nodes.map((n) => n.x + n.w));
  for (let r = 0; r < rowYs.length - 1; r++)
    lines.push({ x1: -6, y1: rowYs[r]! - 4, x2: fullW + 6, y2: rowYs[r]! - 4 });
  return { nodes, gridLines: lines };
}

// --- grid: level-1 topics as uniform cards, subtrees stacked inside --------
function grid(sheet: Sheet): { nodes: LaidOutNode[]; gridLines: GridLine[] } {
  const nodes: LaidOutNode[] = [];
  const lines: GridLine[] = [];
  const root = sheet.rootTopic;
  const kids = visibleChildren(root);
  const rootS = sizeOf(root, 0);
  const cols = Math.max(1, Math.ceil(Math.sqrt(kids.length)));
  const nRows = Math.ceil(kids.length / cols);
  const gapX = 18;
  const gapY = 18;
  const indent = 20;
  const topY = rootS.h + 24;

  // Measure each cell: the level-1 header with its descendants listed below.
  const cells = kids.map((t) => {
    const rows: { topic: Topic; s: ReturnType<typeof sizeOf>; depth: number }[] = [];
    const walk = (x: Topic, depth: number) => {
      rows.push({ topic: x, s: sizeOf(x, depth ? 2 : 1), depth });
      for (const c of visibleChildren(x)) walk(c, depth + 1);
    };
    walk(t, 0);
    return {
      rows,
      w: Math.max(120, ...rows.map((r) => r.s.w + r.depth * indent)),
      h: rows.reduce((a, r) => a + r.s.h + 6, 0)
    };
  });
  const colW: number[] = [];
  for (let j = 0; j < cols; j++)
    colW.push(Math.max(0, ...cells.filter((_, i) => i % cols === j).map((c) => c.w)));
  const rowH: number[] = [];
  for (let r = 0; r < nRows; r++)
    rowH.push(Math.max(0, ...cells.slice(r * cols, r * cols + cols).map((c) => c.h)));
  const colX = (j: number) => colW.slice(0, j).reduce((a, b) => a + b + gapX, 0);
  const rowY = (r: number) => topY + rowH.slice(0, r).reduce((a, b) => a + b + gapY, 0);
  const fullW = cols ? colX(cols - 1) + (colW[cols - 1] ?? 0) : rootS.w;

  nodes.push(mkNode(root, (fullW - rootS.w) / 2, 0, rootS, 0, 'down', rootColorForSheet(sheet)));
  cells.forEach((cell, i) => {
    const j = i % cols;
    const r = Math.floor(i / cols);
    const color = colorFor(i, paletteForSheet(sheet));
    let y = rowY(r);
    cell.rows.forEach((row, k) => {
      nodes.push(
        mkNode(
          row.topic,
          colX(j) + row.depth * indent,
          y,
          k === 0 ? { ...row.s, w: colW[j]! } : row.s,
          k === 0 ? 1 : 2,
          'down',
          color
        )
      );
      y += row.s.h + 6;
    });
  });
  for (let j = 1; j < cols; j++)
    lines.push({
      x1: colX(j) - gapX / 2,
      y1: topY - 6,
      x2: colX(j) - gapX / 2,
      y2: rowY(nRows - 1) + (rowH[nRows - 1] ?? 0) + 6
    });
  return { nodes, gridLines: lines };
}

/** Connector geometry from the sheet's branch style; each structure family
 * keeps its own default when unset. */
function styleKind(sheet: Sheet, fallback: LaidOutEdge['kind']): LaidOutEdge['kind'] {
  const style = sheet.settings?.branchStyle;
  if (style === 'straight') return 'straight';
  if (style === 'elbow') return 'elbow-h';
  if (style === 'curve') return 'bezier';
  return fallback;
}

/** Edge geometry for connector-based structures. The text-on-lines treatment
 * reshapes the connectors into underlines; only the horizontal structures call
 * this, which is exactly where that treatment applies. */
function branchKind(sheet: Sheet, fallback: LaidOutEdge['kind']): LaidOutEdge['kind'] {
  return isTextOnLines(sheet) ? 'underline' : styleKind(sheet, fallback);
}

export function layoutSheet(sheet: Sheet): Layout {
  applySettings(sheet);
  const s: StructureId = sheet.structure;
  let nodes: LaidOutNode[];
  let edges: LaidOutEdge[] = [];
  let braces: SummaryDeco[] = [];
  let gridLines: GridLine[] = [];
  let kind: LaidOutEdge['kind'] = 'bezier';
  let treeLike = true; // structures that use floating/boundaries/summaries + standard edges

  if (s === 'fishbone.right' || s === 'fishbone.left') {
    ({ nodes, edges } = fishbone(sheet, s.endsWith('.left') ? 'left' : 'right'));
    treeLike = false;
  } else if (s === 'brace.right' || s === 'brace.left') {
    ({ nodes, braces } = braceMap(sheet, s.endsWith('.left') ? 'left' : 'right'));
    treeLike = false;
  } else if (s === 'matrix') {
    ({ nodes, gridLines } = matrix(sheet));
    treeLike = false;
  } else if (s === 'tree-table') {
    ({ nodes, gridLines } = treeTable(sheet));
    treeLike = false;
  } else if (s === 'grid') {
    ({ nodes, gridLines } = grid(sheet));
    treeLike = false;
  } else if (s === 'org.down' || s === 'org.up') {
    nodes = vertical(sheet, s === 'org.up' ? 'up' : 'down');
  } else if (s === 'timeline.h' || s === 'timeline.v') {
    ({ nodes, edges } = timeline(sheet, s.endsWith('.h') ? 'h' : 'v'));
    treeLike = false;
  } else if (s === 'map.balanced') {
    kind = branchKind(sheet, 'bezier');
    nodes = horizontal(sheet, 'balanced');
  } else {
    const left = s.endsWith('.left');
    kind = branchKind(sheet, s.startsWith('map.') ? 'bezier' : 'elbow-h');
    nodes = horizontal(sheet, left ? 'left' : 'right');
  }

  // Floating topics carry their own canvas position and their own subtree, so
  // they belong on every chart type — no structure may silently drop them.
  const floating: LaidOutNode[] = [];
  const floatPalette = paletteForSheet(sheet);
  const autoColorFloat = sheet.settings?.autoColorFloating === true;
  const flexibleFloat = sheet.settings?.flexibleFloatingTopic === true;
  (sheet.floatingTopics ?? []).forEach((f, i) => {
    const start = floating.length;
    placeFloating(f, i, floating, autoColorFloat ? colorFor(i, floatPalette) : FLOAT_COLOR);
    // Each floating subtree dodges the map and the ones already placed, so a
    // growing map pushes them aside instead of growing over them.
    if (flexibleFloat) nudgeClear(floating.slice(start), [...nodes, ...floating.slice(0, start)]);
  });

  nodes.push(...floating);

  // Before the decorations are measured, so a boundary still wraps the branch
  // it encloses after the branch has been moved.
  applyFreePositions(sheet, nodes);

  // Boundaries and summaries are read off the placed nodes, so they work for
  // every chart type — no structure may silently drop them either.

  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Boundaries: a box behind the enclosed children's subtrees.
  const boundaries: BoundaryBox[] = [];
  for (const b of sheet.boundaries ?? []) {
    const ns = b.childIds.flatMap((cid) => {
      const node = byId.get(cid);
      return node
        ? subtreeNodeIds(node.topic)
            .map((id) => byId.get(id)!)
            .filter(Boolean)
        : [];
    });
    const bb = bboxOf(ns);
    if (!bb) continue;
    const pad = 10;
    boundaries.push({
      id: b.id,
      x: bb.minX - pad,
      y: bb.minY - pad,
      w: bb.maxX - bb.minX + 2 * pad,
      h: bb.maxY - bb.minY + 2 * pad,
      title: b.title,
      color: byId.get(b.childIds[0]!)?.color ?? '#8aa'
    });
  }

  // Summaries: a bracket spanning the children, plus the summary topic node.
  const summaries: SummaryDeco[] = [];
  const summaryNodes: LaidOutNode[] = [];
  for (const sm of sheet.summaries ?? []) {
    const ns = sm.childIds.flatMap((cid) => {
      const node = byId.get(cid);
      return node
        ? subtreeNodeIds(node.topic)
            .map((id) => byId.get(id)!)
            .filter(Boolean)
        : [];
    });
    const bb = bboxOf(ns);
    if (!bb) continue;
    const side = (byId.get(sm.childIds[0]!)?.side === 'left' ? 'left' : 'right') as
      'left' | 'right';
    const midY = (bb.minY + bb.maxY) / 2;
    const dir = side === 'right' ? 1 : -1;
    const bx = side === 'right' ? bb.maxX + 12 : bb.minX - 12;
    summaries.push({ id: sm.id, side, x: bx, y1: bb.minY, y2: bb.maxY });
    // The summary topic can hold a branch of its own, growing outward.
    const from = summaryNodes.length;
    const color = SUMMARY_COLOR;
    const cy = placeH(sm.summaryTopic, 2, side, dir, bx + dir * 22, color, { v: 0 }, summaryNodes);
    shiftRange(summaryNodes, from, 0, midY - cy);
  }
  nodes.push(...summaryNodes);

  edges = treeLike
    ? buildEdges(sheet, nodes, kind)
    : // These structures draw their own edges, so the floating subtrees — the
      // only topics they didn't place themselves, along with summary branches —
      // bring only their own.
      [...edges, ...buildEdges(sheet, [...floating, ...summaryNodes], styleKind(sheet, 'bezier'))];
  return normalize({
    nodes,
    edges,
    boundaries,
    summaries,
    braces,
    gridLines,
    width: 0,
    height: 0,
    shiftX: 0,
    shiftY: 0
  });
}

/** Back-compat alias used by tests. */
export const layoutBalanced = (sheet: Sheet): Layout => {
  const nodes = horizontal(sheet, 'balanced');
  return normalize({
    nodes,
    edges: buildEdges(sheet, nodes, 'bezier'),
    boundaries: [],
    summaries: [],
    braces: [],
    gridLines: [],
    width: 0,
    height: 0,
    shiftX: 0,
    shiftY: 0
  });
};

export function edgePath(e: LaidOutEdge): string {
  if (e.kind === 'straight') return `M ${e.x1} ${e.y1} L ${e.x2} ${e.y2}`;
  if (e.kind === 'elbow-h') {
    const mx = (e.x1 + e.x2) / 2;
    return `M ${e.x1} ${e.y1} H ${mx} V ${e.y2} H ${e.x2}`;
  }
  if (e.kind === 'elbow-v') {
    const my = (e.y1 + e.y2) / 2;
    return `M ${e.x1} ${e.y1} V ${my} H ${e.x2} V ${e.y2}`;
  }
  const mx = (e.x1 + e.x2) / 2;
  return `M ${e.x1} ${e.y1} C ${mx} ${e.y1}, ${mx} ${e.y2}, ${e.x2} ${e.y2}`;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * A branch drawn as a closed outline that narrows along its length, from
 * `width` at the parent end to `widthEnd` at the child end.
 *
 * A stroked path is one width from end to end, so a taper can only step once
 * per level and every joint shows. Offsetting the centreline by half the width
 * *at that point* gives the continuous narrowing a drawn branch has, which is
 * the difference between a map that looks drawn and one that looks plotted.
 *
 * Only the curved and straight kinds are shaped this way: offsetting an elbow's
 * right angle is fiddly, and a right-angled chart reads as a wiring diagram
 * anyway. Both widths come from `branchWidth`, so the floor carries over and the
 * narrow end never thins to nothing.
 */
export function taperPath(e: LaidOutEdge, steps = 16): string {
  const w1 = e.width ?? 2.5;
  const w2 = e.widthEnd ?? w1;
  const mx = (e.x1 + e.x2) / 2;
  // A straight edge is the same cubic with its handles on the line, so one
  // sampler covers both kinds. It only needs its two ends, since the normal
  // along a straight run never changes.
  const curved = e.kind === 'bezier';
  const c1x = curved ? mx : e.x1 + (e.x2 - e.x1) / 3;
  const c1y = curved ? e.y1 : e.y1 + (e.y2 - e.y1) / 3;
  const c2x = curved ? mx : e.x1 + (2 * (e.x2 - e.x1)) / 3;
  const c2y = curved ? e.y2 : e.y1 + (2 * (e.y2 - e.y1)) / 3;
  const n = curved ? steps : 1;

  const left: string[] = [];
  const right: string[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const bx = u * u * u * e.x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * e.x2;
    const by = u * u * u * e.y1 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * e.y2;
    let dx = 3 * u * u * (c1x - e.x1) + 6 * u * t * (c2x - c1x) + 3 * t * t * (e.x2 - c2x);
    let dy = 3 * u * u * (c1y - e.y1) + 6 * u * t * (c2y - c1y) + 3 * t * t * (e.y2 - c2y);
    let len = Math.hypot(dx, dy);
    // The tangent vanishes where both handles sit on an endpoint. Falling back
    // to the chord keeps the outline from collapsing to a spike there.
    if (len < 1e-6) {
      dx = e.x2 - e.x1;
      dy = e.y2 - e.y1;
      len = Math.hypot(dx, dy) || 1;
    }
    const h = (w1 + (w2 - w1) * t) / 2 / len;
    const ox = -dy * h;
    const oy = dx * h;
    left.push(`${r2(bx + ox)} ${r2(by + oy)}`);
    right.push(`${r2(bx - ox)} ${r2(by - oy)}`);
  }
  return `M ${left.join(' L ')} L ${right.reverse().join(' L ')} Z`;
}

/** Brace path for a summary, bulging toward the summary node. */
export function summaryPath(s: SummaryDeco): string {
  const tip = s.side === 'right' ? s.x + 16 : s.x - 16;
  const mid = (s.y1 + s.y2) / 2;
  return `M ${s.x} ${s.y1} Q ${tip} ${s.y1}, ${tip} ${mid} Q ${tip} ${s.y2}, ${s.x} ${s.y2}`;
}
