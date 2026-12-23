import { describe, it, expect } from 'vitest';
import { strToU8, zipSync } from 'fflate';

import {
  addBoundary,
  addChild,
  addSummary,
  createSheet,
  createTopic,
  createWorkbook,
  deleteTopic,
  documentFromFile,
  insertParent,
  markdownToSheet,
  markdownToWorkbook,
  moveTopic,
  opmlToWorkbook,
  readVmm,
  sheetToMarkdown,
  sheetToOpml,
  STRUCTURE_IDS,
  xmindToDocument,
  type Sheet,
  type Topic
} from '../src/index.js';
import { layoutSheet, neighbour } from '../app/src/lib/layout.js';
import { patch } from '../app/src/lib/patch.js';
import { clipText, topicsFromText } from '../app/src/lib/clipboard.js';

/** `title(child, child)`, so a whole tree reads as one line in a failure. */
const shape = (t: Topic): string =>
  t.title + (t.children?.length ? `(${t.children.map(shape).join(', ')})` : '');

function abcd(): Sheet {
  const sheet = createSheet('s');
  sheet.rootTopic.children = ['a', 'b', 'c', 'd'].map((id) => createTopic(id, { id }));
  return sheet;
}

describe('boundaries and summaries follow their members', () => {
  it('shrink when a member is deleted, and go with the last one', () => {
    const sheet = abcd();
    addBoundary(sheet, sheet.rootTopic.id, ['a', 'b']);
    addSummary(sheet, sheet.rootTopic.id, ['a', 'b'], 'sum');
    deleteTopic(sheet, 'a');
    expect(sheet.boundaries![0]!.childIds).toEqual(['b']);
    expect(sheet.summaries![0]!.childIds).toEqual(['b']);
    deleteTopic(sheet, 'b');
    expect(sheet.boundaries).toHaveLength(0);
    expect(sheet.summaries).toHaveLength(0);
  });

  it('let go of a topic moved to another branch', () => {
    const sheet = abcd();
    addBoundary(sheet, sheet.rootTopic.id, ['a', 'b']);
    moveTopic(sheet, 'b', 'd');
    expect(sheet.boundaries![0]!.childIds).toEqual(['a']);
  });

  it('enclose the topic inserted above a member', () => {
    const sheet = abcd();
    addBoundary(sheet, sheet.rootTopic.id, ['a', 'b']);
    const parent = insertParent(sheet, 'a', 'new');
    expect(sheet.boundaries![0]!.childIds).toEqual([parent.id, 'b']);
  });

  it("deletes a summary through its topic, and topics inside a summary's branch", () => {
    const sheet = abcd();
    const sum = addSummary(sheet, sheet.rootTopic.id, ['a', 'b'], 'sum');
    const inner = addChild(sum.summaryTopic, 'inner');
    expect(layoutSheet(sheet).nodes.some((n) => n.id === inner.id)).toBe(true);
    expect(deleteTopic(sheet, inner.id)).toBe(true);
    expect(deleteTopic(sheet, sum.summaryTopic.id)).toBe(true);
    expect(sheet.summaries).toHaveLength(0);
  });
});

describe('markdown written by hand', () => {
  it('nests lists by indent, whatever the step', () => {
    for (const step of ['  ', '   ', '    ', '\t']) {
      const md = `# R\n- a\n${step}- b\n${step}${step}- c\n- d`;
      expect(shape(markdownToSheet(md).rootTopic), JSON.stringify(step)).toBe('R(a(b(c)), d)');
    }
  });

  it('reads ordered lists, plus bullets and rules', () => {
    const root = markdownToSheet('# R\n1. one\n2) two\n   - sub\n\n---\n\n+ three').rootTopic;
    expect(shape(root)).toBe('R(one, two(sub), three)');
    expect(root.children!.some((t) => t.note)).toBe(false);
  });

  it('turns task checkboxes into markers', () => {
    const [todo, done] = markdownToSheet('# R\n- [ ] todo\n- [x] done').rootTopic.children!;
    expect([todo!.title, todo!.markers]).toEqual(['todo', ['task-start']]);
    expect([done!.title, done!.markers]).toEqual(['done', ['task-done']]);
  });

  it('keeps empty titles, a lone quote, and an arrow inside a note', () => {
    const sheet = createSheet('The "best"');
    sheet.rootTopic.children = [createTopic('', { labels: ['a --> b'] }), createTopic('x')];
    const back = markdownToSheet(sheetToMarkdown(sheet));
    expect(back.title).toBe('The "best"');
    expect(back.rootTopic.children!.map((t) => t.title)).toEqual(['', 'x']);
    expect(back.rootTopic.children![0]!.labels).toEqual(['a --> b']);
    expect(topicsFromText(clipText([createTopic('a] -->', { id: 'k' })]))[0]!.id).toBe('k');
  });
});

describe('files from elsewhere', () => {
  it('reads OPML with angle brackets in the text and bad character codes', () => {
    const wb = opmlToWorkbook(
      '<opml><body><outline text="a > b &#x110000;"><outline text="k"/></outline></body></opml>'
    );
    expect(shape(wb.sheets[0]!.rootTopic)).toBe('a > b &#x110000;(k)');
  });

  it('round-trips a sheet through OPML', () => {
    const sheet = markdownToSheet('# R & "D"\n## a <b>\n> note\n> two\n- c');
    const back = opmlToWorkbook(sheetToOpml(sheet)).sheets[0]!.rootTopic;
    expect(shape(back)).toBe(shape(sheet.rootTopic));
    expect(back.children![0]!.note).toEqual({ plain: 'note\ntwo' });
  });

  it('points XMind topic links at the imported topic', () => {
    const attached = [
      { id: 'a', title: 'A', href: 'xmind:#b' },
      { id: 'b', title: 'B' }
    ];
    const content = [{ rootTopic: { id: 'r', title: 'R', children: { attached } } }];
    const bytes = zipSync({ 'content.json': strToU8(JSON.stringify(content)) });
    const [a, b] = xmindToDocument(bytes).workbook.sheets[0]!.rootTopic.children!;
    expect(a!.hyperlink).toEqual({ type: 'topic', value: b!.id });
  });

  it('gives ids to topics that have none, and explains an empty file', () => {
    const file = (content: unknown) =>
      zipSync({
        'manifest.json': strToU8(JSON.stringify({ format: 'vmm', formatVersion: '1.0' })),
        'content.json': strToU8(JSON.stringify(content))
      });
    const noIds = { sheets: [{ rootTopic: { title: 'R', children: [{ title: 'a' }] } }] };
    expect(readVmm(file(noIds)).workbook.sheets[0]!.rootTopic.id).toBeTruthy();
    expect(() => documentFromFile('x.vmm', file({ sheets: [] }))).toThrow(/empty/);
    expect(() => documentFromFile('x.vmm', file({ sheets: [{}] }))).toThrow(/rootTopic/);
  });
});

describe('layout never stacks one topic on another', () => {
  // Deterministic pseudo-random trees: long titles over short children (and the
  // reverse) are what used to push a parent into its neighbour.
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const TITLES = ['a', 'budget 2026', 'A long title that wraps on to several lines. '.repeat(3)];
  const tree = (depth: number): Topic =>
    createTopic(TITLES[Math.floor(rnd() * TITLES.length)]!, {
      children: depth ? Array.from({ length: Math.floor(rnd() * 4) }, () => tree(depth - 1)) : []
    });

  it.each(STRUCTURE_IDS)('%s', (structure) => {
    for (let i = 0; i < 40; i++) {
      const sheet = createWorkbook('R').sheets[0]!;
      sheet.structure = structure;
      sheet.rootTopic = tree(3);
      const { nodes } = layoutSheet(sheet);
      nodes.forEach((p, a) => {
        for (const q of nodes.slice(a + 1)) {
          const w = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
          const h = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
          expect(w > 0.5 && h > 0.5, `map ${i}`).toBe(false);
        }
      });
    }
  });
});

describe('arrow keys on charts without one direction of growth', () => {
  it('reaches every topic of every structure from the central one', () => {
    const wb = markdownToWorkbook('# R\n\n## A\n\n- a1\n- a2\n\n## B\n\n- b1\n\n## C\n\n- c1\n');
    for (const structure of STRUCTURE_IDS) {
      const sheet = wb.sheets[0]!;
      sheet.structure = structure;
      const { nodes } = layoutSheet(sheet);
      const seen = new Set([nodes.find((n) => n.id === sheet.rootTopic.id)!]);
      for (const n of seen) {
        for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
          const next = neighbour(n, nodes, key);
          if (next) seen.add(next);
        }
      }
      expect(seen.size, structure).toBe(nodes.length);
    }
  });
});

describe('patch, which undo is built on', () => {
  it('ends up equal to the source and keeps the objects that did not change', () => {
    const outline = (md: string) => markdownToWorkbook(md);
    const now = outline('# R\n\n## A\n\n- a1\n- a2\n\n## B\n\n- b1\n');
    const past = structuredClone(now);
    const [a, b] = now.sheets[0]!.rootTopic.children!;
    // Move, retitle, restyle, delete and add: everything an edit can do.
    b!.children!.push(a!.children!.shift()!);
    b!.title = 'B2';
    b!.style = { font: { weight: 'bold' } };
    now.sheets[0]!.rootTopic.children!.reverse();
    now.sheets[0]!.settings = { wrapText: true };
    addChild(now.sheets[0]!.rootTopic, 'new');
    patch(now, structuredClone(past));
    expect(now).toEqual(past);
    expect(now.sheets[0]!.rootTopic.children![0]).toBe(a);
  });

  it('holds for random pairs of maps', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const tree = (depth: number): Topic => ({
      ...createTopic(`t${rnd(9)}`),
      id: `id${rnd(40)}`,
      ...(rnd(2) ? { markers: ['star', 'idea'].slice(rnd(3)) } : {}),
      ...(rnd(3) ? {} : { style: { fillColor: `#${rnd(9)}` } }),
      children: depth ? Array.from({ length: rnd(4) }, () => tree(depth - 1)) : []
    });
    for (let i = 0; i < 500; i++) {
      // Ids are unique within a real map, so keep the first topic with each.
      const [from, to] = [0, 0].map(() => {
        const seen = new Set<string>();
        const prune = (t: Topic): Topic => {
          seen.add(t.id);
          t.children = t.children!.filter((c) => !seen.has(c.id) && (prune(c), true));
          return t;
        };
        return prune(tree(3));
      }) as [Topic, Topic];
      const want = structuredClone(to);
      expect(patch(from, to)).toEqual(want);
    }
  });
});
