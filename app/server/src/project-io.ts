import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import type { ParamValue } from '@brennglas/shared';
import { frameAt } from './clips.ts';
import { finishDone, getRow, insertGeneration, type DB } from './db.ts';
import { PREVIEW, saveOutput } from './images.ts';
import { parseProject, projectsDir, readProject, writeProject } from './projects.ts';
import { zipRead, zipWrite, type ZipEntry } from './zip.ts';

/** Projekt als eine Datei (→ plan_projekte Phase 2): Stand samt allen benutzten Bildern, Videos, Tondateien und Ebenen. */
const FORMAT = 'brennglas-project';
interface Manifest {
  format: typeof FORMAT;
  version: 1;
  project: { kind: string; name: string; state: unknown };
  gallery: { id: string; workflow: string; prompt: string; params: Record<string, ParamValue>; file: string; video: boolean }[];
  /** alter Pfad im Stand → Datei im Archiv */
  audio: { path: string; file: string }[];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Was ein Stand nennt: Galerie-Kandidaten (alle UUIDs), Uploads, Ebenen im Projektordner, Tondateien. */
export function projectRefs(state: unknown): { ids: string[]; inputs: string[]; layers: string[]; audio: string[] } {
  const text = JSON.stringify(state ?? null);
  const kinded = (kind: string) => [...new Set([...text.matchAll(new RegExp(`"kind":"${kind}","id":"([0-9a-f-]{36,64})"`, 'g'))].map((m) => m[1] as string))];
  const o = (state && typeof state === 'object' ? state : {}) as { audio?: unknown };
  const audio = Array.isArray(o.audio) ? o.audio.flatMap((a) => (a && typeof a === 'object' && typeof (a as { path?: unknown }).path === 'string' ? [(a as { path: string }).path] : [])) : [];
  return { ids: [...new Set(text.match(UUID) ?? [])], inputs: kinded('input'), layers: kinded('project'), audio: [...new Set(audio)] };
}
/** Pfade der Tondateien im Stand ersetzen (nur exakte Werte von path). */
export function rewriteAudio(state: unknown, map: Map<string, string>): unknown {
  const o = (state && typeof state === 'object' ? state : null) as { audio?: unknown } | null;
  if (!o || !Array.isArray(o.audio)) return state;
  return { ...o, audio: o.audio.map((a) => (a && typeof a === 'object' && map.has((a as { path: string }).path) ? { ...a, path: map.get((a as { path: string }).path) } : a)) };
}

export function exportProject(db: DB, dataDir: string, id: string): { name: string; zip: Buffer } {
  const p = readProject(dataDir, id);
  if (!p) throw new Error('Project not found');
  const refs = projectRefs(p.state);
  const files: ZipEntry[] = [];
  const gallery: Manifest['gallery'] = [];
  for (const gid of refs.ids) {
    const row = getRow(db, gid);
    const rel = row?.status === 'done' ? row.video_path ?? row.output_path : null;
    if (!row || !rel || !existsSync(join(dataDir, rel))) continue;
    const file = `gallery/${gid}${extname(rel)}`;
    files.push({ name: file, data: readFileSync(join(dataDir, rel)) });
    gallery.push({ id: gid, workflow: row.workflow, prompt: row.prompt, params: JSON.parse(row.params_json) as Record<string, ParamValue>, file, video: !!row.video_path });
  }
  for (const i of refs.inputs) {
    const f = join(dataDir, 'inputs', `${i}.png`);
    if (existsSync(f)) files.push({ name: `inputs/${i}.png`, data: readFileSync(f) });
  }
  for (const l of refs.layers) {
    const f = join(projectsDir(dataDir), id, `${l}.png`);
    if (existsSync(f)) files.push({ name: `layers/${l}.png`, data: readFileSync(f) });
  }
  const audio: Manifest['audio'] = [];
  refs.audio.forEach((path, k) => {
    // nur Tondateien wie beim Rendern: ein importierter Stand könnte sonst beliebige Dateien in den nächsten Export ziehen
    if (!/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(path) || !existsSync(path) || !statSync(path).isFile()) return;
    const file = `audio/${k}${extname(path).toLowerCase()}`;
    files.push({ name: file, data: readFileSync(path) });
    audio.push({ path, file });
  });
  const thumb = join(projectsDir(dataDir), `${id}.webp`);
  if (existsSync(thumb)) files.push({ name: 'thumb.webp', data: readFileSync(thumb) });
  const manifest: Manifest = { format: FORMAT, version: 1, project: { kind: p.kind, name: p.name, state: p.state }, gallery, audio };
  return { name: p.name, zip: zipWrite([{ name: 'brennglas.json', data: Buffer.from(JSON.stringify(manifest)) }, ...files], { deflate: true }) };
}

/** Neues Projekt aus einer Exportdatei; fehlende Galerie-Einträge und Dateien kommen dazu, vorhandene bleiben unverändert. */
export async function importProject(db: DB, dataDir: string, zip: Buffer, onGallery: (id: string) => void): Promise<{ id: string; name: string; kind: string }> {
  const files = zipRead(zip);
  const raw = files.get('brennglas.json');
  let m: Manifest;
  try {
    m = JSON.parse(raw?.toString('utf8') ?? '') as Manifest;
  } catch {
    throw new Error('Not a Brennglas project file');
  }
  if (m?.format !== FORMAT || !m.project) throw new Error('Not a Brennglas project file');
  const id = randomUUID();
  const p = parseProject({ id, kind: m.project.kind, name: m.project.name, state: m.project.state, updated: Date.now() });
  if (!p) throw new Error('Project in the file is damaged');
  const need = (name: string) => {
    const b = files.get(name);
    if (!b) throw new Error(`Missing in the file: ${name}`);
    return b;
  };
  // Galerie: dieselbe ID wie beim Export, damit der Stand ohne Umschreiben passt
  for (const g of m.gallery ?? []) {
    if (!/^[0-9a-f-]{36}$/.test(g.id) || getRow(db, g.id)) continue;
    const data = need(g.file);
    const ext = extname(g.file).toLowerCase();
    const videoPath = g.video ? `videos/${g.id}${ext}` : null;
    if (videoPath) {
      mkdirSync(join(dataDir, 'videos'), { recursive: true });
      writeFileSync(join(dataDir, videoPath), data);
    }
    const saved = await saveOutput(dataDir, g.id, videoPath ? await frameAt(join(dataDir, videoPath), 0) : await sharp(data).png().toBuffer());
    // Eintrag erst, wenn die Dateien liegen, und ohne await dazwischen: sonst bliebe bei einem Fehler ein ewig wartender Job
    insertGeneration(db, { id: g.id, workflow: String(g.workflow), prompt: String(g.prompt ?? ''), params: g.params ?? {} });
    finishDone(db, g.id, { ...saved, videoPath, expandedPrompt: null, durationMs: 0 });
    onGallery(g.id);
  }
  // Uploads unter ihrer ID (Inhalts-Hash des Originals), Vorschau wie beim Hochladen
  for (const [name, data] of files) {
    const im = /^inputs\/([0-9a-f-]{36,64})\.png$/.exec(name);
    if (!im) continue;
    const png = join(dataDir, 'inputs', `${im[1]}.png`);
    if (existsSync(png)) continue;
    mkdirSync(join(dataDir, 'inputs'), { recursive: true });
    writeFileSync(png, data);
    await sharp(data).resize(PREVIEW).webp({ quality: 90 }).toFile(join(dataDir, 'inputs', `${im[1]}.webp`));
  }
  // Tondateien unter ihrem Inhalts-Hash wie beim Hochladen, der Stand zeigt danach auf sie
  const map = new Map<string, string>();
  for (const a of m.audio ?? []) {
    const data = need(a.file);
    const target = join(dataDir, 'audio', `${createHash('sha256').update(data).digest('hex').slice(0, 32)}${extname(a.file)}`);
    mkdirSync(join(dataDir, 'audio'), { recursive: true });
    if (!existsSync(target)) writeFileSync(target, data);
    map.set(a.path, target);
  }
  for (const [name, data] of files) {
    const lm = /^layers\/([0-9a-f]{64})\.png$/.exec(name);
    if (!lm) continue;
    mkdirSync(join(projectsDir(dataDir), id), { recursive: true });
    writeFileSync(join(projectsDir(dataDir), id, `${lm[1]}.png`), data);
  }
  writeProject(dataDir, { ...p, state: rewriteAudio(p.state, map) }, files.get('thumb.webp'));
  return { id, name: p.name, kind: p.kind };
}
export const exportFileName = (name: string) => `${basename(name).replace(/[^\p{L}\p{N} ._-]+/gu, '_').trim() || 'project'}.brennglas`;
