import { existsSync, lstatSync, readdirSync, readlinkSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { CatalogModel } from './files.ts';

/** Was die App selbst in DATA_DIR anlegt. Der Ordner ist frei wählbar, Fremdes darin bleibt liegen (Harness gleicht mit dem Server ab). */
export const DATA_DIRS = ['audio', 'cut-preview', 'images', 'inputs', 'music', 'previews', 'projects', 'thumbs', 'upscaled', 'video-tmp', 'videos'];
const DATA_FILES = /^(brennglas|h3studio)\.db(-wal|-shm|\.v\d+\.bak)?$|^figures-seeded$/;

const ID = '(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32}|[0-9a-f]{64})';
/** So heißt alles, was die App ablegt: Galerie-ID oder Inhalts-Hash, davor höchstens „upload-“ oder der Workflow. */
const OWN_NAME = new RegExp(`^(?:[a-z0-9]+-){0,4}${ID}(?:[.-].*)?$`, 'i');
const OWN_DIRS = ['cut-preview', 'video-tmp'];
const UPSCALED_MARK = /^\..*brennglas-(quelle|verfahren)/;

/** keep: Ordner, die beim Löschen der Programmteile nie mitgehen dürfen (Daten, ComfyUI). */
export interface Places { app: string; data: string; models: string | null; node?: string | null; keep?: string[] }
export interface Choice { program: boolean; settings: boolean; models: string[]; works: boolean }
export interface Target { path: string; kind: 'program' | 'settings' | 'model' | 'works' | 'node' }

const there = (p: string) => lstatSync(p, { throwIfNoEntry: false });
/** null = nicht lesbar (Rechte, Verknüpfung ins Leere): die Seite soll das sagen statt stehen zu bleiben. */
const list = (p: string): string[] | null => {
  try {
    return readdirSync(p);
  } catch {
    return null;
  }
};

/** Echt unterhalb von base, nie base selbst. */
export function inside(base: string, p: string): boolean {
  const r = relative(resolve(base), resolve(p));
  return r !== '' && !isAbsolute(r) && r.split(/[\\/]/)[0] !== '..';
}

/** Größe und Dateizahl; einer Verknüpfung wird nicht gefolgt, sie zählt nichts. */
export function measure(p: string): { bytes: number; files: number } {
  const s = there(p);
  if (!s || s.isSymbolicLink()) return { bytes: 0, files: 0 };
  if (!s.isDirectory()) return { bytes: s.size, files: 1 };
  let bytes = 0;
  let files = 0;
  for (const e of list(p) ?? []) {
    const m = measure(join(p, e));
    bytes += m.bytes;
    files += m.files;
  }
  return { bytes, files };
}

// node_modules auch in den Teilpaketen; das portable Node läuft gerade und geht erst in uninstall.bat
export function programPaths(app: string, keep: string[] = []): string[] {
  const own = [join(app, 'node_modules'), ...['shared', 'server', 'web', 'mcp'].map((p) => join(app, p, 'node_modules'))];
  const runtime = join(app, 'runtime');
  const rt = there(runtime);
  const inner = rt?.isSymbolicLink() ? [runtime] : rt ? (list(runtime) ?? []).filter((f) => f !== 'node').map((f) => join(runtime, f)) : [];
  return [...own, ...inner].filter((p) => there(p) && !holds(p, keep));
}

/** Liegt einer der Ordner in p oder ist er es selbst? */
export const holds = (p: string, keep: string[]): boolean => keep.some((k) => resolve(k) === resolve(p) || inside(p, k));

const isOwn = (dir: string, sub: string, f: string): boolean => (sub === 'upscaled' ? (list(join(dir, f)) ?? []).some((x) => UPSCALED_MARK.test(x))
  : OWN_DIRS.includes(sub) || OWN_NAME.test(f) || (sub === 'inputs' && f === 'video-src'));

/** Eigene Werke im Datenordner; was darin nicht nach der App heißt, bleibt und steht in foreign. */
export function works(data: string): { own: string[]; foreign: string[]; unreadable: string[] } {
  const out = { own: [] as string[], foreign: [] as string[], unreadable: [] as string[] };
  if (!there(data)) return out;
  const top = list(data);
  if (!top) return { ...out, unreadable: [data] };
  for (const f of top) {
    const p = join(data, f);
    if (DATA_FILES.test(f)) out.own.push(p);
    // Windows unterscheidet Groß/klein nicht: „Images“ ist für die App derselbe Ordner
    const sub = f.toLowerCase();
    if (!DATA_DIRS.includes(sub)) continue;
    const s = there(p);
    if (s?.isSymbolicLink()) out.own.push(p);
    if (!s?.isDirectory()) continue;
    const inner = list(p);
    if (!inner) {
      out.unreadable.push(p);
      continue;
    }
    const strange = inner.filter((x) => !isOwn(p, sub, x));
    if (!strange.length) out.own.push(p);
    else {
      out.own.push(...inner.filter((x) => !strange.includes(x)).map((x) => join(p, x)));
      out.foreign.push(...strange.map((x) => join(p, x)));
    }
  }
  return out;
}

/** Dateien eines Modells auf der Platte, auch angefangene Downloads. */
export function modelPaths(models: string, m: CatalogModel): string[] {
  return m.files.flatMap((f) => [join(models, f.folder, f.name), join(models, f.folder, `${f.name}.part`)]).filter((p) => inside(models, p) && there(p));
}

export const complete = (models: string, m: CatalogModel): boolean => m.files.every((f) => existsSync(join(models, f.folder, f.name)));

/** In Benutzung: vollständig, oder etwas nur ihm Gehörendes liegt da (es fehlt z. B. bloß die Prompt-Erweiterung). Nur Geteiltes zählt nicht. */
export function inUse(models: string, all: CatalogModel[], m: CatalogModel): boolean {
  if (complete(models, m)) return true;
  const others = new Set(all.filter((o) => o !== m).flatMap((o) => modelPaths(models, o)));
  return modelPaths(models, m).some((p) => !others.has(p));
}

/** Was die Auswahl löscht, und was bleibt, weil ein nicht gewähltes Modell es noch braucht. */
export function uninstallPlan(at: Places, all: CatalogModel[], c: Choice): { remove: Target[]; kept: { path: string; by: string[] }[] } {
  const remove: Target[] = [];
  const add = (kind: Target['kind'], paths: string[]) => { for (const path of paths) if (!remove.some((r) => r.path === path)) remove.push({ path, kind }); };
  const kept = new Map<string, string[]>();
  if (at.models) {
    const dir = at.models;
    const stay = all.filter((m) => !c.models.includes(m.spec.id) && inUse(dir, all, m));
    for (const m of all.filter((x) => c.models.includes(x.spec.id))) {
      for (const p of modelPaths(dir, m)) {
        const by = stay.filter((s) => modelPaths(dir, s).includes(p)).map((s) => s.spec.id);
        if (by.length) kept.set(p, by);
        else add('model', [p]);
      }
    }
  }
  if (c.works) add('works', works(at.data).own);
  if (c.settings) add('settings', [join(at.app, '.env')].filter((p) => there(p)));
  if (c.program) {
    add('program', programPaths(at.app, at.keep));
    if (at.node && there(at.node)) add('node', [at.node]);
  }
  return { remove, kept: [...kept].map(([path, by]) => ({ path, by })) };
}

/** Löscht ein Ziel; von einer Verknüpfung geht nur die Verknüpfung, ihr Ziel bleibt. */
export function removeTarget(at: Places, t: Target): void {
  const base = t.kind === 'model' ? at.models : t.kind === 'works' ? at.data : t.kind === 'node' ? at.node && dirname(at.node) : at.app;
  if (!base || !inside(base, t.path)) throw new Error(`outside of ${base}: ${t.path}`);
  const s = there(t.path);
  if (!s) return;
  if (s.isSymbolicLink()) unlink(t.path);
  else rmSync(t.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  // leer gewordene Ordner von Brennglas mitnehmen, Modellordner und custom_nodes gehören ComfyUI
  if (t.kind !== 'model' && t.kind !== 'node' && dirname(t.path) !== resolve(at.app)) {
    const up = dirname(t.path);
    if (inside(at.app, up) && !there(up)?.isSymbolicLink() && !readdirSync(up).length) rmdirSync(up);
  }
}

// Junction und Ordner-Symlink gehen per rmdir, ein Datei-Symlink per unlink
function unlink(p: string): void {
  try {
    rmdirSync(p);
  } catch {
    rmSync(p, { force: true });
  }
}

/** Ziel einer Verknüpfung, für den Hinweis „der Ordner dahinter bleibt“. */
export const linkTarget = (p: string): string | null => (there(p)?.isSymbolicLink() ? readlinkSync(p) : null);
