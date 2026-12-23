type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;
const idOf = (v: unknown) => (isObj(v) ? v.id : undefined);

/**
 * Turn `target` into `source`, touching only what differs. Undo uses it so the
 * topics it leaves alone stay the same objects and needn't be drawn again.
 * List items are matched by id where they have one, else by position. Parts of
 * `source` may be moved into `target`, so don't reuse it afterwards.
 */
export function patch<T extends object>(target: T, source: T): T {
  const [t, s] = [target as unknown as Obj, source as unknown as Obj];
  if (Array.isArray(target) && Array.isArray(source)) {
    // Taken before anything is written: a moved item's slot is soon overwritten.
    const byId = new Map(target.map((v: unknown) => [idOf(v), v]));
    const old = [...target] as unknown[];
    source.forEach((v: unknown, i) => {
      const id = idOf(v);
      const next = merged(id === undefined ? old[i] : byId.get(id), v);
      if (old[i] !== next || i >= target.length) target[i] = next;
    });
    if (target.length !== source.length) target.length = source.length;
    return target;
  }
  for (const key of Object.keys(t)) if (!(key in s)) delete t[key];
  for (const key of Object.keys(s)) {
    const next = merged(t[key], s[key]);
    if (t[key] !== next) t[key] = next;
  }
  return target;
}

/** The old value brought up to date if it can be, otherwise the new one. */
function merged(old: unknown, next: unknown): unknown {
  return isObj(old) && isObj(next) && Array.isArray(old) === Array.isArray(next)
    ? patch(old, next)
    : next;
}
