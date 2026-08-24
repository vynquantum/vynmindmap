/**
 * VynMM core data model — the in-memory shape of a `.vmm` workbook.
 *
 * This mirrors the on-disk `content.json` schema (see DESIGN.md §4.3) one-to-one,
 * so (de)serialization is a near-identity transform. The GUI and the AI tooling
 * both operate on a `Workbook`.
 */

// ---------------------------------------------------------------------------
// Manifest (manifest.json inside the .vmm zip)
// ---------------------------------------------------------------------------

export interface Manifest {
  /** Always "vmm". Identifies the container kind. */
  format: 'vmm';
  /** Schema version, "MAJOR.MINOR". See DESIGN.md §7. */
  formatVersion: string;
  /** Producing application name. */
  app: string;
  /** Producing application version. */
  appVersion: string;
  /** ISO-8601 timestamp. */
  created: string;
  /** ISO-8601 timestamp. */
  modified: string;
}

// ---------------------------------------------------------------------------
// Structures (per-sheet layout) — DESIGN.md §5.1
// ---------------------------------------------------------------------------

/** Every valid `structure` id. Runtime list so untrusted input (Markdown
 * frontmatter, `content.json`) can be checked against it, not just cast. */
export const STRUCTURE_IDS = [
  'map.balanced',
  'map.left',
  'map.right',
  'map.underline',
  'logic.right',
  'logic.left',
  'org.down',
  'org.up',
  'tree.right',
  'tree.left',
  'timeline.h',
  'timeline.v',
  'fishbone.right',
  'fishbone.left',
  'matrix',
  'tree-table',
  'grid',
  'brace.right',
  'brace.left'
] as const;

export type StructureId = (typeof STRUCTURE_IDS)[number];

export const isStructureId = (v: unknown): v is StructureId =>
  (STRUCTURE_IDS as readonly unknown[]).includes(v);

/** Visual treatment applied independently from the chart's geometry. */
export type MapPresentation = 'boxed' | 'underline';

// ---------------------------------------------------------------------------
// Styling
// ---------------------------------------------------------------------------

export type TopicShape = 'rounded' | 'rect' | 'ellipse' | 'underline' | 'capsule' | 'none';

export interface FontStyle {
  family?: string;
  size?: number;
  weight?: 'normal' | 'bold';
  style?: 'normal' | 'italic';
  color?: string;
  decoration?: 'none' | 'underline' | 'line-through';
  /** Horizontal alignment of the title inside the topic box. Omit for centred. */
  align?: 'left' | 'center' | 'right';
}

export interface TopicStyle {
  /** Explicit topic width in canvas pixels. Omit to size to the text. */
  width?: number;
  /** Minimum topic height in canvas pixels. Text can still make it taller. */
  minHeight?: number;
  shape?: TopicShape;
  fillColor?: string;
  borderColor?: string;
  borderWidth?: number;
  /** Branch line drawn from this topic to its children. */
  lineColor?: string;
  lineWidth?: number;
  lineTaper?: boolean;
  font?: FontStyle;
}

// ---------------------------------------------------------------------------
// Attachments / decorations
// ---------------------------------------------------------------------------

export type HyperlinkType = 'web' | 'file' | 'topic' | 'email';

export interface Hyperlink {
  type: HyperlinkType;
  /** URL, file path, topic id, or email depending on `type`. */
  value: string;
}

export interface Note {
  /** Plain-text fallback, always present if a note exists. */
  plain: string;
  /** Optional rich representation (HTML/portable JSON); null if none. */
  rich?: string | null;
}

export interface TopicImage {
  /** Path into the zip's resources/ folder. */
  resource: string;
  width?: number;
  height?: number;
}

export interface Attachment {
  /** Path into the zip's resources/ folder. */
  resource: string;
  /** Display name. */
  name: string;
}

export interface Position {
  x: number;
  y: number;
}

// ---------------------------------------------------------------------------
// Topic — the recursive node
// ---------------------------------------------------------------------------

export interface Topic {
  id: string;
  /** Inline-markdown text. */
  title: string;
  /** Optional per-subtree structure override; null inherits the sheet's. */
  structureClass?: StructureId | null;
  collapsed?: boolean;
  /** Explicit canvas position (floating topics / manual layout); null = auto. */
  position?: Position | null;

  children?: Topic[];
  callouts?: Topic[];

  style?: TopicStyle;
  markers?: string[];
  labels?: string[];
  note?: Note | null;
  hyperlink?: Hyperlink | null;
  image?: TopicImage | null;
  attachments?: Attachment[];
}

// ---------------------------------------------------------------------------
// Connectors & groupings
// ---------------------------------------------------------------------------

export interface RelationshipStyle {
  lineColor?: string;
  lineWidth?: number;
  lineShape?: 'curved' | 'straight' | 'elbow';
  arrow?: 'none' | 'end' | 'both';
}

export interface Relationship {
  id: string;
  end1Id: string;
  end2Id: string;
  title?: string;
  style?: RelationshipStyle;
  controlPoints?: Position[] | null;
}

export interface Boundary {
  id: string;
  /** Parent topic whose children the boundary groups. */
  parentId: string;
  /** Ids of the contiguous child topics enclosed. */
  childIds: string[];
  title?: string;
  shape?: 'rounded' | 'rect' | 'scallop' | 'polygon';
  style?: { fillColor?: string; borderColor?: string };
}

export interface Summary {
  id: string;
  parentId: string;
  /** Ids of the contiguous child topics summarized. */
  childIds: string[];
  shape?: 'curly' | 'square' | 'round';
  /** The topic produced by the summary bracket. */
  summaryTopic: Topic;
}

// ---------------------------------------------------------------------------
// Sheet & Workbook
// ---------------------------------------------------------------------------

export interface SheetBackground {
  color?: string;
  image?: string | null;
}

export interface SheetSettings {
  rainbowBranches?: boolean;
  /** Whether each top-level branch uses the active color theme's palette. */
  coloredBranches?: boolean;
  /** Single branch color when coloredBranches is disabled. */
  branchColor?: string;
  /** Width a branch leaves the root at, before any taper. Topics without a
   * line width of their own start from this. */
  branchLineWidth?: number;
  /** Thin each branch as it divides, from `branchLineWidth` at the root toward
   * a hairline it never crosses. Curved and straight branches narrow smoothly
   * along their length; elbowed ones step once per level. Defaults to true; set
   * false for one flat width everywhere. */
  branchTaper?: boolean;
  /** Default font family for topics without a topic-specific override. */
  globalFont?: string;
  /** Node presentation, deliberately separate from chart structure. */
  mapPresentation?: MapPresentation;
  /** With 'underline' presentation, keep a filled color box on the root and the
   * branches directly under it instead of stripping every topic to bare text. */
  boxedLevelOne?: boolean;
  /** Tighten the gaps between topics and between levels. */
  compactMap?: boolean;
  /** Widen every topic to match the widest one, so titles line up in columns. */
  uniformTopicLength?: boolean;
  /** Show each topic's note under its title instead of only the 📝 badge. */
  displayAllNotes?: boolean;
  /** Lines of a shown note painted before the rest is cut off with an ellipsis.
   * Defaults to 4; raise it for maps whose notes carry the detail. */
  noteLines?: number;
  /** Point size a shown note is painted at, 7–28. Defaults to 11 — smaller than
   * the title, since a note is the thing you read second. A bigger note takes
   * more room in its topic; a smaller one fits more of itself in the same box. */
  noteFontSize?: number;
  /** Badge a collapsed branch with the number of topics folded under it,
   * counting every level rather than just its direct children. Defaults to
   * true; set false to keep the plain '+' button. */
  showBranchCount?: boolean;
  /** Wrap long titles onto several lines. Defaults to true; set false to keep
   * every title on one line (explicit newlines still break) and let the topic
   * grow as wide as it needs. */
  wrapText?: boolean;
  /** Give floating topics a palette color instead of the neutral gray. */
  autoColorFloating?: boolean;
  /** Draw relationship lines in their source topic's color. */
  relationLineFollowTopic?: boolean;
  /** Let an attached branch keep an explicit canvas position: dragging one to
   * empty space moves it there instead of detaching it from its parent. */
  freeBranchPosition?: boolean;
  /** Shift floating topics clear of the main map instead of letting it grow
   * over them. */
  flexibleFloatingTopic?: boolean;
  /** Whether topics may be dropped on top of each other. Defaults to true;
   * set false to snap a drop to the nearest free space instead. */
  topicOverlap?: boolean;
  /** Branch line geometry for connector-based structures; each structure
   * family keeps its own default when unset. Vertical charts (org, vertical
   * timeline) support 'straight' and otherwise stay elbowed. */
  branchStyle?: 'curve' | 'straight' | 'elbow';
  /** Default shape for topics without a topic-specific override. */
  defaultShape?: TopicShape;
  [key: string]: unknown;
}

export interface Sheet {
  id: string;
  title: string;
  structure: StructureId;
  theme: string;
  background?: SheetBackground;
  settings?: SheetSettings;

  rootTopic: Topic;
  floatingTopics?: Topic[];
  relationships?: Relationship[];
  boundaries?: Boundary[];
  summaries?: Summary[];
}

export interface Workbook {
  id: string;
  sheets: Sheet[];
  /**
   * Fields from a newer minor format version that this build did not recognize,
   * preserved verbatim so a round-trip through an older app is non-destructive
   * (DESIGN.md §7). Not part of the public schema.
   */
  _unknown?: Record<string, unknown>;
}

/** A fully-loaded `.vmm`: manifest + workbook + raw resource bytes. */
export interface VmmDocument {
  manifest: Manifest;
  workbook: Workbook;
  /** Embedded binary resources, keyed by their in-zip path (e.g. "resources/x.png"). */
  resources: Record<string, Uint8Array>;
}
