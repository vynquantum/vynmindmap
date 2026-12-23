<script lang="ts">
  import { onMount } from 'svelte';
  import type { ReadResult, Workbook, Sheet, Topic, VmmDocument } from '../../src/index.js';
  import {
    createWorkbook,
    writeVmm,
    workbookToMarkdown,
    documentFromFile,
    findTopic,
    addSheet,
    mergeDocuments,
    newDocument,
    sheetToOpml,
    walkSheetTopics
  } from '../../src/index.js';
  import {
    isTauri,
    basename,
    nativeSaveDialog,
    nativeOpenDialog,
    nativeOpenManyDialog,
    nativeWrite,
    nativeRead,
    nativeModifiedMs,
    getOpenedFile,
    onOpenFile,
    onFileDrop,
    onWindowClose,
    exportFile,
    keys,
    hasFilePicker,
    hasOpenPicker,
    browserSavePicker,
    browserOpenPicker,
    browserWriteHandle,
    browserDownload,
    checkForUpdate,
    checkForUpdateDetailed,
    openExternal,
    type UpdateInfo,
    type FsFileHandle,
    openPresenterWindow
  } from './lib/platform.js';
  import {
    getRecents,
    addRecentPath,
    addRecentHandle,
    removeRecent,
    type RecentEntry
  } from './lib/recents.js';
  import { saveDraft, loadDraft, clearDraft, type Draft } from './lib/draft.js';
  import { mimeForPath } from './lib/images.js';
  import { patch } from './lib/patch.js';
  import { modalOpen } from './lib/a11y.js';
  import MindMapView from './lib/MindMapView.svelte';
  import Inspector from './lib/Inspector.svelte';
  import OutlinePanel from './lib/OutlinePanel.svelte';
  import ConfirmHost from './lib/ConfirmHost.svelte';
  import ShortcutsDialog from './lib/ShortcutsDialog.svelte';
  import { confirmDialog, confirmStore } from './lib/confirm.svelte.js';
  import { TEMPLATES, templateStructure, templateWorkbook } from './lib/templates.js';
  import { STRUCTURE_PREVIEWS } from './lib/structurePreviews.js';
  import Icon from './lib/Icon.svelte';
  import iconUrl from '../../app-icon.png';
  import markUrl from './logo-mark.png';

  let exportOpen = $state(false);
  const SAMPLES = [
    { id: 'rich', title: 'Project Plan', note: 'styles · relationships · sheets' },
    { id: 'minimal', title: 'Hello VynMindMap', note: 'a tiny starter map' },
    { id: 'structures', title: 'Structures', note: 'every layout type' }
  ];

  let workbook = $state<Workbook | null>(null);
  let resources = $state<Record<string, Uint8Array>>({});
  let fileName = $state<string>('');
  let currentPath = $state<string | null>(null); // native path of the open file, if any
  // Browser (File System Access API) handle of the open file. Held so "Save"
  // writes back silently; only "Save As" re-prompts. Not reactive — no UI
  // reads it directly.
  let fileHandle: FsFileHandle | null = null;
  // Set when the browser refuses to write even a freshly picked file (the
  // site's "edit files" permission is blocked). While set, plain Save skips
  // the picker (which would create junk empty files) and downloads instead;
  // Save As still tries the picker so the user can test after unblocking.
  let directWriteBlocked = false;
  let activeSheet = $state(0);
  let dirty = $state(false);
  let created = ''; // when this map was first made; carried through every save
  let error = $state<string>('');
  let warning = $state<string>('');
  let view = $state<MindMapView | null>(null);
  let viewportEl = $state<HTMLDivElement | null>(null);

  // --- undo / redo history (snapshots of the whole workbook) ---------------
  // Snapshots are JSON strings in a plain (non-reactive) array: strings are
  // compact, never get wrapped in reactivity proxies, and each entry GCs as
  // one unit — much lighter than 100 live deep-cloned object graphs.
  let history: string[] = [];
  let histIndex = $state(-1);
  let histLen = $state(0);
  let lastPush = 0;
  const canUndo = $derived(histIndex > 0);
  const canRedo = $derived(histIndex >= 0 && histIndex < histLen - 1);

  function snapshotStr(): string {
    return JSON.stringify($state.snapshot(workbook));
  }

  function resetHistory() {
    clearTimeout(snapTimer);
    snapTimer = undefined;
    history = workbook ? [snapshotStr()] : [];
    histIndex = workbook ? 0 : -1;
    histLen = history.length;
    lastPush = 0;
  }

  function focus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  /** Keep the current sheet's tab on screen once the strip starts scrolling. */
  function revealTab(node: HTMLElement, active: boolean) {
    const show = (on: boolean) => {
      if (on) node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    show(active);
    return { update: show };
  }

  // Counts edits, so a save can tell whether the map moved on while it was
  // being written. `docId` does the same for the map itself being replaced.
  let revision = 0;
  let docId = 0;

  let snapTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Record an edit. The snapshot itself is taken a moment later: copying the
   * whole workbook is the slow part of an edit on a big map, and doing it here
   * would make every keystroke and drop wait for it. Anything that reads the
   * history calls `flushSnapshot` first.
   */
  function markDirty() {
    dirty = true;
    revision++;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(flushSnapshot, 150);
    scheduleAutosave();
  }

  function flushSnapshot() {
    if (snapTimer === undefined) return;
    clearTimeout(snapTimer);
    snapTimer = undefined;
    if (!workbook) return;
    const snap = snapshotStr();
    const now = Date.now();
    // Coalesce a burst of rapid edits into one step — but only at the head of
    // the history (never clobber redo states) and never over the baseline
    // snapshot at index 0, or undo-to-original would be lost.
    if (now - lastPush < 400 && histIndex === history.length - 1 && histIndex > 0) {
      history[histIndex] = snap;
    } else {
      history = history.slice(0, histIndex + 1);
      history.push(snap);
      if (history.length > 100) history.shift();
      histIndex = history.length - 1;
    }
    histLen = history.length;
    lastPush = now;
    scheduleDraft();
  }

  function restore(index: number) {
    const snap = history[index];
    if (!snap) return;
    const past = JSON.parse(snap) as Workbook;
    if (workbook) patch(workbook, past);
    else workbook = past;
    histIndex = index;
    activeSheet = Math.min(activeSheet, workbook.sheets.length - 1);
    // Keep the selection while the topic is still there: undoing a colour
    // shouldn't also close the panel you were picking it in.
    if (selectedId && !findTopic(workbook.sheets[activeSheet]!, selectedId)) selectedId = null;
    dirty = true;
    revision++;
    scheduleAutosave();
    scheduleDraft();
  }
  function undo() {
    flushSnapshot();
    if (canUndo) restore(histIndex - 1);
  }
  function redo() {
    flushSnapshot();
    if (canRedo) restore(histIndex + 1);
  }

  // --- crash recovery --------------------------------------------------------
  let draft = $state.raw<Draft | null>(null); // found at startup, offered on the welcome screen
  let draftTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Keep a copy of the unsaved map, at most every couple of seconds.
   * ponytail: one slot, so nothing is kept while an older copy still waits for
   * an answer; key the store by map if that ever proves too little.
   */
  function scheduleDraft() {
    if (draft) return;
    draftTimer ??= setTimeout(() => {
      draftTimer = undefined;
      const content = history[histIndex];
      if (!dirty || !content) return;
      void saveDraft({
        when: Date.now(),
        fileName,
        path: currentPath,
        handle: fileHandle,
        content,
        resources: $state.snapshot(resources) as Record<string, Uint8Array>
      });
    }, 2000);
  }

  /** The open map is safe on disk, or the user let it go. */
  function dropDraft() {
    clearTimeout(draftTimer);
    draftTimer = undefined;
    if (!draft) void clearDraft(); // an unanswered copy belongs to another map
  }

  function dismissDraft() {
    draft = null;
    dropDraft();
    if (dirty) scheduleDraft();
  }

  async function recoverDraft(d: Draft) {
    if (!(await okToDiscard())) return;
    draft = null;
    adopt(JSON.parse(d.content) as Workbook, d.resources, d.fileName, d.path, d.handle);
    dirty = true;
    startWatch();
    queueFit();
  }

  /** True when the open map can be let go: nothing unsaved, or the user agrees. */
  async function okToDiscard(): Promise<boolean> {
    if (!workbook || !dirty) return true;
    const ok = await confirmDialog({
      title: 'Discard unsaved changes?',
      message: `“${fileName}” has changes that haven't been saved. They will be lost.`,
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      danger: true
    });
    if (ok) dropDraft();
    return ok;
  }

  // --- preferences (persisted) ----------------------------------------------
  let theme = $state(localStorage.getItem('vynmm.theme') === 'dark' ? 'dark' : 'light');
  $effect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('vynmm.theme', theme);
  });

  let showOutline = $state(localStorage.getItem('vynmm.outline') === '1');
  $effect(() => {
    localStorage.setItem('vynmm.outline', showOutline ? '1' : '0');
  });

  // Inspector (right sidebar) visibility — defaults to open on first run, then
  // remembers the user's choice so it stays out of the way once collapsed.
  let showInspector = $state(localStorage.getItem('vynmm.inspector') !== '0');
  $effect(() => {
    localStorage.setItem('vynmm.inspector', showInspector ? '1' : '0');
  });

  let zenMode = $state(false);
  let shortcutsOpen = $state(false);
  let presenterMode = $state(false);
  let isPresenterWindow = $state(window.location.search.includes('presenter=true'));
  let currentTitle = $state('No topic selected');
  let currentNote = $state('');
  let isEditingNote = $state(false);
  let nextTitle = $state('');
  let currentIndex = $state(0);
  let totalTopics = $state(0);
  let timerText = $state('00:00');
  let clockText = $state('00:00:00');
  let bc = $state<BroadcastChannel | null>(null);

  function getPresentationOrder(): string[] {
    if (!sheet) return [];
    const order: string[] = [];

    function walk(topic: Topic) {
      order.push(topic.id);
      if (topic.children) {
        for (const child of topic.children) {
          walk(child);
        }
      }
    }

    walk(sheet.rootTopic);

    if (sheet.floatingTopics) {
      for (const float of sheet.floatingTopics) {
        walk(float);
      }
    }

    return order;
  }

  function sendPresenterUpdate() {
    if (bc && workbook) {
      const ids = getPresentationOrder();
      const idx = selectedId ? ids.indexOf(selectedId) : -1;
      const nextId = idx >= 0 && idx < ids.length - 1 ? ids[idx + 1] : null;
      const nextTopic = nextId ? findTopic(sheet!, nextId) : null;

      bc.postMessage({
        action: 'update',
        title: selectedTopic?.title ?? 'No topic selected',
        note: selectedTopic?.note?.plain ?? '',
        index: idx >= 0 ? idx + 1 : 0,
        total: ids.length,
        nextTitle: nextTopic?.title ?? 'End of presentation'
      });
    }
  }

  function uncollapseAncestors(sheet: Sheet, targetId: string): boolean {
    let modified = false;

    function walk(topic: Topic): boolean {
      if (topic.id === targetId) {
        return true;
      }
      if (topic.children) {
        for (const child of topic.children) {
          if (walk(child)) {
            if (topic.collapsed) {
              topic.collapsed = false;
              modified = true;
            }
            return true;
          }
        }
      }
      return false;
    }

    walk(sheet.rootTopic);

    if (sheet.floatingTopics) {
      for (const float of sheet.floatingTopics) {
        if (walk(float)) {
          return modified;
        }
      }
    }

    return modified;
  }

  function formatMarkdownNotes(text: string): string {
    if (!text) return '';
    const safeText = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const lines = safeText.split('\n');
    return lines
      .map((line) => {
        if (line.trim().startsWith('- ') || line.trim().startsWith('* ')) {
          return `<li style="margin-left: 20px; margin-bottom: 8px;">${line.trim().slice(2)}</li>`;
        }
        return `<p style="margin: 0 0 12px 0;">${line}</p>`;
      })
      .join('');
  }

  async function openPresenterNotes() {
    await openPresenterWindow();
  }

  async function togglePresenterMode() {
    if (presenterMode) {
      exitPresenterMode();
    } else {
      await openPresenterNotes();
      presenterMode = true;
      zenMode = true;
    }
  }

  function exitPresenterMode() {
    presenterMode = false;
    zenMode = false;
    if (bc) {
      bc.postMessage({ action: 'close' });
    }
  }

  function presentNext() {
    if (!sheet) return;
    const ids = getPresentationOrder();
    if (!ids.length) return;
    if (!selectedId) {
      selectedId = ids[0] ?? null;
    } else {
      const idx = ids.indexOf(selectedId);
      if (idx >= 0 && idx < ids.length - 1) {
        selectedId = ids[idx + 1]!;
      }
    }
    if (selectedId) {
      const modified = uncollapseAncestors(sheet, selectedId);
      if (modified) {
        markDirty();
      }
      view?.centerOn(selectedId);
    }
  }

  function presentPrev() {
    if (!sheet) return;
    const ids = getPresentationOrder();
    if (!ids.length) return;
    if (!selectedId) {
      selectedId = ids[ids.length - 1] ?? null;
    } else {
      const idx = ids.indexOf(selectedId);
      if (idx > 0) {
        selectedId = ids[idx - 1]!;
      }
    }
    if (selectedId) {
      const modified = uncollapseAncestors(sheet, selectedId);
      if (modified) {
        markDirty();
      }
      view?.centerOn(selectedId);
    }
  }

  onMount(() => {
    (window as any).presentNext = presentNext;
    (window as any).presentPrev = presentPrev;
    (window as any).exitPresenterMode = exitPresenterMode;

    bc = new BroadcastChannel('vynmm-presenter');

    if (isPresenterWindow) {
      bc.onmessage = (e) => {
        if (e.data.action === 'update') {
          if (currentTitle !== e.data.title) {
            isEditingNote = false;
          }
          currentTitle = e.data.title;
          if (!isEditingNote) {
            currentNote = e.data.note;
          }
          currentIndex = e.data.index;
          totalTopics = e.data.total;
          nextTitle = e.data.nextTitle;
        } else if (e.data.action === 'close') {
          window.close();
        }
      };

      bc.postMessage({ action: 'request_init' });

      const startTime = Date.now();
      const interval = setInterval(() => {
        const diff = Math.floor((Date.now() - startTime) / 1000);
        const mins = Math.floor(diff / 60)
          .toString()
          .padStart(2, '0');
        const secs = (diff % 60).toString().padStart(2, '0');
        timerText = `${mins}:${secs}`;
      }, 1000);

      const clockInterval = setInterval(() => {
        const now = new Date();
        clockText = now.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        });
      }, 1000);

      const handleKeyDown = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) {
          return;
        }

        if (e.key === 'PageDown' || e.key === 'ArrowRight' || e.key === ' ') {
          e.preventDefault();
          bc?.postMessage({ action: 'next' });
        } else if (e.key === 'PageUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          bc?.postMessage({ action: 'prev' });
        }
      };

      window.addEventListener('keydown', handleKeyDown);

      window.onbeforeunload = () => {
        bc?.postMessage({ action: 'exit' });
      };

      return () => {
        clearInterval(interval);
        clearInterval(clockInterval);
        window.removeEventListener('keydown', handleKeyDown);
        bc?.close();
      };
    } else {
      bc.onmessage = (e) => {
        if (e.data.action === 'next') {
          presentNext();
        } else if (e.data.action === 'prev') {
          presentPrev();
        } else if (e.data.action === 'exit') {
          exitPresenterMode();
        } else if (e.data.action === 'request_init') {
          sendPresenterUpdate();
        } else if (e.data.action === 'edit_note') {
          if (selectedTopic) {
            if (!selectedTopic.note) {
              selectedTopic.note = { plain: e.data.note };
            } else {
              selectedTopic.note.plain = e.data.note;
            }
            markDirty();
          }
        }
      };

      return () => {
        bc?.close();
      };
    }
  });

  $effect(() => {
    selectedTopic;
    if (presenterMode) {
      sendPresenterUpdate();
    }
  });

  $effect(() => {
    if (!zenMode && presenterMode) {
      exitPresenterMode();
    }
  });

  // --- autosave ---------------------------------------------------------------
  let autosave = $state(localStorage.getItem('vynmm.autosave') === '1');
  $effect(() => {
    localStorage.setItem('vynmm.autosave', autosave ? '1' : '0');
  });
  let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleAutosave() {
    if (!autosave) return;
    if (!currentPath && !fileHandle) return; // nowhere to save silently yet
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      // Never over someone else's edits: the banner has to be answered first.
      if (dirty && workbook && !extChange) save(false, true);
    }, 1200);
  }

  // --- external-change watch (Tauri) -----------------------------------------
  // The CLI and MCP server edit .vmm files directly; poll the open file's
  // mtime so those edits show up instead of being silently overwritten.
  let extChange = $state(false);
  let watchTimer: ReturnType<typeof setInterval> | undefined;
  let watchedPath: string | null = null;
  let lastMtime: number | null = null;

  function stopWatch() {
    if (watchTimer) clearInterval(watchTimer);
    watchTimer = undefined;
    watchedPath = null;
    lastMtime = null;
    extChange = false;
  }

  function startWatch() {
    if (!isTauri() || !currentPath) {
      stopWatch();
      return;
    }
    if (watchedPath === currentPath) return; // already watching this file
    stopWatch();
    const path = currentPath;
    watchedPath = path;
    nativeModifiedMs(path).then((m) => {
      if (watchedPath === path) lastMtime = m;
    });
    watchTimer = setInterval(async () => {
      if (watchedPath !== path || saving) return;
      const m = await nativeModifiedMs(path);
      // Re-checked after the wait: our own save may have started or finished.
      if (watchedPath !== path || saving) return;
      if (m === null || lastMtime === null || m <= lastMtime) return;
      lastMtime = m;
      if (dirty) {
        extChange = true;
        return;
      } // don't clobber unsaved edits
      await openNativePath(path, true); // clean → just pick up the external changes
    }, 2000);
  }

  // --- recent files -----------------------------------------------------------
  let recents = $state<RecentEntry[]>([]);
  async function refreshRecents() {
    recents = await getRecents();
  }

  function relTime(when: number): string {
    const s = Math.max(0, (Date.now() - when) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  }

  async function openRecent(r: RecentEntry) {
    if (!(await okToDiscard())) return;
    let ok = false;
    if (r.kind === 'path' && r.path) {
      ok = await openNativePath(r.path);
    } else if (r.kind === 'handle' && r.handle) {
      const h = r.handle;
      ok = await load(
        r.name,
        async () => {
          // Ask for readwrite up front (we're inside the click gesture) so later
          // saves are silent; settle for read-only if the user declines.
          if (
            h.requestPermission &&
            (await h.requestPermission({ mode: 'readwrite' })) !== 'granted' &&
            (await h.requestPermission({ mode: 'read' })) !== 'granted'
          ) {
            throw new Error('permission denied');
          }
          return fileBytes(await h.getFile());
        },
        { handle: h }
      );
    }
    if (!ok) dropRecent(r);
  }

  async function dropRecent(r: RecentEntry) {
    await removeRecent(r);
    refreshRecents();
  }

  let selectedId = $state<string | null>(null);
  let update = $state<UpdateInfo | null>(null);
  // Manual "check for updates" feedback (the startup check is silent).
  let checkingUpdate = $state(false);
  let updateMsg = $state('');

  async function checkUpdatesNow() {
    checkingUpdate = true;
    updateMsg = '';
    const r = await checkForUpdateDetailed();
    checkingUpdate = false;
    if (r.kind === 'update') {
      update = { version: r.version, url: r.url };
    } else if (r.kind === 'current') {
      updateMsg = `You're on the latest version (v${r.version}).`;
    } else if (r.kind === 'unsupported') {
      updateMsg = "You're running the web version, which is always up to date.";
    } else {
      updateMsg = `Couldn't check for updates: ${r.message}.`;
    }
  }

  const sheet = $derived<Sheet | null>(
    workbook && workbook.sheets[activeSheet] ? workbook.sheets[activeSheet]! : null
  );

  const selectedTopic = $derived(
    sheet && selectedId ? (findTopic(sheet, selectedId) ?? null) : null
  );

  let selection = $state<string[]>([]);
  // One walk for the lot: looking each one up would search the whole map per topic.
  function topicsWithIds(s: Sheet, ids: Set<string>): Topic[] {
    return [...walkSheetTopics(s)].filter((t) => ids.has(t.id));
  }
  const selectedTopics = $derived(
    sheet && selection.length > 1
      ? topicsWithIds(sheet, new Set(selection))
      : selectedTopic
        ? [selectedTopic]
        : []
  );

  let fileInput = $state<HTMLInputElement>();

  async function onPick(e: Event) {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = ''; // let the same file be picked again
    if (f) await load(f.name, () => fileBytes(f));
  }

  async function loadExample(name: string) {
    if (!(await okToDiscard())) return;
    await load(name, async () => {
      const res = await fetch(`/${name}`);
      if (!res.ok) throw new Error(`${name} is not available (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    });
  }

  const IMPORTABLE = /\.(md|markdown|txt|opml|xmind)$/i;
  const fileBytes = async (f: File) => new Uint8Array(await f.arrayBuffer());

  /** Make a workbook the open map, clean and with a history of its own. */
  function adopt(
    wb: Workbook | null,
    res: Record<string, Uint8Array> = {},
    name = '',
    path: string | null = null,
    handle: FsFileHandle | null = null
  ) {
    docId++;
    clearTimeout(autosaveTimer);
    error = '';
    warning = '';
    workbook = wb;
    resources = res;
    fileName = name;
    currentPath = path;
    fileHandle = handle;
    created = new Date().toISOString();
    activeSheet = 0;
    selectedId = null;
    dirty = false;
    extChange = false;
    resetHistory();
  }

  /**
   * Open any file the app can read, picked by extension. A map from another
   * format opens as a new, unsaved document: Save must ask where to put it
   * rather than write a .vmm over somebody's outline.
   *
   * The current map is replaced only once the new one has been read, so a file
   * that won't open costs nothing. `reload` is the same file read again after
   * an outside edit, which keeps the tab, selection and view where they were.
   */
  async function load(
    name: string,
    read: () => Promise<Uint8Array>,
    at: { path?: string | null; handle?: FsFileHandle | null; reload?: boolean } = {}
  ): Promise<boolean> {
    let doc: VmmDocument & Partial<ReadResult>;
    try {
      doc = documentFromFile(name, await read());
    } catch (err) {
      error = `Couldn't open ${name}: ${(err as Error).message}`;
      return false;
    }
    const imported = IMPORTABLE.test(name);
    const path = imported ? null : (at.path ?? null);
    const handle = imported ? null : (at.handle ?? null);
    const [tab, selected] = [activeSheet, selectedId];
    adopt(doc.workbook, doc.resources, name.replace(IMPORTABLE, '.vmm'), path, handle);
    created = doc.manifest.created;
    dirty = imported;
    if (at.reload) {
      activeSheet = Math.min(tab, doc.workbook.sheets.length - 1);
      if (selected && findTopic(doc.workbook.sheets[activeSheet]!, selected)) selectedId = selected;
    } else {
      queueFit();
    }
    if (doc.newerMinor)
      warning = 'Opened a file from a newer minor format version (loaded leniently).';
    if (doc.migrated) warning = 'File was migrated from an older format version.';
    // Remember where this map lives (recents + external-change watch).
    startWatch();
    if (path) addRecentPath(path, name).then(refreshRecents);
    else if (handle) addRecentHandle(handle, name).then(refreshRecents);
    return true;
  }

  /** Start an unsaved map: blank by default, or the workbook of a template. */
  async function newMap(wb: Workbook = createWorkbook('Central Topic'), name = 'untitled.vmm') {
    if (!(await okToDiscard())) return;
    adopt(wb, {}, name);
    stopWatch();
    queueFit();
  }

  // Close the current map and return to the welcome screen. Warns if there are
  // unsaved changes.
  async function closeMap() {
    if (!workbook || !(await okToDiscard())) return;
    adopt(null);
    stopWatch();
    exitPresenterMode();
  }

  // Read and load a file at a native path (open dialog, launch arg, or file event).
  const openNativePath = (path: string, reload = false) =>
    load(basename(path), () => nativeRead(path), { path, reload });

  // Open via the native dialog (Tauri), the File System Access picker
  // (Chromium — keeps a writable handle so Save writes straight back), or the
  // plain file input (fallback; read-only, first Save prompts for a location).
  async function openFile() {
    if (!(await okToDiscard())) return;
    try {
      if (isTauri()) {
        const path = await nativeOpenDialog();
        if (path) await openNativePath(path);
      } else if (hasOpenPicker()) {
        const handle = await browserOpenPicker();
        if (!handle) return; // user cancelled
        const file = await handle.getFile();
        await load(file.name, () => fileBytes(file), { handle });
      } else {
        fileInput?.click();
      }
    } catch (e) {
      error = (e as Error).message;
    }
  }

  // --- sheet management -----------------------------------------------------
  function addNewSheet() {
    if (!workbook) return;
    addSheet(workbook, `Sheet ${workbook.sheets.length + 1}`);
    activeSheet = workbook.sheets.length - 1;
    selectedId = null;
    markDirty();
    queueFit();
  }
  async function deleteSheet(i: number) {
    if (!workbook || workbook.sheets.length <= 1) return;
    const title = workbook.sheets[i]?.title || 'this sheet';
    if (
      !(await confirmDialog({
        title: 'Delete sheet?',
        message: `“${title}” and everything on it will be removed. You can undo with ${keys('Ctrl+Z')}.`,
        confirmLabel: 'Delete sheet',
        danger: true
      }))
    )
      return;
    if (!workbook || workbook.sheets.length <= 1) return; // re-check after await
    workbook.sheets.splice(i, 1);
    activeSheet = Math.max(0, Math.min(activeSheet, workbook.sheets.length - 1));
    selectedId = null;
    markDirty();
    queueFit();
  }
  /** A copy of the sheet as the next tab, with ids and links of its own. */
  function duplicateSheet(i: number) {
    if (!workbook) return;
    // Merging a sheet into its own workbook is exactly a copy: the core gives it
    // a free title and fresh ids, and moves every reference along with them.
    const wb = $state.snapshot(workbook) as Workbook;
    const copy = newDocument({ id: wb.id, sheets: [wb.sheets[i]!] });
    const merged = mergeDocuments([newDocument(wb), copy]).workbook.sheets;
    workbook.sheets.splice(i + 1, 0, merged[merged.length - 1]!);
    activeSheet = i + 1;
    selectedId = null;
    markDirty();
  }

  function moveSheet(i: number, by: -1 | 1) {
    const to = i + by;
    if (!workbook || to < 0 || to >= workbook.sheets.length) return;
    const [moved] = workbook.sheets.splice(i, 1);
    workbook.sheets.splice(to, 0, moved!);
    activeSheet = to;
    markDirty();
  }

  let tabMenu = $state<{ i: number; x: number; y: number } | null>(null);
  function openTabMenu(e: MouseEvent, i: number) {
    e.preventDefault();
    activeSheet = i;
    // Opened from the keyboard there is no pointer, so hang it off the button.
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const [x, y] =
      e.detail || e.type === 'contextmenu' ? [e.clientX, e.clientY] : [r.left, r.bottom];
    tabMenu = { i, x: Math.min(x, innerWidth - 190), y: y + 6 };
  }
  /** Close the menu, then act on the tab it was opened over. */
  function fromTabMenu(act: (i: number) => void) {
    const i = tabMenu?.i;
    tabMenu = null;
    if (i !== undefined) act(i);
  }

  let editingTab = $state<number | null>(null);
  function renameSheet(i: number, title: string) {
    if (workbook && title.trim() && title.trim() !== workbook.sheets[i]!.title) {
      workbook.sheets[i]!.title = title.trim();
      markDirty();
    }
    editingTab = null;
  }

  function defaultSaveName(): string {
    return fileName && fileName.endsWith('.vmm') ? fileName : 'Untitled.vmm';
  }

  // Thumbnail of the last save, reused by autosave. Rasterizing the sheet
  // (SVG → canvas → PNG) is the slow half of a save, and doing it every 1.2s
  // in the background stutters typing on a big map. Cleared with the workbook.
  let lastThumb: Uint8Array | undefined;
  $effect(() => {
    workbook; // a different map is open — its preview is not this map's
    lastThumb = undefined;
  });

  /**
   * Serialize the workbook (+ a best-effort thumbnail) to .vmm bytes. `quick`
   * reuses the previous thumbnail instead of re-rendering — the file keeps a
   * preview, it's just a few edits behind until the next explicit save.
   */
  async function buildVmmBytes(quick = false): Promise<{ bytes: Uint8Array; rev: number } | null> {
    const doc = docId;
    const thumbnail = quick && lastThumb ? lastThumb : ((await view?.thumbnail()) ?? undefined);
    // Another map was opened while the preview was drawing: this save is moot.
    if (!workbook || doc !== docId) return null;
    lastThumb = thumbnail;
    // $state.snapshot unwraps Svelte's reactive proxy to a plain object.
    const bytes = writeVmm(
      $state.snapshot(workbook) as Workbook,
      $state.snapshot(resources) as Record<string, Uint8Array>,
      { thumbnail, created }
    );
    return { bytes, rev: revision };
  }

  /** After a write: clean, unless the map was edited while it was being saved. */
  function settleSave(rev: number) {
    dirty = revision !== rev;
    if (dirty) scheduleAutosave();
    else dropDraft();
  }

  // One save at a time: two writes to the same file must not overlap.
  let saving = false;
  let saveQueue: Promise<void> = Promise.resolve();
  function save(forceDialog = false, quick = false): Promise<void> {
    saveQueue = saveQueue.then(async () => {
      saving = true;
      try {
        await writeOut(forceDialog, quick);
      } catch (e) {
        error = `Save failed: ${(e as Error).message}`;
      } finally {
        saving = false;
      }
    });
    return saveQueue;
  }

  /**
   * Save the workbook. If it has no known path yet (new map, or one opened from
   * an example / Markdown), prompt for a location and name first. `forceDialog`
   * is the "Save As" behaviour.
   *
   * Ordering matters in the browser: pickers must run first, while the click's
   * transient user activation is still live — serializing the map (thumbnail
   * rendering can take a moment on big sheets) happens after the dialog.
   *
   * `quick` is the autosave path: same write, no fresh thumbnail.
   */
  async function writeOut(forceDialog: boolean, quick: boolean) {
    if (!workbook) return;
    error = '';
    const doc = docId;

    if (isTauri()) {
      let path = forceDialog ? null : currentPath;
      if (!path) {
        try {
          path = await nativeSaveDialog(defaultSaveName());
        } catch (e) {
          error = (e as Error).message;
          return;
        }
        if (!path) return; // user cancelled
      }
      // An autosave looks first: the poll may not have noticed an outside edit yet.
      if (quick && lastMtime !== null && ((await nativeModifiedMs(path)) ?? 0) > lastMtime) {
        extChange = true;
        return;
      }
      const built = await buildVmmBytes(quick);
      if (!built) return;
      await nativeWrite(path, built.bytes);
      addRecentPath(path, basename(path)).then(refreshRecents);
      if (doc !== docId) return; // saved, but another map is open by now
      currentPath = path;
      fileName = basename(path);
      extChange = false;
      settleSave(built.rev);
      // Our own write bumped the mtime — sync the watcher so it doesn't fire.
      lastMtime = (await nativeModifiedMs(path)) ?? lastMtime;
      startWatch();
    } else if (hasFilePicker() && (!directWriteBlocked || forceDialog)) {
      let handle = forceDialog ? null : fileHandle;
      const remembered = handle !== null;
      if (!handle) {
        try {
          handle = await browserSavePicker(defaultSaveName());
        } catch (e) {
          error = (e as Error).message;
          return;
        }
        if (!handle) return; // user cancelled
      }
      const built = await buildVmmBytes(quick);
      if (!built) return;
      const { bytes, rev } = built;
      try {
        await browserWriteHandle(handle, bytes);
      } catch (e) {
        if (remembered) {
          // The remembered handle went stale (file moved/deleted, permission
          // revoked) — re-prompt for a location, like a first save.
          try {
            handle = await browserSavePicker(defaultSaveName());
          } catch (e2) {
            error = (e2 as Error).message;
            return;
          }
          if (!handle) return;
          try {
            await browserWriteHandle(handle, bytes);
          } catch {
            downloadFallback(handle.name, bytes);
            return;
          }
        } else {
          // The browser refused to write even a freshly picked file — its
          // "file editing" permission for this site is blocked. Don't dead-end:
          // deliver the map as a download and tell the user how to fix it.
          downloadFallback(handle.name, bytes);
          return;
        }
      }
      directWriteBlocked = false; // a write went through — permission is fine
      addRecentHandle(handle, handle.name).then(refreshRecents);
      if (doc !== docId) return; // saved, but another map is open by now
      fileHandle = handle;
      fileName = handle.name; // the name the user actually chose in the dialog
      settleSave(rev);
    } else {
      const built = await buildVmmBytes(quick);
      if (!built) return;
      browserDownload(defaultSaveName(), built.bytes);
      settleSave(built.rev);
    }
  }
  const saveAs = () => save(true);

  /** Browser denied direct file writes → save via the Downloads folder. */
  function downloadFallback(name: string, bytes: Uint8Array) {
    directWriteBlocked = true;
    browserDownload(name || defaultSaveName(), bytes);
    fileName = name || defaultSaveName();
    fileHandle = null; // writes don't work; don't pretend we can save silently
    dirty = false;
    dropDraft();
    warning =
      'The browser blocked writing to the file, so the map was saved to your ' +
      'Downloads folder instead. To save in place, allow file editing for this site: ' +
      'click the icon left of the address bar → Site settings → "Edit files" → Allow ' +
      '(or Chrome Settings → Privacy → Site settings → Additional permissions → Edit files).';
  }

  /** Run an export from the menu, reporting a failure instead of swallowing it. */
  async function exportAs(make: () => Promise<void> | undefined) {
    exportOpen = false;
    try {
      await make();
    } catch (e) {
      error = `Export failed: ${(e as Error).message}`;
    }
  }

  const textFile = (ext: string, content: string) =>
    exportFile(
      (fileName || 'untitled').replace(/\.vmm$/i, '') + ext,
      new TextEncoder().encode(content)
    );
  const exportMarkdown = () =>
    textFile('.md', workbookToMarkdown($state.snapshot(workbook) as Workbook));
  /** OPML holds one outline, so this is the sheet on screen, like the images. */
  const exportOpml = () => textFile('.opml', sheetToOpml($state.snapshot(sheet) as Sheet));

  // --- merging several files into one map -----------------------------------

  /**
   * Append every sheet of the given files to the open map as new tabs, or open
   * them as a map of their own when nothing is open. Colliding ids, resource
   * names and tab titles are resolved by the core merge. Reading happens inside
   * the try, so one unreadable file reports an error instead of throwing at the
   * caller. `fresh` opens them as a new map even when one is already open.
   */
  async function mergeInto(files: { name: string; bytes: Uint8Array }[], fresh = false) {
    if (!files.length) return;
    // One file and nothing to merge it with is simply that file, opened.
    if (!workbook && files.length === 1) {
      await load(basename(files[0]!.name), async () => files[0]!.bytes);
      return;
    }
    error = '';
    try {
      const docs = files.map((f) => documentFromFile(f.name, f.bytes));
      const open =
        workbook && !fresh
          ? [
              {
                ...newDocument($state.snapshot(workbook) as Workbook),
                resources: $state.snapshot(resources) as Record<string, Uint8Array>
              }
            ]
          : [];
      const merged = mergeDocuments([...open, ...docs]);
      if (open.length) {
        const firstNewTab = workbook!.sheets.length;
        workbook = merged.workbook;
        resources = merged.resources;
        selectedId = null;
        activeSheet = firstNewTab; // land on the first tab that just arrived
        markDirty();
      } else {
        // A new document — Save must ask where to put it.
        const name = basename(files[0]!.name).replace(/\.\w+$/, '');
        adopt(merged.workbook, merged.resources, `${name} + ${files.length - 1} more.vmm`);
        dirty = true;
        stopWatch();
      }
      queueFit();
    } catch (err) {
      error = `Merge failed: ${(err as Error).message}`;
    }
  }

  let mergeInput = $state<HTMLInputElement>();
  async function mergeFiles() {
    if (!isTauri()) {
      mergeInput?.click();
      return;
    }
    try {
      const paths = await nativeOpenManyDialog();
      await mergeInto(
        await Promise.all(paths.map(async (p) => ({ name: p, bytes: await nativeRead(p) })))
      );
    } catch (e) {
      error = (e as Error).message;
    }
  }

  async function onPickMerge(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = ''; // let the same files be picked again
    await mergeInto(
      await Promise.all(files.map(async (f) => ({ name: f.name, bytes: await fileBytes(f) })))
    );
  }

  let mdInput = $state<HTMLInputElement>();
  /** Import an outline or a map from another app: .md, .opml, .xmind. */
  async function onPickMarkdown(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = ''; // let the same files be picked again
    if (!files.length || !(await okToDiscard())) return;
    if (files.length === 1) {
      await load(files[0]!.name, () => fileBytes(files[0]!));
      return;
    }
    // Several outlines at once open as one map with a tab per file.
    await mergeInto(
      await Promise.all(files.map(async (f) => ({ name: f.name, bytes: await fileBytes(f) }))),
      true
    );
  }

  // --- files dropped on the window ------------------------------------------
  const MAP_FILE = /\.(vmm|md|markdown|txt|opml|xmind)$/i;
  const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
  let dropOver = $state(false);

  onMount(() => {
    if (isPresenterWindow) return;
    return onFileDrop(
      async (files, at) => {
        const maps = files.filter((f) => MAP_FILE.test(f.name));
        if (!maps.length) {
          // A picture belongs to the topic it landed on. In a browser the canvas
          // hears that drop itself; the native window has to pass it along.
          const image = files.find((f) => IMAGE_FILE.test(f.name));
          if (at && image) {
            const file = new File([image.bytes as BlobPart], image.name, {
              type: mimeForPath(image.name)
            });
            await view?.dropImage(file, at.x, at.y);
          }
          return;
        }
        // A single map with nothing open is an "open" — keeping its path so Save
        // writes back to it. Everything else merges in as extra tabs.
        const only = maps[0]!;
        if (!workbook && maps.length === 1) {
          await load(only.name, async () => only.bytes, { path: only.path });
          return;
        }
        await mergeInto(maps);
      },
      (over) => (dropOver = over)
    );
  });

  function queueFit() {
    // Wait for the view + layout to mount, then fit to the viewport.
    requestAnimationFrame(() => {
      if (view && viewportEl) view.fit(viewportEl.clientWidth, viewportEl.clientHeight);
    });
  }

  $effect(() => {
    activeSheet; // re-fit when switching sheets
    queueFit();
  });

  onMount(async () => {
    if (isPresenterWindow) return; // shows notes only; the main window owns the map
    draft = (await loadDraft()) ?? null;
    // Native: if launched by opening a .vmm (file association), load it; and
    // listen for subsequent "open with" launches (single-instance).
    if (isTauri()) {
      onOpenFile(async (path) => {
        if (path !== currentPath && (await okToDiscard())) await openNativePath(path);
      });
      onWindowClose(async () => {
        if (!(await okToDiscard())) return false;
        exitPresenterMode(); // takes the notes window with it
        return true;
      });
      try {
        const path = await getOpenedFile();
        if (path) {
          await openNativePath(path);
          return;
        }
      } catch (e) {
        error = (e as Error).message;
      }
      return;
    }
    // Deep-link / test hook: /?example=rich auto-loads a bundled example.
    const name = new URLSearchParams(location.search).get('example');
    if (name) loadExample(name.endsWith('.vmm') ? name : `${name}.vmm`);
  });

  // Check GitHub for a newer release (native app only).
  onMount(() => {
    if (isPresenterWindow) return;
    checkForUpdate().then((u) => {
      if (u) update = u;
    });
    refreshRecents();
  });

  $effect(() => {
    function warnUnsaved(e: BeforeUnloadEvent) {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
    window.addEventListener('beforeunload', warnUnsaved);
    return () => window.removeEventListener('beforeunload', warnUnsaved);
  });

  // Close the Export and sheet menus when clicking elsewhere.
  $effect(() => {
    if (!exportOpen && !tabMenu) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.menu-wrap')) {
        exportOpen = false;
        tabMenu = null;
      }
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  });

  $effect(() => {
    function onKey(e: KeyboardEvent) {
      if (confirmStore.current) return; // the dialog owns the keyboard
      const tag = (e.target as HTMLElement)?.tagName;
      const file = (e.ctrlKey || e.metaKey) && /^[snow]$/i.test(e.key);
      // Fields keep their native keys, undo included. Saving and the other file
      // shortcuts mean nothing to a field, so they work from anywhere.
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && !file) return;
      // Leaving the field commits what was being typed, so it's in the save.
      if (file) (e.target as HTMLElement).blur?.();

      if (e.key === 'F1' || (e.key === '?' && !e.ctrlKey && !e.metaKey)) {
        e.preventDefault();
        shortcutsOpen = !shortcutsOpen;
        return;
      }
      if (e.key === 'Escape' && shortcutsOpen) {
        e.preventDefault();
        shortcutsOpen = false;
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        zenMode = !zenMode;
        return;
      }
      if (e.key === 'PageDown') {
        e.preventDefault();
        presentNext();
        return;
      }
      if (e.key === 'PageUp') {
        e.preventDefault();
        presentPrev();
        return;
      }

      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        redo();
      } else if (k === 's') {
        e.preventDefault();
        if (e.shiftKey) saveAs();
        else save();
      } else if (k === 'n') {
        e.preventDefault();
        newMap();
      } else if (k === 'o') {
        e.preventDefault();
        openFile();
      } else if (k === 'w') {
        e.preventDefault();
        closeMap();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
</script>

<div class="app">
  {#if isPresenterWindow}
    <div class="presenter-view">
      <div class="presenter-header">
        <span class="presenter-tag">Presenter View</span>
        <span class="presenter-clock">{clockText}</span>
        <span class="presenter-timer">{timerText}</span>
      </div>
      {#if totalTopics > 0}
        <div class="presenter-progress">
          <div class="progress-bar-bg">
            <div
              class="progress-bar-fill"
              style="width: {(currentIndex / totalTopics) * 100}%"
            ></div>
          </div>
          <div class="progress-text">Topic {currentIndex} of {totalTopics}</div>
        </div>
      {/if}
      <div class="presenter-title">{currentTitle}</div>
      <div class="presenter-notes-container">
        <div class="notes-header">
          <span class="notes-title">Topic Notes</span>
          <button class="edit-notes-btn" onclick={() => (isEditingNote = !isEditingNote)}>
            {isEditingNote ? 'Done' : 'Edit Notes'}
          </button>
        </div>
        <div class="presenter-notes" class:editing={isEditingNote}>
          {#if isEditingNote}
            <textarea
              class="notes-textarea"
              aria-label="Presenter notes"
              bind:value={currentNote}
              oninput={() => bc?.postMessage({ action: 'edit_note', note: currentNote })}
              placeholder="Type your notes here (Markdown supported)..."></textarea>
          {:else}
            {#if currentNote}
              {@html formatMarkdownNotes(currentNote)}
            {:else}
              <div class="presenter-placeholder">
                No notes for this topic. Click "Edit Notes" above to add some.
              </div>
            {/if}
          {/if}
        </div>
      </div>
      <div class="presenter-next-preview">
        <span class="next-label">Next:</span>
        {nextTitle}
      </div>
      <div class="presenter-controls">
        <button onclick={() => bc?.postMessage({ action: 'prev' })}>Previous</button>
        <button onclick={() => bc?.postMessage({ action: 'next' })}>Next</button>
      </div>
    </div>
  {:else}
    {#if !zenMode}
      <header>
        <div class="brand">
          <span class="brand-logo" style="--mark: url({markUrl})"></span><span>VynMindMap</span>
        </div>

        <div class="group">
          <button
            class="ic"
            onclick={() => newMap()}
            title={keys('New map (Ctrl+N)')}
            aria-label="New"><Icon name="file-plus" /></button
          >
          <button class="ic" onclick={openFile} title={keys('Open…  (Ctrl+O)')} aria-label="Open"
            ><Icon name="folder-open" /></button
          >
          <button
            class="ic"
            onclick={() => save()}
            disabled={!workbook}
            title={keys('Save (Ctrl+S)')}
            aria-label="Save"><Icon name="save" /></button
          >
          <button
            class="ic"
            onclick={saveAs}
            disabled={!workbook}
            title={keys('Save As… (Ctrl+Shift+S)')}
            aria-label="Save As"><Icon name="save-as" /></button
          >
          <button
            class="ic"
            onclick={closeMap}
            disabled={!workbook}
            title={keys('Close map — back to home (Ctrl+W)')}
            aria-label="Close map"><Icon name="x" /></button
          >
        </div>

        <div class="divider"></div>
        <div class="group">
          <button
            class="ic"
            onclick={undo}
            disabled={!canUndo}
            title={keys('Undo (Ctrl+Z)')}
            aria-label="Undo"><Icon name="undo" /></button
          >
          <button
            class="ic"
            onclick={redo}
            disabled={!canRedo}
            title={keys('Redo (Ctrl+Y)')}
            aria-label="Redo"><Icon name="redo" /></button
          >
        </div>

        <div class="divider"></div>
        <div class="group">
          <button
            class="ic"
            onclick={() => mdInput?.click()}
            title="Import outlines and maps: .md, .opml, .xmind (pick several for a tab each)"
            aria-label="Import outline or map"><Icon name="upload" /></button
          >
          <button
            class="ic"
            onclick={mergeFiles}
            title="Merge maps or outlines into this one — a tab per sheet"
            aria-label="Merge files"><Icon name="layers" /></button
          >
          <div class="menu-wrap">
            <button
              class="ic chev"
              disabled={!workbook}
              onclick={() => (exportOpen = !exportOpen)}
              title="Export"
              aria-label="Export"
            >
              <Icon name="download" /><Icon name="chevron-down" size={14} />
            </button>
            {#if exportOpen}
              <div class="menu" role="menu">
                <button role="menuitem" onclick={() => exportAs(exportMarkdown)}
                  ><Icon name="markdown" size={16} /> Markdown (.md)</button
                >
                <button role="menuitem" onclick={() => exportAs(exportOpml)}
                  ><Icon name="list" size={16} /> Outline (.opml)</button
                >
                <button role="menuitem" onclick={() => exportAs(() => view?.exportPng())}
                  ><Icon name="image" size={16} /> Image (.png)</button
                >
                <button role="menuitem" onclick={() => exportAs(() => view?.exportSvg())}
                  ><Icon name="image" size={16} /> Vector (.svg)</button
                >
                <button role="menuitem" onclick={() => exportAs(() => view?.exportPdf())}
                  ><Icon name="file-text" size={16} /> Document (.pdf)</button
                >
              </div>
            {/if}
          </div>
        </div>

        <div class="divider"></div>
        <div class="group">
          <button
            class="ic"
            class:on={showOutline}
            onclick={() => (showOutline = !showOutline)}
            disabled={!workbook}
            title="Toggle outline panel"
            aria-label="Outline"
            aria-pressed={showOutline}><Icon name="list" /></button
          >
          <button
            class="ic"
            class:on={showInspector}
            onclick={() => (showInspector = !showInspector)}
            disabled={!workbook}
            title="Toggle style panel"
            aria-label="Style panel"
            aria-pressed={showInspector}><Icon name="panel-right" /></button
          >
          <button
            class="ic"
            class:on={zenMode}
            onclick={() => (zenMode = !zenMode)}
            disabled={!workbook}
            title="Full Window Mode (F8)"
            aria-label="Full Window"
            aria-pressed={zenMode}><Icon name="maximize" /></button
          >
          <button
            class="ic"
            class:on={presenterMode}
            onclick={togglePresenterMode}
            disabled={!workbook}
            title="Presenter Mode"
            aria-label="Presenter Mode"
            aria-pressed={presenterMode}><Icon name="presentation" /></button
          >
          <button
            class="ic"
            class:on={autosave}
            onclick={() => {
              autosave = !autosave;
              if (autosave && dirty) scheduleAutosave();
            }}
            title={autosave
              ? 'Autosave is on (saves shortly after each change once a file is set)'
              : 'Autosave is off'}
            aria-label="Autosave"
            aria-pressed={autosave}><Icon name="autosave" /></button
          >
          <button
            class="ic"
            onclick={() => (theme = theme === 'dark' ? 'light' : 'dark')}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-label="Theme"><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button
          >
          <button
            class="ic"
            onclick={checkUpdatesNow}
            disabled={checkingUpdate}
            title="Check for updates"
            aria-label="Check for updates"><Icon name="cloud-download" /></button
          >
          <button
            class="ic"
            onclick={() => (shortcutsOpen = true)}
            title="Keyboard shortcuts (F1)"
            aria-label="Keyboard shortcuts">?</button
          >
        </div>

        <input
          bind:this={fileInput}
          type="file"
          accept=".vmm,.md,.markdown,.txt,.opml,.xmind"
          onchange={onPick}
          hidden
        />
        <input
          bind:this={mdInput}
          type="file"
          accept=".md,.markdown,.opml,.xmind,text/markdown"
          multiple
          onchange={onPickMarkdown}
          hidden
        />
        <input
          bind:this={mergeInput}
          type="file"
          accept=".vmm,.md,.markdown,.opml,.xmind,text/markdown"
          multiple
          onchange={onPickMerge}
          hidden
        />

        {#if fileName}<span class="file"
            >{#if dirty}<span class="dot" title="Unsaved changes"></span>{/if}<span
              class="file-name"
              title={fileName}>{fileName}</span
            ></span
          >{/if}
      </header>
    {/if}

    {#if update}
      <div class="banner update">
        <span><strong>Update available</strong> — VynMindMap v{update.version} is out.</span>
        <span class="update-actions">
          <button class="update-btn" onclick={() => update && openExternal(update.url)}
            >Download</button
          >
          <button class="update-dismiss" onclick={() => (update = null)} aria-label="Dismiss"
            >✕</button
          >
        </span>
      </div>
    {:else if checkingUpdate}
      <div class="banner update"><span>Checking for updates…</span></div>
    {:else if updateMsg}
      <div class="banner update">
        <span>{updateMsg}</span>
        <span class="update-actions">
          <button class="update-dismiss" onclick={() => (updateMsg = '')} aria-label="Dismiss"
            >✕</button
          >
        </span>
      </div>
    {/if}
    {#if draft && workbook && !presenterMode}
      {@const d = draft}
      <div class="banner warn" role="status">
        <span>“{d.fileName}” was closed before it was saved ({relTime(d.when)}).</span>
        <span class="update-actions">
          <button class="update-btn" onclick={() => recoverDraft(d)}>Recover it</button>
          <button class="update-dismiss" onclick={dismissDraft}>Discard it</button>
        </span>
      </div>
    {/if}
    {#if warning}
      <div class="banner warn" role="status">
        <span>{warning}</span>
        <button class="update-dismiss" onclick={() => (warning = '')} aria-label="Dismiss">✕</button
        >
      </div>
    {/if}
    {#if error}
      <div class="banner err" role="alert">
        <span>{error}</span>
        <button class="update-dismiss" onclick={() => (error = '')} aria-label="Dismiss">✕</button>
      </div>
    {/if}
    {#if extChange}
      <div class="banner warn">
        <span><strong>File changed on disk</strong> — this map was edited outside the app.</span>
        <span class="update-actions">
          <button
            class="update-btn"
            onclick={() => {
              if (currentPath) openNativePath(currentPath, true);
            }}>Reload from disk</button
          >
          <button class="update-dismiss" onclick={() => (extChange = false)}>Keep my version</button
          >
        </span>
      </div>
    {/if}

    {#if workbook}
      {#if !zenMode}
        <nav class="tabs">
          {#each workbook.sheets as s, i (s.id)}
            <div
              class="tab"
              class:active={i === activeSheet}
              use:revealTab={i === activeSheet}
              role="presentation"
              oncontextmenu={(e) => openTabMenu(e, i)}
            >
              {#if editingTab === i}
                <input
                  class="tab-edit"
                  aria-label="Sheet name"
                  value={s.title}
                  onblur={(e) => renameSheet(i, e.currentTarget.value)}
                  onkeydown={(e) => {
                    if (e.key === 'Enter') renameSheet(i, e.currentTarget.value);
                    if (e.key === 'Escape') editingTab = null;
                  }}
                  use:focus
                />
              {:else}
                <button
                  class="tab-label"
                  title={s.title}
                  onclick={() => (activeSheet = i)}
                  ondblclick={() => (editingTab = i)}
                >
                  {s.title}
                </button>
                {#if i === activeSheet}
                  <button
                    class="tab-x"
                    title="Sheet options"
                    aria-label={`Options for sheet ${s.title}`}
                    onclick={(e) => openTabMenu(e, i)}
                    ><Icon name="chevron-down" size={12} /></button
                  >
                {/if}
                {#if workbook.sheets.length > 1}
                  <button
                    class="tab-x"
                    title="Delete sheet"
                    aria-label={`Delete sheet ${s.title}`}
                    onclick={() => deleteSheet(i)}>×</button
                  >
                {/if}
              {/if}
            </div>
          {/each}
          <button class="tab-add" title="Add sheet" aria-label="Add sheet" onclick={addNewSheet}
            >+</button
          >
        </nav>
      {/if}
      {#if tabMenu}
        <div class="menu-wrap">
          <div class="menu tabmenu" role="menu" style={`left:${tabMenu.x}px; top:${tabMenu.y}px`}>
            <button role="menuitem" onclick={() => fromTabMenu((i) => (editingTab = i))}
              >Rename</button
            >
            <button role="menuitem" onclick={() => fromTabMenu(duplicateSheet)}>Duplicate</button>
            <button
              role="menuitem"
              disabled={tabMenu.i === 0}
              onclick={() => fromTabMenu((i) => moveSheet(i, -1))}>Move left</button
            >
            <button
              role="menuitem"
              disabled={tabMenu.i === workbook.sheets.length - 1}
              onclick={() => fromTabMenu((i) => moveSheet(i, 1))}>Move right</button
            >
            <button
              role="menuitem"
              disabled={workbook.sheets.length < 2}
              onclick={() => fromTabMenu(deleteSheet)}>Delete…</button
            >
          </div>
        </div>
      {/if}
      <div class="workspace">
        {#if showOutline && !zenMode && sheet}
          <OutlinePanel {sheet} bind:selectedId {markDirty} reveal={(id) => view?.centerOn(id)} />
        {/if}
        <div class="viewport" bind:this={viewportEl}>
          {#if sheet}
            <MindMapView
              bind:this={view}
              {sheet}
              {resources}
              {markDirty}
              bind:selectedId
              bind:selection
              {presenterMode}
            />
          {/if}
          {#if zenMode}
            <button
              class="zen-toggle exit"
              title="Exit full window (F8)"
              onclick={() => (zenMode = false)}
            >
              <Icon name="minimize" size={18} />
            </button>
            {#if workbook.sheets.length > 1}
              <div
                class="zen-sheets-bar"
                role="toolbar"
                tabindex={-1}
                onpointerdown={(e) => e.stopPropagation()}
              >
                {#each workbook.sheets as s, i (s.id)}
                  <button
                    class="zen-sheet-tab"
                    class:active={i === activeSheet}
                    onclick={() => {
                      activeSheet = i;
                    }}
                  >
                    {s.title}
                  </button>
                {/each}
              </div>
            {/if}
          {/if}
        </div>
        {#if sheet && showInspector && !zenMode}
          <Inspector
            {sheet}
            topic={selectedTopic}
            topics={selectedTopics}
            {resources}
            {markDirty}
            onClose={() => (showInspector = false)}
          />
        {:else if sheet && !zenMode}
          <button
            class="inspector-open"
            title="Open style panel"
            aria-label="Open style panel"
            onclick={() => (showInspector = true)}><Icon name="sliders" size={18} /></button
          >
        {/if}
      </div>
    {:else}
      <div class="welcome">
        <div class="hero">
          <img class="logo" src={iconUrl} alt="VynMindMap" />
          <h1>VynMindMap</h1>
          <p class="tagline">Visual mind mapping, stored as plain <code>.vmm</code> files.</p>
          <div class="cta">
            <button class="primary" onclick={() => newMap()}
              ><Icon name="file-plus" size={18} /> New mind map</button
            >
            <button class="outlined" onclick={openFile}
              ><Icon name="folder-open" size={18} /> Open file…</button
            >
          </div>
        </div>
        {#if draft}
          {@const d = draft}
          <div class="samples">
            <div class="samples-label">Unsaved work</div>
            <div class="recent-list">
              <div class="recent">
                <button class="recent-main" onclick={() => recoverDraft(d)}>
                  <span class="recent-icon"><Icon name="undo" size={17} /></span>
                  <span class="recent-text">
                    <strong>Recover {d.fileName}</strong>
                    <small>closed before it was saved · {relTime(d.when)}</small>
                  </span>
                </button>
                <button
                  class="recent-x"
                  title="Discard this copy"
                  aria-label={`Discard the unsaved copy of ${d.fileName}`}
                  onclick={dismissDraft}>×</button
                >
              </div>
            </div>
          </div>
        {/if}
        {#if recents.length}
          <div class="samples">
            <div class="samples-label">Recent files</div>
            <div class="recent-list">
              {#each recents as r (r.kind + (r.path ?? r.name) + r.when)}
                <div class="recent">
                  <button
                    class="recent-main"
                    onclick={() => openRecent(r)}
                    title={r.path ?? r.name}
                  >
                    <span class="recent-icon"><Icon name="clock" size={17} /></span>
                    <span class="recent-text">
                      <strong>{r.name}</strong>
                      <small
                        >{r.kind === 'path' ? r.path : 'browser file'} · {relTime(r.when)}</small
                      >
                    </span>
                  </button>
                  <button
                    class="recent-x"
                    title="Remove from recent files"
                    aria-label="Remove"
                    onclick={() => dropRecent(r)}>×</button
                  >
                </div>
              {/each}
            </div>
          </div>
        {/if}

        <div class="samples">
          <div class="samples-label">Start from a template</div>
          <div class="sample-grid">
            {#each TEMPLATES as t (t.id)}
              <button
                class="sample"
                onclick={() => newMap(templateWorkbook(t.id)!, `${t.title}.vmm`)}
              >
                <span class="sample-icon">
                  <svg viewBox="0 0 84 54" width="38" height="25" aria-hidden="true">
                    <g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"
                      >{@html STRUCTURE_PREVIEWS.get(templateStructure(t))?.svg ?? ''}</g
                    >
                  </svg>
                </span>
                <span class="sample-text">
                  <strong>{t.title}</strong>
                  <small>{t.note}</small>
                </span>
              </button>
            {/each}
          </div>
        </div>

        <div class="samples">
          <div class="samples-label">Sample maps</div>
          <div class="sample-grid">
            {#each SAMPLES as s (s.id)}
              <button class="sample" onclick={() => loadExample(`${s.id}.vmm`)}>
                <span class="sample-icon"><Icon name="sitemap" size={20} /></span>
                <span class="sample-text">
                  <strong>{s.title}</strong>
                  <small>{s.note}</small>
                </span>
              </button>
            {/each}
          </div>
        </div>
      </div>
    {/if}

    {#if dropOver}
      <div class="drop-overlay">
        <div class="drop-card">
          <Icon name="upload" size={28} />
          <strong>{workbook ? 'Drop to add as tabs' : 'Drop to open'}</strong>
          <span>.vmm, .md, .opml or .xmind</span>
        </div>
      </div>
    {/if}

    {#if shortcutsOpen}
      <ShortcutsDialog onClose={() => (shortcutsOpen = false)} />
    {/if}

    <ConfirmHost />
  {/if}
</div>

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  /* Drop target feedback. Pointer-events off: the overlay must not eat the drop. */
  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 90;
    display: grid;
    place-items: center;
    pointer-events: none;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    outline: 3px dashed var(--accent);
    outline-offset: -14px;
  }
  .drop-card {
    display: grid;
    justify-items: center;
    gap: 6px;
    padding: 22px 30px;
    border-radius: 14px;
    background: var(--panel);
    box-shadow: var(--elev-3);
    color: var(--text);
  }
  .drop-card span {
    font-size: 12px;
    color: var(--muted);
  }

  /* Material top app bar with grouped icon buttons. */
  header {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 12px;
    background: var(--nav-bg);
    color: #faf7f0;
    border-bottom: 1px solid var(--nav-border);
    box-shadow: var(--elev-2);
    z-index: 5;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.3px;
    margin-right: 10px;
    padding-left: 2px;
  }
  /* The mark's own pixels are only its shape; it is painted in gold here. */
  .brand-logo {
    width: 26px;
    height: 26px;
    background: var(--nav-mark);
    -webkit-mask: var(--mark) center / contain no-repeat;
    mask: var(--mark) center / contain no-repeat;
  }
  .group {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .divider {
    width: 1px;
    height: 22px;
    background: rgba(255, 255, 255, 0.26);
    margin: 0 8px;
  }
  header button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 1px;
    width: 36px;
    height: 34px;
    padding: 0;
    border: none;
    border-radius: 9px;
    background: transparent;
    color: rgba(255, 255, 255, 0.92);
  }
  header button.chev {
    width: auto;
    padding: 0 7px;
  }
  header button.on {
    background: rgba(255, 255, 255, 0.26);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35);
  }
  header button:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.18);
  }
  header button:active:not(:disabled) {
    background: rgba(255, 255, 255, 0.3);
  }
  header button:disabled {
    color: rgba(255, 255, 255, 0.4);
    opacity: 1;
  }
  .menu-wrap {
    position: relative;
    display: inline-flex;
  }
  .menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 196px;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: var(--elev-3);
    padding: 6px;
    z-index: 20;
  }
  .menu.tabmenu {
    position: fixed;
    right: auto;
    min-width: 160px;
  }
  .menu button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 36px;
    justify-content: flex-start;
    padding: 0 10px;
    border-radius: 7px;
    border: none;
    color: var(--text);
    background: transparent;
    font-weight: 500;
    font-size: 13px;
  }
  .menu button:hover {
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }
  .file {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 7px;
    color: rgba(255, 255, 255, 0.94);
    font-size: 13px;
    font-weight: 500;
    min-width: 0;
  }
  .file-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #ffd166;
    box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.25);
  }

  .banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 14px;
    font-size: 13px;
  }
  .banner.warn {
    background: var(--warn-bg);
    color: var(--warn-fg);
    border-bottom: 1px solid var(--warn-border);
  }
  .banner.err {
    background: var(--err-bg);
    color: var(--err-fg);
    border-bottom: 1px solid var(--err-border);
  }
  .banner.update {
    background: color-mix(in srgb, var(--accent) 12%, var(--panel));
    color: var(--text);
    border-bottom: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
  }
  .update-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .update-btn {
    background: var(--md-primary);
    color: var(--md-on-primary);
    border-color: transparent;
    border-radius: 18px;
    padding: 5px 16px;
    font-size: 12px;
  }
  .update-btn:hover:not(:disabled) {
    background: var(--md-primary-hover);
  }
  .update-dismiss {
    border: none;
    background: transparent;
    color: var(--muted);
    padding: 4px 6px;
    border-radius: 6px;
  }
  .update-dismiss:hover {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }

  /* Material tabs: surface bar with a primary active indicator. */
  .tabs {
    display: flex;
    align-items: stretch;
    gap: 2px;
    padding: 0 10px;
    background: var(--panel);
    box-shadow: var(--elev-1);
    z-index: 4;
    /* Browser-tab behaviour: one row, tabs shrink to share it, and once they
       hit their floor the strip scrolls instead of wrapping or pushing the
       canvas around. */
    flex-wrap: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .tabs::-webkit-scrollbar {
    display: none;
  }
  .tab {
    display: flex;
    align-items: center;
    position: relative;
    flex: 0 1 auto;
    min-width: 64px;
    max-width: 220px;
    overflow: hidden;
  }
  .tab.active {
    box-shadow: inset 0 -3px 0 var(--accent);
  }
  .tab-label {
    border: none;
    border-radius: 0;
    padding: 11px 10px 10px 14px;
    font-size: 13px;
    background: transparent;
    color: var(--muted);
    font-weight: 500;
    /* The name is what gives way when the tab shrinks. */
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tab.active .tab-label {
    color: var(--accent);
    font-weight: 600;
  }
  .tab-label:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border-color: transparent;
  }
  .tab-x {
    border: none;
    background: none;
    color: var(--muted);
    padding: 0 8px;
    font-size: 15px;
    line-height: 1;
    flex: none;
    /* Reserved space, shown on the tab you are working with — otherwise a
       narrow tab would be mostly close button. */
    opacity: 0;
  }
  .tab:hover .tab-x,
  .tab.active .tab-x,
  .tab-x:focus-visible {
    opacity: 1;
  }
  .tab-x:hover:not(:disabled) {
    color: #c0392b;
    background: transparent;
  }
  .tab-add {
    border: none;
    background: var(--panel);
    color: var(--muted);
    padding: 9px 12px;
    font-size: 17px;
    /* Stays reachable at the end of the strip once the tabs start scrolling. */
    flex: none;
    position: sticky;
    right: 0;
  }
  .tab-add:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border-color: transparent;
  }
  .tab-edit {
    width: 120px;
    padding: 5px 9px;
    border: 1px solid var(--accent);
    border-radius: 6px;
    font: inherit;
    margin: 4px 2px;
  }
  .workspace {
    flex: 1;
    display: flex;
    min-height: 0;
    position: relative;
  }
  .viewport {
    position: relative;
    flex: 1;
    min-height: 0;
    min-width: 0;
  }

  /* Floating button to reopen the style panel once it's been collapsed. */
  .inspector-open {
    position: absolute;
    top: 12px;
    right: 12px;
    z-index: 5;
    width: 38px;
    height: 38px;
    padding: 0;
    border-radius: 10px;
    display: grid;
    place-items: center;
    background: var(--panel);
    color: var(--accent);
    border: 1px solid var(--border);
    box-shadow: var(--elev-2);
  }
  .inspector-open:hover:not(:disabled) {
    background: var(--surface-2);
  }
  code {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 0.88em;
  }

  /* Welcome / empty state */
  .welcome {
    display: flex;
    flex-direction: column;
    align-items: center;
    /* `safe`: once the page outgrows the window, plain centring puts its top
       above the scroll area, out of reach. */
    justify-content: safe center;
    height: 100%;
    gap: 30px;
    padding: 24px;
    text-align: center;
    overflow-y: auto;
    background: var(--bg);
  }
  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .logo {
    width: 96px;
    height: 96px;
    margin-bottom: 8px;
  }
  .welcome h1 {
    margin: 0;
    font-family: var(--display);
    font-variation-settings:
      'opsz' 72,
      'SOFT' 40;
    font-size: 34px;
    font-weight: 600;
  }
  .tagline {
    margin: 0;
    color: var(--muted);
    font-size: 15px;
  }
  .cta {
    display: flex;
    gap: 12px;
    margin-top: 16px;
  }
  .cta button {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 22px;
    border-radius: 22px;
    font-size: 14px;
  }
  .cta .primary {
    background: var(--md-primary);
    color: var(--md-on-primary);
    border-color: transparent;
    box-shadow: var(--elev-1);
  }
  .cta .primary:hover:not(:disabled) {
    background: var(--md-primary-hover);
  }
  .cta .outlined {
    background: var(--panel);
    color: var(--accent);
    border: 1px solid var(--border);
  }
  .samples {
    width: 100%;
    max-width: 740px;
  }
  .samples-label {
    text-transform: uppercase;
    letter-spacing: 0.6px;
    font-size: 11px;
    color: var(--muted);
    margin-bottom: 12px;
    font-weight: 700;
  }
  .sample-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
  .sample {
    display: flex;
    align-items: center;
    gap: 12px;
    text-align: left;
    padding: 14px;
    border-radius: 14px;
    border: 1px solid var(--border);
    background: var(--panel);
    box-shadow: var(--elev-1);
    color: var(--text);
    transition:
      box-shadow 0.15s,
      border-color 0.15s,
      transform 0.12s;
  }
  .sample:hover {
    box-shadow: var(--elev-2);
    border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
    transform: translateY(-1px);
  }
  .sample-icon {
    width: 42px;
    height: 42px;
    border-radius: 11px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    flex: none;
  }
  .sample-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .sample-text strong {
    font-size: 14px;
  }
  .sample-text small {
    color: var(--muted);
    font-size: 12px;
  }

  /* Recent files on the welcome screen */
  .recent-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .recent {
    display: flex;
    align-items: stretch;
    gap: 0;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--panel);
    box-shadow: var(--elev-1);
    overflow: hidden;
    transition:
      box-shadow 0.15s,
      border-color 0.15s;
  }
  .recent:hover {
    box-shadow: var(--elev-2);
    border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
  }
  .recent-main {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--text);
    padding: 10px 12px;
    text-align: left;
  }
  .recent-icon {
    width: 34px;
    height: 34px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    flex: none;
  }
  .recent-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .recent-text strong {
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .recent-text small {
    color: var(--muted);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .recent-x {
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    padding: 0 14px;
    font-size: 16px;
    line-height: 1;
  }
  .recent-x:hover:not(:disabled) {
    color: #c0392b;
    background: color-mix(in srgb, #c0392b 8%, transparent);
  }

  .zen-toggle.exit {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 10;
    width: 38px;
    height: 38px;
    padding: 0;
    border-radius: 10px;
    display: grid;
    place-items: center;
    background: var(--panel);
    color: var(--accent);
    border: 1px solid var(--border);
    box-shadow: var(--elev-2);
    cursor: pointer;
  }
  .zen-toggle.exit:hover {
    background: var(--surface-2);
  }

  /* Presenter view layout */
  .presenter-view {
    display: flex;
    flex-direction: column;
    height: 100vh;
    padding: 24px;
    background: #1e1e2e;
    color: #cdd6f4;
    box-sizing: border-box;
  }
  .presenter-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid #313244;
    padding-bottom: 12px;
    margin-bottom: 16px;
  }
  .presenter-tag {
    font-size: 14px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #a6adc8;
    font-weight: 600;
  }
  .presenter-timer {
    font-size: 18px;
    font-weight: bold;
    color: #f38ba8;
    font-family: monospace;
  }
  .presenter-title {
    font-size: 26px;
    font-weight: 700;
    color: #89b4fa;
    margin-bottom: 16px;
  }
  .presenter-notes-container {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    margin-bottom: 16px;
  }
  .notes-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
  }
  .notes-title {
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #a6adc8;
    font-weight: 600;
  }
  .edit-notes-btn {
    background: #313244;
    color: #cdd6f4;
    border: 1px solid #45475a;
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.2s;
  }
  .edit-notes-btn:hover {
    background: #45475a;
  }
  .presenter-notes {
    flex: 1;
    overflow-y: auto;
    background: #11111b;
    border-radius: 12px;
    padding: 20px;
    font-size: 18px;
    line-height: 1.6;
    border: 1px solid #313244;
    display: flex;
    flex-direction: column;
  }
  .presenter-notes.editing {
    padding: 8px;
  }
  .notes-textarea {
    flex: 1;
    width: 100%;
    height: 100%;
    background: transparent;
    color: #cdd6f4;
    border: none;
    outline: none;
    resize: none;
    font-family: inherit;
    font-size: 18px;
    line-height: 1.6;
    box-sizing: border-box;
    padding: 8px;
  }
  .presenter-placeholder {
    color: #585b70;
    font-style: italic;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
  }
  .presenter-controls {
    margin-top: 16px;
    display: flex;
    gap: 12px;
  }
  .presenter-controls button {
    flex: 1;
    height: 44px;
    border: none;
    border-radius: 8px;
    background: #89b4fa;
    color: #11111b;
    font-weight: bold;
    font-size: 15px;
    cursor: pointer;
  }
  .presenter-controls button:hover {
    background: #b4befe;
  }

  /* Presenter progress & preview styles */
  .presenter-clock {
    font-size: 15px;
    color: #a6adc8;
    font-family: monospace;
  }
  .presenter-progress {
    margin-bottom: 16px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .progress-bar-bg {
    width: 100%;
    height: 6px;
    background: #313244;
    border-radius: 3px;
    overflow: hidden;
  }
  .progress-bar-fill {
    height: 100%;
    background: #89b4fa;
    transition: width 0.3s ease;
  }
  .progress-text {
    font-size: 13px;
    color: #a6adc8;
    text-align: right;
  }
  .presenter-next-preview {
    margin-top: 16px;
    padding: 12px 16px;
    background: #181825;
    border: 1px dashed #45475a;
    border-radius: 8px;
    font-size: 15px;
    color: #cdd6f4;
  }
  .presenter-next-preview .next-label {
    font-weight: bold;
    color: #f38ba8;
    margin-right: 6px;
  }
  /* Zen Mode floating sheets overlay style */
  .zen-sheets-bar {
    position: absolute;
    bottom: 12px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    gap: 4px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 20px;
    padding: 4px 6px;
    box-shadow: var(--elev-3);
    z-index: 100;
  }
  .zen-sheet-tab {
    background: transparent;
    border: none;
    color: var(--muted);
    font-size: 13px;
    font-weight: 500;
    padding: 6px 14px;
    border-radius: 14px;
    cursor: pointer;
    transition:
      background 0.2s,
      color 0.2s;
  }
  .zen-sheet-tab:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .zen-sheet-tab.active {
    background: var(--md-primary);
    color: var(--md-on-primary);
    font-weight: 600;
  }
</style>
