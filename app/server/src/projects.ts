import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { ProjectInfo, ProjectKind } from '@brennglas/shared';
import { PROJECT_KINDS, PROJECT_VERSION } from '@brennglas/shared';

/** Projekte für Schnitt und Bildbearbeitung (→ plan_projekte): je Projekt <id>.json, daneben <id>.webp als Vorschaubild.
 *  seq = Zeitpunkt, zu dem der Browser den Stand aufnahm; fehlt in alten Dateien. */
export interface ProjectFile { version: number; id: string; kind: ProjectKind; name: string; updated: number; state: unknown; seq?: number }

const ID = /^[0-9a-f-]{36}$/;
export const projectId = (id: string) => ID.test(id);

export function projectsDir(dataDir: string): string {
  const dir = join(dataDir, 'projects');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Fremddaten prüfen; eine kaputte Datei wird gemeldet, nicht still verworfen. */
export function parseProject(raw: unknown): ProjectFile | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!o || typeof o.id !== 'string' || !ID.test(o.id) || !PROJECT_KINDS.includes(o.kind as ProjectKind) || typeof o.name !== 'string') return null;
  return {
    version: typeof o.version === 'number' ? o.version : 1, id: o.id, kind: o.kind as ProjectKind, name: o.name.slice(0, 120),
    updated: typeof o.updated === 'number' ? o.updated : 0, state: o.state ?? null,
    ...(typeof o.seq === 'number' && Number.isFinite(o.seq) ? { seq: o.seq } : {}),
  };
}

export function readProject(dataDir: string, id: string): ProjectFile | null {
  if (!ID.test(id)) return null;
  const file = join(projectsDir(dataDir), `${id}.json`);
  if (!existsSync(file)) return null;
  return parseProject(JSON.parse(readFileSync(file, 'utf8')));
}

/** Erst in eine Zwischendatei, dann umbenennen: ein Absturz mitten im Schreiben lässt den letzten Stand ganz. */
export function writeProject(dataDir: string, p: ProjectFile, thumb?: Buffer): void {
  const dir = projectsDir(dataDir);
  const file = join(dir, `${p.id}.json`);
  const part = `${file}.part`;
  writeFileSync(part, JSON.stringify({ ...p, version: PROJECT_VERSION }));
  renameSync(part, file);
  if (thumb) {
    writeFileSync(`${join(dir, p.id)}.webp.part`, thumb);
    renameSync(`${join(dir, p.id)}.webp.part`, `${join(dir, p.id)}.webp`);
  }
}

/** true = danach ist das Projekt weg, auch wenn es das schon war; nur die Projektdatei entscheidet. */
export function deleteProject(dataDir: string, id: string): boolean {
  if (!ID.test(id)) return false;
  const dir = projectsDir(dataDir);
  rmSync(join(dir, `${id}.json`), { force: true });
  try {
    rmSync(join(dir, `${id}.webp`), { force: true });
    rmSync(join(dir, id), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch (e) {
    // gesperrt (Virenscanner, Explorer): lieber Waisen als ein Fehler für ein Projekt, das es nicht mehr gibt
    console.warn('Projektordner nicht gelöscht:', id, (e as Error).message);
  }
  return true;
}

/** Ebenen-Pixel der Bildbearbeitung im eigenen Ordner des Projekts: nur dieses Projekt nutzt sie, darum darf es aufräumen. */
const FILE = /^[0-9a-f]{64}$/;
export function projectFile(dataDir: string, id: string, name: string): string | null {
  return ID.test(id) && FILE.test(name) ? join(projectsDir(dataDir), id, `${name}.png`) : null;
}
export function saveProjectFile(dataDir: string, id: string, png: Buffer): string {
  const name = createHash('sha256').update(png).digest('hex');
  const file = projectFile(dataDir, id, name);
  if (!file) throw new Error('Bad project id');
  mkdirSync(join(projectsDir(dataDir), id), { recursive: true });
  if (!existsSync(file)) {
    writeFileSync(`${file}.part`, png);
    renameSync(`${file}.part`, file);
  }
  return name;
}
/** Beim Verlassen der Seite kommen Ebenen-Pixel im Stand mit ({ kind: 'inline', data: PNG als data-URL}): als Datei ablegen
 *  und im Stand durch ihren Namen ersetzen (→ P-01, die Oberfläche kann dann nicht mehr erst hochladen). */
export function inlineFiles(dataDir: string, id: string, state: unknown): unknown {
  const o = state && typeof state === 'object' ? (state as { layers?: unknown }) : null;
  if (!o || !Array.isArray(o.layers)) return state;
  const PNG = 'data:image/png;base64,';
  const file = (v: unknown): unknown => {
    const r = v && typeof v === 'object' ? (v as { kind?: unknown; data?: unknown }) : null;
    if (r?.kind !== 'inline' || typeof r.data !== 'string' || !r.data.startsWith(PNG)) return v;
    return { kind: 'project', id: saveProjectFile(dataDir, id, Buffer.from(r.data.slice(PNG.length), 'base64')) };
  };
  return {
    ...o,
    layers: o.layers.map((l: unknown) => (l && typeof l === 'object' ? { ...l, ...('src' in l ? { src: file(l.src) } : {}), ...('mask' in l ? { mask: file(l.mask) } : {}) } : l)),
  };
}

/** Nach dem Speichern: Dateien von from (Speichern unter) herüberholen, dann alles löschen, was der Stand nicht mehr nennt.
 *  Liefert die genannten, aber fehlenden Dateien: die Oberfläche lädt diese Ebenen beim nächsten Speichern neu hoch. */
export function tidyProjectFiles(dataDir: string, id: string, from?: string): string[] {
  const dir = join(projectsDir(dataDir), id);
  const text = readFileSync(join(projectsDir(dataDir), `${id}.json`), 'utf8');
  if (from && ID.test(from) && from !== id && existsSync(join(projectsDir(dataDir), from))) {
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(join(projectsDir(dataDir), from))) {
      if (f.endsWith('.png') && text.includes(f.slice(0, -4)) && !existsSync(join(dir, f))) copyFileSync(join(projectsDir(dataDir), from, f), join(dir, f));
    }
  }
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      // halb geschriebene Uploads gehören auch weg, Fertiges nur, wenn der Stand es nicht mehr nennt
      if (f.endsWith('.part') || (f.endsWith('.png') && !text.includes(f.slice(0, -4)))) rmSync(join(dir, f), { force: true });
    }
  }
  const named = [...text.matchAll(/"kind":"project","id":"([0-9a-f]{64})"/g)].map((m) => m[1] as string);
  return [...new Set(named)].filter((n) => !existsSync(join(dir, `${n}.png`)));
}

/** Alle Projekte, neueste zuerst; broken = Datei nicht lesbar (bleibt liegen, die Liste zeigt sie). */
export function listProjects(dataDir: string, kind?: ProjectKind): ProjectInfo[] {
  const dir = projectsDir(dataDir);
  const out: ProjectInfo[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -5);
    try {
      const p = parseProject(JSON.parse(readFileSync(join(dir, f), 'utf8')));
      if (!p) throw new Error('bad');
      if (!kind || p.kind === kind) out.push({ id: p.id, kind: p.kind, name: p.name, updated: p.updated, thumb: existsSync(join(dir, `${id}.webp`)) });
    } catch {
      if (ID.test(id)) out.push({ id, kind: kind ?? 'cut', name: f, updated: 0, thumb: false, broken: true });
    }
  }
  return out.sort((a, b) => b.updated - a.updated);
}

/** Name, den kein anderes Projekt derselben Art trägt, sonst mit „(2)“, „(3)“ … (→ P-11, nach Öffnen und Import standen vier gleiche). */
export function freeName(dataDir: string, kind: ProjectKind, name: string, id: string): string {
  const taken = new Set(listProjects(dataDir, kind).filter((p) => p.id !== id && !p.broken).map((p) => p.name));
  if (!taken.has(name)) return name;
  const base = name.replace(/ \(\d+\)$/, '');
  for (let n = 2; ; n++) {
    const tail = ` (${n})`;
    const next = `${base.slice(0, 120 - tail.length)}${tail}`;
    if (!taken.has(next)) return next;
  }
}

/** Sichern aus dem Browser (PUT): ein älter aufgenommener Stand überschreibt nie einen neueren – ein langsames Sichern kam sonst
 *  nach dem vom Verlassen der Seite an. Ohne seq (alte Datei, alter Client) gilt wie bisher das Letzte. newer = seq des gespeicherten
 *  Stands, nichts geschrieben. */
export function storeProject(dataDir: string, p: ProjectFile, thumb?: Buffer, from?: string): { name: string; updated: number; missing: string[]; newer?: number } {
  if (existsSync(join(projectsDir(dataDir), `${p.id}.json`))) {
    let old: ProjectFile | null = null;
    try {
      old = readProject(dataDir, p.id);
    } catch {
      // beschädigt: der neue Stand ersetzt ihn
    }
    if (old?.seq !== undefined && p.seq !== undefined && p.seq < old.seq) return { name: old.name, updated: old.updated, missing: [], newer: old.seq };
  } else p.name = freeName(dataDir, p.kind, p.name, p.id);
  // erst nach der Prüfung: eingebettete Pixel eines verworfenen Stands blieben sonst als Waisen liegen
  if (p.kind === 'image') p.state = inlineFiles(dataDir, p.id, p.state);
  writeProject(dataDir, p, thumb);
  return { name: p.name, updated: p.updated, missing: p.kind === 'image' ? tidyProjectFiles(dataDir, p.id, from) : [] };
}

/** Namen der Projekte, deren Inhalt token enthält (Galerie-ID oder Name einer hochgeladenen Datei). */
export function projectsUsing(dataDir: string, token: string): string[] {
  if (!token) return [];
  const dir = projectsDir(dataDir);
  const names: string[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    let text = '';
    try {
      text = readFileSync(join(dir, f), 'utf8');
    } catch {
      // nicht lesbar: vorsichtshalber als Nutzer zählen, lieber eine Datei zu viel behalten
      names.push(f);
      continue;
    }
    if (!text.includes(token)) continue;
    try {
      names.push((JSON.parse(text) as { name?: string }).name ?? f);
    } catch {
      names.push(f);
    }
  }
  return names;
}
