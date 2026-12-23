# VynMM

An open-source, cross-platform mind-mapping app (Windows / Linux / Mac). Maps are
stored locally as `.vmm` files — your disk, no account, no cloud. Humans edit
them in a visual canvas; LLMs read and write the same maps through a Markdown
lane and an MCP/CLI.

New here? Start with the [**user guide**](docs/user-guide.md) — every feature and
how to reach it. See [DESIGN.md](DESIGN.md) for the full design.

## Download & install

Grab the installer for your OS from the
[**latest release**](https://github.com/vynquantum/vynmindmap/releases/latest):

| OS                    | File                                             |
| --------------------- | ------------------------------------------------ |
| Windows               | `VynMindMap_x.y.z_x64-setup.exe` (or the `.msi`) |
| macOS (Apple Silicon) | `VynMindMap_x.y.z_aarch64.dmg`                   |
| Linux                 | `.AppImage`, `.deb`, or `.rpm`                   |

### "Windows protected your PC" / unknown publisher

The installers are **not code-signed yet**, so Windows and macOS show an
"unknown developer" warning the first time you run them. The app is safe — this
is just the OS noticing there's no paid signing certificate. To proceed:

- **Windows — SmartScreen** ("Windows protected your PC"): click **More info →
  Run anyway**. You can also right-click the downloaded `.msi` → **Properties →
  Unblock → OK** before running it.
- **Windows — Smart App Control** (stricter Win 11 mode, no "Run anyway"): it
  blocks unsigned apps outright. Either build from source (below), or turn Smart
  App Control off in _Windows Security → App & browser control_ (note: it can't
  be re-enabled without reinstalling Windows).
- **macOS — Gatekeeper**: right-click the app → **Open**, then confirm; or allow
  it under _System Settings → Privacy & Security_.

Prefer not to click through a warning? Build it yourself from source — see
[Run it](#run-it) — which never trips SmartScreen.

## Status

- **Milestone 1 — core model + file format** ✅
- **Milestone 2 — app shell + read-only render** ✅ (frontend done; native shell
  builds once Rust is installed)
- **Milestone 3 — interactive editing** ✅ (browser-testable)
- **Phase 2 — AI / LLM lane** ✅ (Markdown lane + CLI + MCP + skill)
- **Full-functional pass** ✅ (all structures, styles, markers, notes, links,
  relationships, an editing inspector, sheet management, undo/redo)

### Editor features

- **Structures**: balanced / left / right maps, logic & tree charts, vertical org
  charts, timelines; others render via a sensible horizontal fallback.
- **Rendering**: per-topic fill/border/shape/font, markers, note/link/image badges,
  labels, cross-topic **relationships** (curved arrows), **boundaries** (group
  outlines), **summaries** (braces + summary topic), and **floating topics**.
  Long titles **word-wrap** into multi-line nodes (explicit newlines supported —
  `Shift+Enter` while renaming); priority markers render as numbered chips.
- **Navigation**: zoom bar (bottom-left) with `Ctrl+=` / `Ctrl+-` / `Ctrl+0`
  shortcuts, a draggable minimap, auto-panning that keeps the keyboard selection
  in view, and **find** (`Ctrl+F`) — type to match topics, `Enter` / `Shift+Enter`
  cycles matches and centers them (expanding collapsed branches).
- **Clipboard**: `Ctrl+C` / `Ctrl+X` / `Ctrl+V` copy/cut/paste whole subtrees
  (fresh ids on paste; paste targets the selected topic, or lands as a floating
  topic), `Ctrl+D` duplicates in place. Works across sheets.
- **Context menu**: right-click a topic (add child/sibling, rename, relate,
  copy/cut/paste, duplicate, collapse, delete) or empty canvas (new floating
  topic, paste here, fit view).
- **Collapsible panels**: the left **outline** and right **style** panels each
  toggle from the toolbar (and the style panel has its own ✕); their state is
  remembered. Collapse both for a full-width canvas.
- **In-app dialogs**: destructive actions (closing a map with unsaved changes,
  deleting a sheet) confirm with an in-app modal rather than a browser popup.
- **Outline panel** (toolbar toggle): a synced tree sidebar — click to select
  and center, chevrons collapse/expand, double-click renames inline.
- **Detach / reattach**: drag a topic onto empty canvas to detach its subtree
  into a floating topic; drag a floating topic onto a node to attach it back.
- **Relationship editing**: double-click a relationship to edit its label;
  select it and drag the blue handle to reshape the curve (persisted in the
  file's `controlPoints`).
- **Autosave** (toolbar toggle): once the map has a file, changes save
  automatically ~1 s after you stop editing.
- **Recent files** on the welcome screen — native paths in the Tauri app,
  writable file handles (IndexedDB) in the browser.
- **Dark mode** (toolbar toggle) for the whole app chrome; the canvas keeps
  the sheet's own theme.
- **Safety**: native saves are atomic (temp file + rename — a crash can't
  corrupt the map); the Tauri app watches the open file and reloads it (or
  warns, if you have unsaved edits) when the CLI / an LLM edits it on disk.
- **Thumbnails**: every save embeds a PNG preview at
  `thumbnails/thumbnail.png` inside the `.vmm` (autosave reuses the last one,
  so background writes stay instant).
- **Big maps stay smooth**: past a few hundred topics the canvas only draws
  what the viewport can see (plus a margin, so panning never shows a gap).
  Exports and thumbnails still render the whole sheet.
- **Inspector** (right panel): edit text, shape, fill/border/text color, full
  **fonts** (family, size, **bold / italic / underline / strikethrough**),
  markers, an **emoji picker**, note, link, labels, the sheet's **structure**,
  and a **theme** (classic / ocean / forest / sunset / lavender / monochrome).
- **Images**: embedded topic images (from the `.vmm` `resources/`) render on nodes.
- **Floating topics**: double-click empty canvas to add one; drag to reposition.
- **Create connectors**: select a topic → **Relate →** then click a target to draw
  a relationship; **Ctrl-click** multiple contiguous siblings → **Add boundary** /
  **Add summary**. Click any relationship/boundary/summary and press `Delete`.
- **Recovery**: unsaved work survives a crash or ⌘Q; the welcome screen offers it back.
- **Templates**: twelve starting points, each in the chart type that suits it.
- **Works offline**: every font the app and its pickers use is bundled with it.
- **Export**: OPML for other outliners; PNG and PDF rasterize the current sheet, SVG saves it as vector art,
  MD writes the whole map back out as Markdown.
- **Drag**: drop on a node's middle to reparent, or near its top/bottom edge to
  reorder as a sibling (blue insertion line). Drop `.vmm`, `.md`, `.opml` or
  `.xmind` files on the window to open them, or to add them to the open map as
  tabs.
- **Sheets**: add (`+`), rename (double-click a tab), delete (`×`), switch.
- **Undo / redo**: `Ctrl+Z` / `Ctrl+Y` (and toolbar `↶ ↷`); `Ctrl+S` saves.
- **Import**: Markdown (`.md`), OPML (`.opml`) and `.xmind` files, from the
  toolbar or by dropping them on the window (import several files
  at once for a tab each).
- **Merge**: fold other maps and outlines into the open map — one tab per
  sheet, colliding ids / resources / tab names renamed instead of dropped.

### M3 — editing

Select a node, then:

| Action            | Shortcut                                                                        |
| ----------------- | ------------------------------------------------------------------------------- |
| Add child         | `Tab`                                                                           |
| Add sibling       | `Enter`                                                                         |
| Rename            | `F2` or double-click                                                            |
| Delete            | `Delete` / `Backspace`                                                          |
| Collapse / expand | `Space` or the `±` toggle                                                       |
| Navigate          | arrow keys                                                                      |
| Reparent          | drag a node onto another                                                        |
| Save              | **Save** button → downloads a `.vmm` (native Save arrives with the Tauri shell) |

A `●` dirty indicator and an unsaved-changes warning on close round it out.

### Phase 2 — AI / LLM lane

LLMs (and humans) author maps as **Markdown**, which converts to/from the canonical
`.vmm`. See [docs/vmm-markdown-format.md](docs/vmm-markdown-format.md).

| Surface       | Where                      | Use                                                                                   |
| ------------- | -------------------------- | ------------------------------------------------------------------------------------- |
| Markdown lane | `src/markdown.ts`          | `.vmm` ⇄ Markdown in code                                                             |
| CLI           | `src/cli.ts`               | `vynmm new / import / export / merge / info`                                          |
| MCP server    | `mcp/server.ts`            | tools: `create_map`, `read_map`, `update_map`, `add_topics`, `merge_maps`, `map_info` |
| Skill         | `skills/create-vmm/`       | teaches any agent to author maps                                                      |
| App           | Import / Export MD / Merge | read `.md`, `.opml`, `.xmind`; round-trip Markdown; combine maps                      |

The round-trip is lossless — styles, images, positions, relationships,
boundaries, summaries and floating topics all survive it. **Merge** puts every
sheet of every input file (`.vmm` and `.md`, mixed) into one workbook as its own
tab, renaming colliding ids, resources and tab titles instead of dropping them.

```bash
npm run vynmm -- new "My Map" -o my.vmm     # CLI
npm run vynmm -- import notes.md -o notes.vmm
npm run vynmm -- export my.vmm              # → Markdown on stdout
npm run vynmm -- merge q1.vmm q2.vmm notes.md -o all.vmm
npm run mcp                                  # start the MCP server (stdio)
```

Register the MCP server in an MCP client with:
`{ "command": "npx", "args": ["tsx", "mcp/server.ts"], "cwd": "<repo>" }`

### M1 — core (`src/`)

The foundation: the data model, the `.vmm` reader/writer, and versioning — pure
logic, runs in Node and in the browser/Tauri webview unchanged.

| Module           | Purpose                                                       |
| ---------------- | ------------------------------------------------------------- |
| `src/types.ts`   | The `Workbook → Sheet → Topic` model (mirrors `content.json`) |
| `src/version.ts` | `formatVersion` parsing, gate, and migration registry         |
| `src/model.ts`   | Factories, traversal, and mutations (add/move/delete/relate…) |
| `src/vmm.ts`     | `.vmm` (zip) read/write via `fflate`                          |

### M2 — app (`app/`, `src-tauri/`)

| Module                           | Purpose                                               |
| -------------------------------- | ----------------------------------------------------- |
| `app/src/lib/layout.ts`          | `map.balanced` layout (pure geometry → boxes + edges) |
| `app/src/lib/MindMapView.svelte` | SVG renderer with pan / zoom                          |
| `app/src/App.svelte`             | Toolbar, sheet tabs, `.vmm` file loader               |
| `src-tauri/`                     | Tauri v2 native shell (Rust) + icons + capabilities   |

The web UI runs in a plain browser **and** inside the Tauri window — identical
code. There is **no server** in the product: the built UI is static files the
native webview loads from disk. Vite's dev server is a development-only tool.

## Run it

You need **Node.js 20+** and **git**. Everything else — Rust, the C/C++ toolchain,
the OS libraries — the setup script installs for you on first run.

**Option A — one command (installs everything, then launches):**

```bash
# Linux / macOS
./scripts/setup.sh            # native app   (installs Rust + OS libs on first run)
./scripts/setup.sh --browser  # web preview  (no Rust needed)
./scripts/setup.sh --build    # package installers instead of launching

# Windows (PowerShell)
.\scripts\setup.ps1            # native app
.\scripts\setup.ps1 -Browser   # web preview
.\scripts\setup.ps1 -Build     # package installers instead of launching
```

If PowerShell refuses to run the script ("running scripts is disabled on this
system" — common when you downloaded the repo as a ZIP), use:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

The scripts use `sudo` (Linux) or `winget` (Windows) to install prerequisites, so
they'll prompt. Everything they install is listed in
[Prerequisites](#prerequisites) if you'd rather do it yourself.

**Option B — manual:**

```bash
npm ci             # exact dependency versions from the committed lockfile
npm run dev        # web preview at http://localhost:5183 (no Rust)
npm run app:dev    # native Tauri app (needs Rust toolchain)
npm run app:build  # package installers → src-tauri/target/release/bundle/
```

The first native build compiles the whole Rust dependency tree and takes several
minutes; later builds are seconds. It needs **network access** — Tauri downloads
its bundler tools (NSIS/WiX on Windows, linuxdeploy for the Linux AppImage) the
first time you package.

### Prerequisites

If you'd rather install them yourself instead of letting the setup script do it:

| OS          | What's needed                                                                                                                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **All**     | [Node.js 20+](https://nodejs.org), and [Rust](https://rustup.rs) for the native app                                                                                                                            |
| **Windows** | [VS C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) ("Desktop development with C++") · WebView2 (preinstalled on Win 11)                                                          |
| **macOS**   | Xcode Command Line Tools — `xcode-select --install`                                                                                                                                                            |
| **Linux**   | `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config` (Debian/Ubuntu names; needs a distro with WebKitGTK 4.1, e.g. Ubuntu 22.04+) |

Full list and other distros: [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

**Where the installers land** after `npm run app:build`, under
`src-tauri/target/release/bundle/`: `nsis/` + `msi/` on Windows, `dmg/` +
`macos/` on macOS, `deb/` + `rpm/` + `appimage/` on Linux.

Once open, click an **example** button (rich / minimal / structures) or **Open
.vmm…** to load a file, then scroll to zoom and drag to pan.

## The `.vmm` file

A `.vmm` is a ZIP archive (the same idea as `.docx` or `.odt`):

```
mymap.vmm
├── manifest.json    # { format, formatVersion, app, timestamps }
├── content.json     # the workbook: sheets, topics, relationships, …
└── resources/       # embedded images / attachments
```

## Develop

```bash
npm install
npm test            # vitest — round-trip, version, and model tests
npm run typecheck   # tsc --noEmit
npm run examples    # regenerate examples/*.vmm
```

## Example

```ts
import { createWorkbook, addChild, writeVmm, readVmm } from 'vynmm-core';

const wb = createWorkbook('My Map');
addChild(wb.sheets[0].rootTopic, 'First idea');

const bytes = writeVmm(wb); // → .vmm file bytes (write to disk)
const { workbook } = readVmm(bytes); // ← parse a .vmm back into the model
```

## Next

- **Native shell** — install Rust, then `npm run app:dev` for the desktop window
  - native Open/Save dialogs
- **M4** — breadth (more structures, styles, markers, relationships, …)
- **Phase 2** — Markdown lane + MCP/CLI for LLMs

## License

[MIT](LICENSE) © VynQuantum
