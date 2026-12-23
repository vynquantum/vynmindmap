/**
 * Platform abstraction for opening/saving `.vmm` files.
 *
 * In the native Tauri app we use OS-native save/open dialogs plus small Rust
 * commands (read_file_bytes / write_file_bytes) for the actual disk I/O. In a
 * plain browser (dev preview) we fall back to the File System Access API when
 * available, otherwise a download.
 */

import { invoke } from '@tauri-apps/api/core';

const VMM_FILTER = [{ name: 'VynMindMap mind map', extensions: ['vmm'] }];
/** Everything the app can read: its own maps, plus outlines and other apps' maps. */
const OPEN_FILTER = [
  { name: 'Mind maps and outlines', extensions: ['vmm', 'md', 'markdown', 'txt', 'opml', 'xmind'] }
];

const IS_MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform);

/** A shortcut as this computer's keyboard prints it: `Ctrl+Shift+S` → `⌘⇧S` on a Mac. */
export function keys(label: string): string {
  return IS_MAC ? label.replace(/Ctrl\+/g, '⌘').replace(/Shift\+/g, '⇧') : label;
}

export function isTauri(): boolean {
  return typeof (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ !== 'undefined';
}

export function basename(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

// --- native (Tauri) -------------------------------------------------------
export async function nativeSaveDialog(defaultName: string): Promise<string | null> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({ defaultPath: defaultName, filters: VMM_FILTER });
  return path ?? null;
}

export async function nativeOpenDialog(): Promise<string | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const res = await open({ multiple: false, directory: false, filters: OPEN_FILTER });
  return typeof res === 'string' ? res : null;
}

/** Pick several maps or outlines at once (Merge). Empty if the user cancels. */
export async function nativeOpenManyDialog(): Promise<string[]> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const res = await open({
    multiple: true,
    directory: false,
    filters: OPEN_FILTER
  });
  return Array.isArray(res) ? res : res ? [res] : [];
}

export async function nativeWrite(path: string, bytes: Uint8Array): Promise<void> {
  // Raw bytes, not a JSON array of numbers: a map with photos in it is megabytes.
  // One raw body has no room for a second argument, so the path leads it.
  const name = new TextEncoder().encode(path);
  const body = new Uint8Array(4 + name.length + bytes.length);
  new DataView(body.buffer).setUint32(0, name.length, true);
  body.set(name, 4);
  body.set(bytes, 4 + name.length);
  await invoke('write_file_bytes', body);
}

export async function nativeRead(path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>('read_file_bytes', { path }));
}

/**
 * Last-modified time (ms since epoch) of a file, for external-change detection.
 * Returns null when the command isn't available (older shell build) or the
 * file is gone — callers should treat null as "cannot watch".
 */
export async function nativeModifiedMs(path: string): Promise<number | null> {
  try {
    return await invoke<number>('file_modified_ms', { path });
  } catch {
    return null;
  }
}

/** Path of a `.vmm` the app was launched with (file association), or null. */
export async function getOpenedFile(): Promise<string | null> {
  return (await invoke<string | null>('get_opened_file')) ?? null;
}

/** Subscribe to "open this .vmm" events from a second launch (single-instance). */
export async function onOpenFile(cb: (path: string) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string>('open-file', (e) => cb(e.payload));
}

/**
 * Ask before the app window closes; `allow` resolving to false keeps it open.
 * The webview's own `beforeunload` never fires for a native window.
 */
export async function onWindowClose(allow: () => Promise<boolean>): Promise<void> {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().onCloseRequested(async (e) => {
    if (!(await allow())) e.preventDefault();
  });
}

/**
 * Hand the user an exported file. The browser downloads it; the native webview
 * has no downloads (it cancels them silently), so there it is a save dialog.
 */
export async function exportFile(name: string, bytes: Uint8Array): Promise<void> {
  const safe = name.replace(/[\\/:*?"<>|]/g, '-');
  if (!isTauri()) return browserDownload(safe, bytes);
  const { save } = await import('@tauri-apps/plugin-dialog');
  const ext = safe.slice(safe.lastIndexOf('.') + 1);
  const path = await save({
    defaultPath: safe,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
  });
  if (path) await nativeWrite(path, bytes);
}

export interface DroppedFile {
  name: string;
  bytes: Uint8Array;
  /** Real path, native only — it lets Save write back to the file that was dropped. */
  path: string | null;
}

/**
 * Files dropped anywhere on the app window.
 *
 * The native webview intercepts HTML drag-and-drop and reports the drop itself
 * (with real paths), so the two lanes need different plumbing; both hand back
 * the file contents. `onHover` drives the drop overlay. Returns an unsubscribe.
 */
export function onFileDrop(
  /** `at` is where they landed, native only: in a browser the target element
   * gets the drop event itself. */
  onDrop: (files: DroppedFile[], at?: { x: number; y: number }) => void,
  onHover: (over: boolean) => void = () => {}
): () => void {
  if (isTauri()) {
    let stop: (() => void) | null = null;
    let cancelled = false;
    void import('@tauri-apps/api/webview').then(async ({ getCurrentWebview }) => {
      const un = await getCurrentWebview().onDragDropEvent(async (e) => {
        if (e.payload.type === 'enter' || e.payload.type === 'over') return onHover(true);
        if (e.payload.type === 'leave') return onHover(false);
        onHover(false);
        const at = e.payload.position;
        // Named physical, but only Windows reports it in physical pixels.
        const k = /win/i.test(navigator.platform) ? devicePixelRatio : 1;
        const read = await Promise.allSettled(
          e.payload.paths.map(async (p) => ({
            name: basename(p),
            bytes: await nativeRead(p),
            path: p
          }))
        );
        // A folder, or a file we may not read, is skipped rather than sinking the rest.
        onDrop(
          read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])),
          { x: at.x / k, y: at.y / k }
        );
      });
      if (cancelled) un();
      else stop = un;
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }

  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  const over = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); // without this the browser opens the file instead
    onHover(true);
  };
  // relatedTarget is null only when the pointer leaves the window itself.
  const leave = (e: DragEvent) => {
    if (!e.relatedTarget) onHover(false);
  };
  const drop = async (e: DragEvent) => {
    onHover(false);
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    onDrop(
      await Promise.all(
        files.map(async (f) => ({
          name: f.name,
          bytes: new Uint8Array(await f.arrayBuffer()),
          path: null
        }))
      )
    );
  };
  window.addEventListener('dragover', over);
  window.addEventListener('dragleave', leave);
  window.addEventListener('drop', drop);
  return () => {
    window.removeEventListener('dragover', over);
    window.removeEventListener('dragleave', leave);
    window.removeEventListener('drop', drop);
  };
}

/** Open a URL in the user's default browser (native) or a new tab (browser). */
export async function openExternal(url: string): Promise<void> {
  if (isTauri()) await invoke('open_external', { url });
  else window.open(url, '_blank', 'noopener');
}

// ---------------------------------------------------------------------------
// Update check against GitHub Releases
// ---------------------------------------------------------------------------

const REPO = 'vynquantum/vynmindmap';

export interface UpdateInfo {
  version: string;
  url: string;
}

/** Compare dotted numeric versions; true if `a` is newer than `b`. */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

async function currentVersion(): Promise<string> {
  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    return await getVersion();
  } catch {
    return '0.0.0';
  }
}

/** Detailed result of a manual update check, so the UI can give feedback. */
export type UpdateCheck =
  | { kind: 'update'; version: string; url: string }
  | { kind: 'current'; version: string }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string };

/**
 * Ask GitHub for the latest published release and classify it against the
 * running app. Drives both the silent startup check and the manual button.
 */
export async function checkForUpdateDetailed(): Promise<UpdateCheck> {
  if (!isTauri()) return { kind: 'unsupported' };
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' }
    });
    if (!res.ok) {
      return {
        kind: 'error',
        message: res.status === 404 ? 'no releases published yet' : `GitHub returned ${res.status}`
      };
    }
    const data = (await res.json()) as { tag_name?: string; html_url?: string };
    const latest = (data.tag_name ?? '').replace(/^v/i, '');
    if (!latest) return { kind: 'error', message: 'could not read the latest version' };
    const current = await currentVersion();
    if (isNewer(latest, current)) {
      return {
        kind: 'update',
        version: latest,
        url: data.html_url ?? `https://github.com/${REPO}/releases/latest`
      };
    }
    return { kind: 'current', version: current };
  } catch (e) {
    return { kind: 'error', message: (e as Error).message || 'network error' };
  }
}

/**
 * Ask GitHub for the latest published release and return it if it's newer than
 * the running app. Only meaningful in the native app; returns null on any error
 * (offline, no releases yet, rate-limited).
 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  const r = await checkForUpdateDetailed();
  return r.kind === 'update' ? { version: r.version, url: r.url } : null;
}

// --- browser File System Access API (Chromium) ----------------------------

/**
 * Minimal FileSystemFileHandle surface we rely on. Keeping the handle around
 * is what lets "Save" write back to the same file without re-prompting.
 */
export interface FsFileHandle {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }>;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}

interface PickerWindow {
  showSaveFilePicker?: (opts: unknown) => Promise<FsFileHandle>;
  showOpenFilePicker?: (opts: unknown) => Promise<FsFileHandle[]>;
}

const VMM_PICKER_TYPES = [
  { description: 'VynMindMap mind map', accept: { 'application/octet-stream': ['.vmm'] } }
];
const OPEN_PICKER_TYPES = [
  {
    description: 'Mind maps and outlines',
    accept: { 'application/octet-stream': OPEN_FILTER[0]!.extensions.map((e) => `.${e}`) }
  }
];

export function hasFilePicker(): boolean {
  return typeof (window as unknown as PickerWindow).showSaveFilePicker === 'function';
}
export function hasOpenPicker(): boolean {
  return typeof (window as unknown as PickerWindow).showOpenFilePicker === 'function';
}

/** Prompt for a save location. Returns the handle (keep it!), or null if cancelled. */
export async function browserSavePicker(defaultName: string): Promise<FsFileHandle | null> {
  try {
    return await (window as unknown as PickerWindow).showSaveFilePicker!({
      suggestedName: defaultName,
      types: VMM_PICKER_TYPES
    });
  } catch (e) {
    if ((e as DOMException)?.name === 'AbortError') return null;
    throw e;
  }
}

/** Prompt for a file to open. Returns the handle (writable later), or null if cancelled. */
export async function browserOpenPicker(): Promise<FsFileHandle | null> {
  try {
    const [handle] = await (window as unknown as PickerWindow).showOpenFilePicker!({
      multiple: false,
      types: OPEN_PICKER_TYPES
    });
    return handle ?? null;
  } catch (e) {
    if ((e as DOMException)?.name === 'AbortError') return null;
    throw e;
  }
}

/**
 * Write to a previously-obtained handle. Tries the write directly — a handle
 * fresh from a picker is always writable, and pre-checking permissions can
 * spuriously deny (requestPermission needs user activation that async work may
 * have consumed). Only on an actual NotAllowedError do we re-request and retry.
 */
export async function browserWriteHandle(handle: FsFileHandle, bytes: Uint8Array): Promise<void> {
  const write = async () => {
    const w = await handle.createWritable();
    await w.write(bytes as BlobPart);
    await w.close();
  };
  try {
    await write();
  } catch (e) {
    const name = (e as DOMException)?.name;
    if ((name === 'NotAllowedError' || name === 'SecurityError') && handle.requestPermission) {
      // Re-request and retry once. Note: without live user activation the
      // browser auto-denies this, so callers should treat a second failure
      // as "this site isn't allowed to edit files" and fall back.
      if ((await handle.requestPermission({ mode: 'readwrite' })) === 'granted') {
        await write();
        return;
      }
      throw new Error(`write permission to the file was denied (${name})`);
    }
    throw e;
  }
}

export function browserDownload(name: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(
    new Blob([bytes as BlobPart], { type: 'application/octet-stream' })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // Some browsers start the download after the click returns; revoking at once
  // would pull the file out from under it.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function openPresenterWindow(): Promise<void> {
  if (isTauri()) {
    await invoke('open_presenter_window');
  } else {
    window.open(
      window.location.origin + '?presenter=true',
      'VynPresenterNotes',
      'width=500,height=600'
    );
  }
}
