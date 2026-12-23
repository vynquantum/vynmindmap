/**
 * Starter maps for the welcome screen.
 *
 * A blank canvas is the hardest way to start a map, so the common shapes ship
 * with the app — each in the chart type that suits it, not a mind map every time. They are written as Markdown — the same lane the CLI and the AI
 * tools use — so adding one is editing a string, not building topics by hand.
 */

import { markdownToWorkbook, type StructureId, type Workbook } from '../../../src/index.js';

export interface Template {
  id: string;
  title: string;
  /** One line under the title on the welcome card. */
  note: string;
  markdown: string;
}

export const TEMPLATES: Template[] = [
  {
    id: 'meeting',
    title: 'Meeting notes',
    note: 'agenda · decisions · actions',
    markdown: `---
title: Meeting notes
structure: map.balanced
theme: classic
---

# Meeting notes

## Agenda

- First item
- Second item

## Attendees

- Someone
- Someone else

## Decisions

- What we agreed

## Action items

- [ ] Who does what, by when
- [ ] The next one

## Parking lot

- Raised, not settled
`
  },
  {
    id: 'project',
    title: 'Project plan',
    note: 'goals · scope · milestones · risks',
    markdown: `---
title: Project plan
structure: map.balanced
theme: ocean
---

# Project plan

## Goal

The one sentence this project is for.

## Scope

- In scope
- Out of scope

## Milestones

- M1 — first usable version
- M2 — feature complete
- M3 — shipped

## Risks

- What could go wrong
  - The answer to it

## Team

- Who owns which part
`
  },
  {
    id: 'weekly',
    title: 'Weekly planner',
    note: 'a column a day, with tasks to tick off',
    markdown: `---
title: Weekly planner
structure: matrix
theme: forest
---

# This week

## Monday

- [ ] The one thing that matters most
- [ ] Something small

## Tuesday

- [ ] Task

## Wednesday

- [ ] Task

## Thursday

- [ ] Task

## Friday

- [ ] Task
- [ ] Look back, plan next week
`
  },
  {
    id: 'brainstorm',
    title: 'Brainstorm',
    note: 'who · what · why · when · where · how',
    markdown: `---
title: Brainstorm
structure: map.balanced
theme: sunset
settings: {"branchStyle":"curve","defaultShape":"capsule"}
---

# The idea

## Why

- The problem it solves

## Who

- Who it is for

## What

- What it does

## How

- The first step

## When

- By when

## Where

- Where it happens
`
  },
  {
    id: 'okr',
    title: 'Goals & key results',
    note: 'objectives, each with results to measure',
    markdown: `---
title: Goals & key results
structure: logic.right
theme: ocean
---

# This quarter

## Objective one

What will be true when this works?

- Key result — from X to Y
- Key result — from X to Y

## Objective two

- Key result — from X to Y
- Key result — from X to Y

## Objective three

- Key result — from X to Y
`
  },
  {
    id: 'roadmap',
    title: 'Roadmap',
    note: 'milestones along a timeline',
    markdown: `---
title: Roadmap
structure: timeline.h
theme: ocean
---

# Roadmap

## Q1 — Foundations

- What ships
- What it unlocks

## Q2 — First release

- What ships

## Q3 — Growth

- What ships
- What we learn

## Q4 — Scale

- What ships
`
  },
  {
    id: 'retro',
    title: 'Retrospective',
    note: 'went well · to fix · actions',
    markdown: `---
title: Retrospective
structure: matrix
theme: classic
---

# Retrospective

## What went well

- Keep doing this

## What didn't

- The honest one

## Ideas

- Worth trying next time

## Actions

- [ ] One owner each, or it doesn't happen
`
  },
  {
    id: 'decision',
    title: 'Decision',
    note: 'options weighed against criteria',
    markdown: `---
title: Decision
structure: org.down
theme: earth
---

# The decision to make

## Criteria

- What actually matters here

## Option A

- Pro
- Con

## Option B

- Pro
- Con

## Chosen

Why this one, so the reasoning survives the meeting.
`
  },
  {
    id: 'swot',
    title: 'SWOT',
    note: 'strengths · weaknesses · opportunities · threats',
    markdown: `---
title: SWOT
structure: grid
theme: classic
---

# SWOT

## Strengths

- Ours, today

## Weaknesses

- Ours, today

## Opportunities

- Outside, ahead

## Threats

- Outside, ahead
`
  },
  {
    id: 'rootcause',
    title: 'Root cause',
    note: 'a fishbone from causes to the problem',
    markdown: `---
title: Root cause
structure: fishbone.right
theme: berry
---

# The problem

## People

- Cause
  - Why?

## Process

- Cause
  - Why?

## Tools

- Cause

## Materials

- Cause

## Environment

- Cause

## Measurement

- Cause
`
  },
  {
    id: 'orgchart',
    title: 'Org chart',
    note: 'teams and who leads them',
    markdown: `---
title: Org chart
structure: org.down
theme: obsidian
---

# Name — Lead

## Product

- Name — role
- Name — role

## Engineering

- Name — role
- Name — role

## Operations

- Name — role
`
  },
  {
    id: 'study',
    title: 'Study notes',
    note: 'concepts · definitions · questions',
    markdown: `---
title: Study notes
structure: tree.right
theme: forest
---

# Subject

## Key concepts

- Concept
  - What it means
  - Why it matters

## Definitions

- Term — meaning

## Examples

- Worked example

## Open questions

- Ask about this
`
  }
];

/** The chart a template opens as, for the drawing on its card. */
export const templateStructure = (t: Template): StructureId =>
  (/^structure: (\S+)$/m.exec(t.markdown)?.[1] ?? 'map.balanced') as StructureId;

/** Build a fresh workbook from a template id, or null if there is no such id. */
export function templateWorkbook(id: string): Workbook | null {
  const t = TEMPLATES.find((t) => t.id === id);
  return t ? markdownToWorkbook(t.markdown) : null;
}
