import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, sep } from 'node:path';
import sharp from 'sharp';
import type { ParamValue } from '@brennglas/shared';
import { frameAt } from './clips.ts';
import { deleteGeneration, finishDone, getRow, insertGeneration, type DB } from './db.ts';
import { PREVIEW, saveOutput } from './images.ts';
import { deleteProject, freeName, parseProject, projectsDir, readProject, writeProject } from './projects.ts';
import { zipRead, zipWrite } from './zip.ts';

/** Projekt als eine Datei (→ plan_projekte Phase 2): Stand samt allen benutzten Bildern, Videos, Tondateien und Ebenen. */
const FORMAT = 'brennglas-project';
interface Manifest {
  format: typeof FORMAT;
  version: 1;
  project: { kind: string; name: string; state: unknown };
  gallery: { id: string; workflow: string; prompt: string; params: Record<string, ParamValue>; file: string; video: boolean }[];
  /** path wie im Stand (seit 0.69.2 der Name im Archiv, davor der absolute Pfad) → Datei im Archiv */
  audio: { path: string; file: string }[];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|flac|ogg)$/i;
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

/** Pfade in Galerie-Angaben (Ton eines Schnitts, Zielordner) tauschen, auch in JSON-Texten darin (→ P-10). */
const DATA = '{data}/';
function swapPaths(params: Record<string, ParamValue>, pairs: [string, string][]): Record<string, ParamValue> {
  const all = pairs.flatMap(([a, b]): [string, string][] => [[JSON.stringify(a).slice(1, -1), b], [a, b]]);
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'string' ? all.reduce((s, [a, b]) => s.split(a).join(b), v) : v]));
}

/** Was ein Export mitnimmt und was fehlt; liest noch keine Datei, damit die Prüfung vor dem Herunterladen billig bleibt. */
function exportPlan(db: DB, dataDir: string, id: string) {
  const p = readProject(dataDir, id);
  if (!p) throw new Error('Project not found');
  const refs = projectRefs(p.state);
  const entries: { name: string; path: string }[] = [];
  const missing: string[] = [];
  const gallery: Manifest['gallery'] = [];
  const own = new Set(refs.inputs);
  for (const gid of refs.ids) {
    if (own.has(gid)) continue;
    const row = getRow(db, gid);
    // Musik liegt im Schnitt als Tondatei, nie als Galerie-Bild: ihre Wellenform wäre ein falsches Bild
    const rel = row?.status === 'done' && !row.audio_path ? row.video_path ?? row.output_path : null;
    if (!row || !rel || !existsSync(join(dataDir, rel))) {
      missing.push(gid.slice(0, 8));
      continue;
    }
    const file = `gallery/${gid}${extname(rel)}`;
    entries.push({ name: file, path: join(dataDir, rel) });
    // Datenordner als Platzhalter (der Import setzt seinen ein), Benutzerordner als ~: kein Benutzername in der Datei
    const params = swapPaths(JSON.parse(row.params_json) as Record<string, ParamValue>, [[dataDir + sep, DATA], [homedir() + sep, '~/']]);
    gallery.push({ id: gid, workflow: row.workflow, prompt: row.prompt, params, file, video: !!row.video_path });
  }
  for (const i of refs.inputs) {
    const f = join(dataDir, 'inputs', `${i}.png`);
    if (existsSync(f)) entries.push({ name: `inputs/${i}.png`, path: f });
    else missing.push(i.slice(0, 8));
  }
  for (const l of refs.layers) {
    const f = join(projectsDir(dataDir), id, `${l}.png`);
    if (existsSync(f)) entries.push({ name: `layers/${l}.png`, path: f });
    else missing.push(l.slice(0, 8));
  }
  const audio: Manifest['audio'] = [];
  const paths = new Map<string, string>();
  refs.audio.forEach((path, k) => {
    // nur Tondateien wie beim Rendern: ein importierter Stand könnte sonst beliebige Dateien in den nächsten Export ziehen
    if (!AUDIO_EXT.test(path) || !existsSync(path) || !statSync(path).isFile()) {
      const name = path.split(/[\\/]/).pop() ?? '';
      missing.push(name);
      paths.set(path, name);
      return;
    }
    // im Stand der Name im Archiv statt des absoluten Pfads (→ P-10)
    const file = `audio/${k}${extname(path).toLowerCase()}`;
    entries.push({ name: file, path });
    audio.push({ path: file, file });
    paths.set(path, file);
  });
  const thumb = join(projectsDir(dataDir), `${id}.webp`);
  if (existsSync(thumb)) entries.push({ name: 'thumb.webp', path: thumb });
  const manifest: Manifest = { format: FORMAT, version: 1, project: { kind: p.kind, name: p.name, state: rewriteAudio(p.state, paths) }, gallery, audio };
  return { name: p.name, entries, manifest, missing };
}

/** Dateien, die ein Projekt braucht (Name wie im Archiv), und was davon fehlt. */
export function workSources(db: DB, dataDir: string, id: string): { files: { name: string; path: string }[]; missing: string[] } {
  const { entries, missing } = exportPlan(db, dataDir, id);
  return { files: entries, missing };
}

/** Quellen, die der Stand nennt, die aber fehlen und darum nicht in die Datei kämen (→ P-11). */
export const exportMissing = (db: DB, dataDir: string, id: string): string[] => exportPlan(db, dataDir, id).missing;

export function exportProject(db: DB, dataDir: string, id: string): { name: string; zip: Buffer } {
  const { name, entries, manifest } = exportPlan(db, dataDir, id);
  const files = entries.map((e) => ({ name: e.name, data: readFileSync(e.path) }));
  return { name, zip: zipWrite([{ name: 'brennglas.json', data: Buffer.from(JSON.stringify(manifest)) }, ...files], { deflate: true }) };
}

/** Importe nacheinander: ein zweiter Import derselben Datei scheiterte sonst an denselben Galerie-IDs und nahm beim Zurücknehmen die Bilder des ersten mit. */
let importing: Promise<unknown> = Promise.resolve();
/** Datei unter ihrem Inhalts-Hash ablegen; andere Größe heißt halb geschrieben (Abbruch beim Hochladen), sie wird ersetzt. */
export function storeHashed(file: string, data: Buffer): void {
  if (existsSync(file) && statSync(file).size === data.length) return;
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(`${file}.part`, data);
    renameSync(`${file}.part`, file);
  } catch (e) {
    rmSync(`${file}.part`, { force: true });
    throw e;
  }
}
export function importProject(db: DB, dataDir: string, zip: Buffer, onGallery: (id: string) => void): Promise<{ id: string; name: string; kind: string }> {
  const run = importing.then(() => importOne(db, dataDir, zip, onGallery));
  importing = run.catch(() => {});
  return run;
}
/** Größtes eigenes Ergebnis (Hochskalieren bis 16384²); sharps Vorgabe liegt knapp darunter und lehnte solche Einträge ab. */
const GALLERY_PIXELS = 16384 * 16384;

/** Neues Projekt aus einer Exportdatei; fehlende Galerie-Einträge und Dateien kommen dazu, vorhandene bleiben unverändert. */
async function importOne(db: DB, dataDir: string, zip: Buffer, onGallery: (id: string) => void): Promise<{ id: string; name: string; kind: string }> {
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
  // Erst alles prüfen und dekodieren, dann schreiben: ein gescheiterter Import ließ sonst Galerie-Einträge zurück (→ P-08)
  const gallery: { g: Manifest['gallery'][number]; data: Buffer; png: Buffer | null }[] = [];
  for (const g of Array.isArray(m.gallery) ? m.gallery : []) {
    // dieselbe ID wie beim Export, damit der Stand ohne Umschreiben passt
    if (typeof g?.id !== 'string' || !/^[0-9a-f-]{36}$/.test(g.id) || getRow(db, g.id)) continue;
    const data = need(g.file);
    gallery.push({ g, data, png: g.video ? null : await sharp(data, { limitInputPixels: GALLERY_PIXELS }).png().toBuffer() });
  }
  const inputs: { file: string; data: Buffer; preview: Buffer }[] = [];
  for (const [name, data] of files) {
    const im = /^inputs\/([0-9a-f-]{36,64})\.png$/.exec(name);
    const file = im ? join(dataDir, 'inputs', `${im[1]}.png`) : '';
    // die Vorschau entsteht zuletzt: fehlt sie, kann das PNG halb sein (Abbruch beim Hochladen oder Import)
    if (file && !(existsSync(file) && existsSync(file.replace(/\.png$/, '.webp')))) inputs.push({ file, data, preview: await sharp(data).resize(PREVIEW).webp({ quality: 90 }).toBuffer() });
  }
  const audio = (Array.isArray(m.audio) ? m.audio : []).map((a) => ({ a, data: need(a.file) }));
  const layers = [...files].flatMap(([name, data]) => {
    const lm = /^layers\/([0-9a-f]{64})\.png$/.exec(name);
    return lm ? [{ file: join(projectsDir(dataDir), id, `${lm[1]}.png`), data }] : [];
  });

  const made: string[] = [];
  const rows: string[] = [];
  const put = (file: string, data: Buffer) => {
    mkdirSync(dirname(file), { recursive: true });
    // über Zwischendatei: ein Abbruch ließe sonst eine halbe Datei, die der nächste Import für vorhanden hält; Vorhandenes räumt undo nicht weg
    made.push(`${file}.part`, ...(existsSync(file) ? [] : [file]));
    writeFileSync(`${file}.part`, data);
    renameSync(`${file}.part`, file);
  };
  // Bricht das Schreiben doch ab (kaputtes Video, volle Platte), geht alles Angelegte wieder weg
  const undo = () => {
    for (const g of rows) deleteGeneration(db, g);
    for (const f of made) rmSync(f, { force: true });
    deleteProject(dataDir, id);
  };
  let name = p.name;
  try {
    for (const { g, data, png } of gallery) {
      const videoPath = g.video ? `videos/${g.id}${extname(g.file).toLowerCase()}` : null;
      if (videoPath) put(join(dataDir, videoPath), data);
      const frame = png ?? await frameAt(join(dataDir, videoPath as string), 0);
      made.push(...[`images/${g.id}.png`, `previews/${g.id}.webp`, `thumbs/${g.id}.webp`].map((f) => join(dataDir, f)).filter((f) => !existsSync(f)));
      const saved = await saveOutput(dataDir, g.id, frame);
      const params = swapPaths(g.params ?? {}, [[DATA, `${dataDir.replaceAll('\\', '/')}/`]]);
      // Eintrag erst, wenn die Dateien liegen, und ohne await dazwischen: sonst bliebe bei einem Fehler ein ewig wartender Job
      insertGeneration(db, { id: g.id, workflow: String(g.workflow), prompt: String(g.prompt ?? ''), params, into: null });
      rows.push(g.id);
      finishDone(db, g.id, { ...saved, videoPath, expandedPrompt: null, durationMs: 0 });
    }
    // Uploads unter ihrer ID (Inhalts-Hash des Originals), Vorschau wie beim Hochladen
    for (const i of inputs) {
      put(i.file, i.data);
      put(i.file.replace(/\.png$/, '.webp'), i.preview);
    }
    // Tondateien unter ihrem Inhalts-Hash wie beim Hochladen, der Stand zeigt danach auf sie
    const map = new Map<string, string>();
    for (const { a, data } of audio) {
      const target = join(dataDir, 'audio', `${createHash('sha256').update(data).digest('hex').slice(0, 32)}${extname(a.file)}`);
      // Name = Inhalts-Hash: eine andere Größe heißt halb geschrieben (Abbruch beim Hochladen)
      if (!existsSync(target) || statSync(target).size !== data.length) put(target, data);
      map.set(typeof a.path === 'string' ? a.path : a.file, target);
    }
    for (const l of layers) put(l.file, l.data);
    name = freeName(dataDir, p.kind, p.name, id);
    writeProject(dataDir, { ...p, name, state: rewriteAudio(p.state, map) }, files.get('thumb.webp'));
  } catch (e) {
    undo();
    throw e;
  }
  for (const g of rows) onGallery(g);
  return { id, name, kind: p.kind };
}
// kein basename: „Schnitt 12/22“ hieße sonst „22.brennglas“, Schrägstriche ersetzt schon der Ausdruck
export const exportFileName = (name: string) => `${name.replace(/[^\p{L}\p{N} ._-]+/gu, '_').trim() || 'project'}.brennglas`;
