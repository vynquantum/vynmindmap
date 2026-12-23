/**
 * Core model construction, traversal, and mutation operations (DESIGN.md §6).
 *
 * Both the GUI and the AI tooling call these. Mutations are performed in place on
 * a `Workbook`; callers own snapshotting/undo. Every operation keeps ids unique
 * and the tree well-formed.
 */

import {
  type Boundary,
  type Relationship,
  type Sheet,
  type StructureId,
  type Summary,
  type Topic,
  type Workbook
} from './types.js';

// ---------------------------------------------------------------------------
// Id generation
// ---------------------------------------------------------------------------

/**
 * Stable, URL-safe unique id. Uses crypto.randomUUID where available (Node 19+,
 * modern browsers / Tauri webview) and falls back to a random string otherwise.
 */
export function newId(prefix = 'id'): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  const uuid =
    g.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${uuid}`;
}

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

export function createTopic(title: string, partial: Partial<Topic> = {}): Topic {
  return { id: newId('t'), title, children: [], ...partial };
}

export function createSheet(title: string, partial: Partial<Sheet> = {}): Sheet {
  const structure: StructureId = partial.structure ?? 'map.balanced';
  return {
    id: newId('sheet'),
    title,
    structure,
    theme: partial.theme ?? 'classic',
    rootTopic: partial.rootTopic ?? createTopic(title),
    ...partial
  };
}

export function createWorkbook(rootTitle = 'Central Topic'): Workbook {
  return {
    id: newId('wb'),
    sheets: [createSheet('Sheet 1', { rootTopic: createTopic(rootTitle) })]
  };
}

// ---------------------------------------------------------------------------
// Traversal
// ---------------------------------------------------------------------------

/** Every topic in a sheet: root subtree, floating subtrees, and summary topics. */
export function* walkSheetTopics(sheet: Sheet): Generator<Topic> {
  yield* walkTopic(sheet.rootTopic);
  for (const f of sheet.floatingTopics ?? []) yield* walkTopic(f);
  for (const s of sheet.summaries ?? []) yield* walkTopic(s.summaryTopic);
}

/** Depth-first walk of a topic, including its children and callouts. */
export function* walkTopic(topic: Topic): Generator<Topic> {
  yield topic;
  for (const c of topic.children ?? []) yield* walkTopic(c);
  for (const c of topic.callouts ?? []) yield* walkTopic(c);
}

/**
 * Topic id → how many topics sit under it, every level down. Counts children
 * only: callouts are annotations hanging off a topic, and collapsing never
 * hides them, so they are not part of what a fold takes away.
 *
 * One pass for the whole sheet rather than a `countDescendants(t)` per topic —
 * the map view needs this for every branch on every frame, and counting each
 * subtree on its own is O(n · depth).
 */
export function subtreeCounts(sheet: Sheet): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (t: Topic): number => {
    let n = 0;
    for (const c of t.children ?? []) n += 1 + walk(c);
    counts.set(t.id, n);
    return n;
  };
  walk(sheet.rootTopic);
  for (const f of sheet.floatingTopics ?? []) walk(f);
  for (const s of sheet.summaries ?? []) walk(s.summaryTopic);
  return counts;
}

export function findTopic(sheet: Sheet, id: string): Topic | undefined {
  for (const t of walkSheetTopics(sheet)) if (t.id === id) return t;
  return undefined;
}

/** Find a topic and its parent (parent is undefined for roots/floating roots). */
export function findWithParent(
  sheet: Sheet,
  id: string
): { topic: Topic; parent?: Topic } | undefined {
  const roots = [sheet.rootTopic, ...(sheet.floatingTopics ?? [])];
  for (const root of roots) {
    if (root.id === id) return { topic: root };
    const found = searchParent(root, id);
    if (found) return found;
  }
  // A summary's own topic is a root like a floating one: no parent to report.
  for (const { summaryTopic } of sheet.summaries ?? []) {
    if (summaryTopic.id === id) return { topic: summaryTopic };
    const found = searchParent(summaryTopic, id);
    if (found) return found;
  }
  return undefined;
}

function searchParent(node: Topic, id: string): { topic: Topic; parent: Topic } | undefined {
  for (const list of [node.children, node.callouts]) {
    for (const child of list ?? []) {
      if (child.id === id) return { topic: child, parent: node };
      const deeper = searchParent(child, id);
      if (deeper) return deeper;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Topic mutations
//
// Create a missing container and read it back in two statements, never
// `(obj.list ??= []).push(x)`. An assignment expression evaluates to the raw
// value assigned, but the app's sheets are Svelte $state proxies that hold
// their own tracked container — so the push would land outside it and the
// change would silently vanish.
// ---------------------------------------------------------------------------

export function addChild(parent: Topic, title: string, partial: Partial<Topic> = {}): Topic {
  const child = createTopic(title, partial);
  parent.children ??= [];
  parent.children.push(child);
  return child;
}

/** Add a floating (unattached) topic at a canvas position. */
export function addFloatingTopic(
  sheet: Sheet,
  title: string,
  position: { x: number; y: number },
  partial: Partial<Topic> = {}
): Topic {
  const topic = createTopic(title, { position, ...partial });
  sheet.floatingTopics ??= [];
  sheet.floatingTopics.push(topic);
  return topic;
}

export function addSibling(
  sheet: Sheet,
  siblingId: string,
  title: string,
  partial: Partial<Topic> = {},
  /** Place the new topic before the given sibling instead of after it. */
  before = false
): Topic {
  const found = findWithParent(sheet, siblingId);
  if (!found?.parent) {
    throw new ModelError(`Cannot add sibling: "${siblingId}" has no parent (is it a root?).`);
  }
  const child = createTopic(title, partial);
  const siblings = found.parent.children!;
  const idx = siblings.findIndex((t) => t.id === siblingId);
  siblings.splice(before ? idx : idx + 1, 0, child);
  return child;
}

/**
 * Slot a new topic between `id` and its parent, carrying `id`'s subtree with it —
 * the "I forgot a level" edit. Roots have no parent to split, so they throw.
 */
export function insertParent(sheet: Sheet, id: string, title: string): Topic {
  const found = findWithParent(sheet, id);
  if (!found?.parent) {
    throw new ModelError(`Cannot insert a parent above "${id}": it has no parent.`);
  }
  const siblings = found.parent.children!;
  const at = siblings.findIndex((t) => t.id === id);
  const parent = createTopic(title);
  siblings.splice(at, 1, parent);
  parent.children = [found.topic];
  // The new topic takes the old one's place in any group that enclosed it.
  for (const group of [...(sheet.boundaries ?? []), ...(sheet.summaries ?? [])]) {
    if (group.parentId !== found.parent.id) continue;
    group.childIds = group.childIds.map((c) => (c === id ? parent.id : c));
  }
  return parent;
}

/**
 * Fold the whole sheet to a depth: level 1 leaves the central topic and its
 * branches showing, level 2 one more, and so on. The root itself always stays
 * open — a map showing nothing but its centre is never what was meant.
 */
export function collapseToLevel(sheet: Sheet, level: number): void {
  const apply = (t: Topic, depth: number): void => {
    if (t.children?.length) t.collapsed = depth >= level;
    for (const c of t.children ?? []) apply(c, depth + 1);
  };
  apply(sheet.rootTopic, 0);
  for (const f of sheet.floatingTopics ?? []) apply(f, 0);
}

export function editText(topic: Topic, title: string): void {
  topic.title = title;
}

export function deleteTopic(sheet: Sheet, id: string): boolean {
  const found = findWithParent(sheet, id);
  if (!found) return false;
  if (!found.parent) {
    // Deleting a summary's topic removes the summary it labels.
    const summary = sheet.summaries?.find((s) => s.summaryTopic.id === id);
    if (summary) {
      removeSummary(sheet, summary.id);
      pruneDanglingConnectors(sheet);
      return true;
    }
    // A floating root can be removed; the central root cannot.
    const floats = sheet.floatingTopics ?? [];
    const idx = floats.findIndex((t) => t.id === id);
    if (idx === -1) throw new ModelError('Cannot delete the central root topic.');
    floats.splice(idx, 1);
  } else {
    removeChildRef(found.parent, id);
  }
  pruneDanglingConnectors(sheet);
  return true;
}

function removeChildRef(parent: Topic, id: string): void {
  for (const key of ['children', 'callouts'] as const) {
    const list = parent[key];
    if (!list) continue;
    const idx = list.findIndex((t) => t.id === id);
    if (idx !== -1) {
      list.splice(idx, 1);
      return;
    }
  }
}

/**
 * Reparent/reorder a topic. `index` inserts at that position among the new
 * parent's children (appends if omitted). Rejects moving a node into its own
 * subtree. A floating root may be moved too: it is detached from
 * `floatingTopics` and attached under the new parent.
 */
export function moveTopic(sheet: Sheet, id: string, newParentId: string, index?: number): void {
  const node = findWithParent(sheet, id);
  if (!node) throw new ModelError(`Move failed: topic "${id}" not found.`);
  const floats = sheet.floatingTopics ?? [];
  const floatIdx = node.parent ? -1 : floats.findIndex((t) => t.id === id);
  if (!node.parent && floatIdx === -1) {
    throw new ModelError('Cannot move the central root topic.');
  }

  const target = findTopic(sheet, newParentId);
  if (!target) throw new ModelError(`Move failed: new parent "${newParentId}" not found.`);
  if (id === newParentId || isDescendant(node.topic, newParentId)) {
    throw new ModelError('Cannot move a topic into itself or its own descendant.');
  }

  if (node.parent) {
    removeChildRef(node.parent, id);
  } else {
    floats.splice(floatIdx, 1);
    delete node.topic.position; // attached topics are laid out automatically
  }
  target.children ??= [];
  const siblings = target.children;
  const at = index === undefined ? siblings.length : Math.max(0, Math.min(index, siblings.length));
  siblings.splice(at, 0, node.topic);
  pruneDanglingConnectors(sheet);
}

/**
 * Detach a topic from its parent and make it a floating topic at the given
 * canvas position (the inverse of attaching via `moveTopic`). Roots and
 * already-floating topics are rejected.
 */
export function detachTopic(sheet: Sheet, id: string, position: { x: number; y: number }): Topic {
  const node = findWithParent(sheet, id);
  if (!node) throw new ModelError(`Detach failed: topic "${id}" not found.`);
  if (!node.parent) throw new ModelError('Topic is already a root/floating topic.');
  removeChildRef(node.parent, id);
  node.topic.position = { ...position };
  sheet.floatingTopics ??= [];
  sheet.floatingTopics.push(node.topic);
  pruneDanglingConnectors(sheet);
  return node.topic;
}

function isDescendant(topic: Topic, candidateId: string): boolean {
  for (const t of walkTopic(topic)) if (t.id === candidateId && t !== topic) return true;
  return false;
}

/**
 * Deep-copy a topic subtree, assigning fresh ids throughout. The input must be
 * a plain (non-proxied) topic; the copy is safe to insert anywhere in any sheet
 * without id collisions — the basis for copy/paste and duplicate.
 */
export function cloneTopicWithNewIds(topic: Topic): Topic {
  const copy = structuredClone(topic);
  for (const t of walkTopic(copy)) t.id = newId('t');
  return copy;
}

export function toggleCollapse(topic: Topic): boolean {
  topic.collapsed = !topic.collapsed;
  return topic.collapsed;
}

// ---------------------------------------------------------------------------
// Connectors & groupings
// ---------------------------------------------------------------------------

export function addRelationship(
  sheet: Sheet,
  end1Id: string,
  end2Id: string,
  title?: string
): Relationship {
  if (!findTopic(sheet, end1Id) || !findTopic(sheet, end2Id)) {
    throw new ModelError('Relationship endpoints must both exist in the sheet.');
  }
  const rel: Relationship = { id: newId('r'), end1Id, end2Id, title };
  sheet.relationships ??= [];
  sheet.relationships.push(rel);
  return rel;
}

export function addBoundary(
  sheet: Sheet,
  parentId: string,
  childIds: string[],
  title?: string
): Boundary {
  validateContiguousChildren(sheet, parentId, childIds, 'boundary');
  const boundary: Boundary = { id: newId('b'), parentId, childIds, title };
  sheet.boundaries ??= [];
  sheet.boundaries.push(boundary);
  return boundary;
}

export function addSummary(
  sheet: Sheet,
  parentId: string,
  childIds: string[],
  summaryTitle: string
): Summary {
  validateContiguousChildren(sheet, parentId, childIds, 'summary');
  const summary: Summary = {
    id: newId('s'),
    parentId,
    childIds,
    summaryTopic: createTopic(summaryTitle)
  };
  sheet.summaries ??= [];
  sheet.summaries.push(summary);
  return summary;
}

function validateContiguousChildren(
  sheet: Sheet,
  parentId: string,
  childIds: string[],
  kind: string
): void {
  const parent = findTopic(sheet, parentId);
  if (!parent) throw new ModelError(`${kind}: parent "${parentId}" not found.`);
  const order = (parent.children ?? []).map((c) => c.id);
  const indices = childIds.map((id) => order.indexOf(id));
  if (indices.some((i) => i === -1)) {
    throw new ModelError(`${kind}: all child ids must be direct children of the parent.`);
  }
  const sorted = [...indices].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]! !== sorted[i - 1]! + 1) {
      throw new ModelError(`${kind}: child ids must form a contiguous range.`);
    }
  }
}

export function removeRelationship(sheet: Sheet, id: string): boolean {
  const before = sheet.relationships?.length ?? 0;
  if (sheet.relationships) sheet.relationships = sheet.relationships.filter((r) => r.id !== id);
  return (sheet.relationships?.length ?? 0) < before;
}

export function removeBoundary(sheet: Sheet, id: string): boolean {
  const before = sheet.boundaries?.length ?? 0;
  if (sheet.boundaries) sheet.boundaries = sheet.boundaries.filter((b) => b.id !== id);
  return (sheet.boundaries?.length ?? 0) < before;
}

export function removeSummary(sheet: Sheet, id: string): boolean {
  const before = sheet.summaries?.length ?? 0;
  if (sheet.summaries) sheet.summaries = sheet.summaries.filter((s) => s.id !== id);
  return (sheet.summaries?.length ?? 0) < before;
}

/** Drop relationships/boundaries/summaries that reference now-missing topics. */
export function pruneDanglingConnectors(sheet: Sheet): void {
  const ids = new Set<string>();
  for (const t of walkSheetTopics(sheet)) ids.add(t.id);

  if (sheet.relationships) {
    sheet.relationships = sheet.relationships.filter((r) => ids.has(r.end1Id) && ids.has(r.end2Id));
  }
  // A boundary or summary shrinks to the members it still has, and goes only
  // when none are left. "Member" means still a child of the group's own parent:
  // a topic moved to another branch has left it, though its id still resolves.
  const stillGroups = (group: Boundary | Summary): boolean => {
    const children = findTopic(sheet, group.parentId)?.children ?? [];
    const kept = group.childIds.filter((c) => children.some((t) => t.id === c));
    if (kept.length < group.childIds.length) group.childIds = kept;
    return kept.length > 0;
  };
  if (sheet.boundaries) sheet.boundaries = sheet.boundaries.filter(stillGroups);
  if (sheet.summaries) sheet.summaries = sheet.summaries.filter(stillGroups);
}

// ---------------------------------------------------------------------------
// Sheet & structure
// ---------------------------------------------------------------------------

export function setStructure(sheet: Sheet, structure: StructureId): void {
  sheet.structure = structure;
}

export function addSheet(workbook: Workbook, title: string, structure?: StructureId): Sheet {
  const sheet = createSheet(title, structure ? { structure } : {});
  workbook.sheets.push(sheet);
  return sheet;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export class ModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelError';
  }
}

/** Assert that all topic ids in the workbook are unique. Returns the dup ids. */
export function findDuplicateIds(workbook: Workbook): string[] {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const sheet of workbook.sheets) {
    for (const t of walkSheetTopics(sheet)) {
      if (seen.has(t.id)) dups.add(t.id);
      seen.add(t.id);
    }
  }
  return [...dups];
}

/** Ensure every topic has an id, assigning fresh ones where missing (in place). */
export function ensureIds(workbook: Workbook): void {
  for (const sheet of workbook.sheets) {
    for (const t of walkSheetTopics(sheet)) {
      if (!t.id) t.id = newId('t');
    }
  }
}
