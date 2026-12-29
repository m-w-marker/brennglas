import { createHash } from 'node:crypto';
import { constants, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { copyFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { CopyResult } from '@brennglas/shared';
import { CollectionError, collectionWorks, getCollection, type KindOf } from './collections.ts';
import type { DB, GenRow } from './db.ts';
import { spaceAt } from './install/setup.ts';
import { exportProject, workSources } from './project-io.ts';

/** „Alles in einen Ordner kopieren“ (→ 016-plan_projekte Phase 3): stabile Namen, darum kopiert ein zweiter Lauf nur Neues. */
const FOLDERS = {
  de: { image: 'Bilder', video: 'Videos', music: 'Musik', cut: 'Schnitte', edit: 'Bildbearbeitung', used: 'Importiert', gaps: 'unvollständig' },
  en: { image: 'Images', video: 'Videos', music: 'Music', cut: 'Cuts', edit: 'Image edits', used: 'Imported', gaps: 'incomplete' },
} as const;
export type CopyLang = keyof typeof FOLDERS;

/** Als Datei- oder Ordnername unter Windows erlaubt: keine verbotenen Zeichen, kein Punkt am Ende, kein Gerätename. */
export function safeName(raw: string, max = 50): string {
  const s = [...raw.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').replace(/[. ]+$/, '').replace(/^\.+/, '').trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}

const two = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const minute = (d: Date) => `${day(d)} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;

/** Verknüpfungen aufgelöst; was es noch nicht gibt, hängt am nächsten vorhandenen Ordner. */
function real(p: string): string {
  const up = dirname(p);
  return existsSync(p) ? realpathSync.native(p) : up === p ? p : join(real(up), basename(p));
}

/** Virenscanner halten frisch Geschriebenes kurz fest. */
async function settle(part: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await rename(part, to);
    } catch (e) {
      if (i === 4 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

interface Entry { file: string; from?: string; work?: string; size: number }

/** Was in den Ordner gehört, mit Zielnamen; missing = genannte Quellen, die es nicht mehr gibt. */
export function copyPlan(db: DB, dataDir: string, id: string, kindOf: KindOf, lang: CopyLang): { folder: string; entries: Entry[]; missing: string[] } {
  const coll = getCollection(db, id);
  if (!coll) throw new CollectionError('Project not found');
  const dirs = FOLDERS[lang];
  const entries = new Map<string, Entry>();
  const missing = new Set<string>();
  const rows = db.prepare(`SELECT g.* FROM collection_items c JOIN generations g ON g.id = c.ref
    WHERE c.kind = 'gen' AND c.collection_id = ? AND g.status = 'done' ORDER BY g.rowid`).all(id) as GenRow[];
  for (const g of rows) {
    const kind = kindOf(g.workflow);
    const rel = g.audio_path ?? g.video_path ?? (kind === 'image' ? g.output_path : null);
    const label = [day(new Date(g.created_at)), safeName(g.prompt), g.id.slice(0, 8)].filter(Boolean).join(' ');
    // Hochskaliertes aus einem Ordner liegt im gewählten Ziel, hier gibt es nur die Vorschau
    if (!rel || !existsSync(join(dataDir, rel))) {
      missing.add(g.prompt.slice(0, 80) || g.id.slice(0, 8));
      continue;
    }
    const from = join(dataDir, rel);
    const file = join(dirs[g.audio_path ? 'music' : g.video_path ? 'video' : 'image'], `${label}${extname(rel)}`);
    entries.set(file, { file, from, size: statSync(from).size });
  }
  for (const w of collectionWorks(db, dataDir, id)) {
    if (w.broken) {
      missing.add(w.name);
      continue;
    }
    const src = workSources(db, dataDir, w.id);
    src.missing.forEach((m) => missing.add(`${w.name}: ${m}`));
    // Stand der letzten Änderung im Namen: ein geänderter Schnitt kommt als neue Datei dazu, der alte bleibt; ebenso der vollständige nach einem mit Lücken
    const gaps = src.missing.length ? ` ${dirs.gaps}` : '';
    const file = join(dirs[w.kind === 'cut' ? 'cut' : 'edit'], `${safeName(w.name) || w.id.slice(0, 8)} ${minute(new Date(w.updated))} ${w.id.slice(0, 4)}${gaps}.brennglas`);
    entries.set(file, { file, work: w.id, size: src.files.reduce((n, f) => n + (existsSync(f.path) ? statSync(f.path).size : 0), 0) });
    for (const f of src.files.filter((x) => /^(audio|inputs)\//.test(x.name))) {
      // eigene Dateien heißen nach ihrem Inhalt; bei fremden Pfaden trennt der Pfad zwei gleichnamige
      const stem = basename(f.path, extname(f.path));
      const name = /^[0-9a-f-]{32,64}$/.test(stem) ? stem : `${safeName(stem)} ${createHash('sha256').update(f.path).digest('hex').slice(0, 8)}`;
      const to = join(dirs.used, `${name}${extname(f.path).toLowerCase()}`);
      entries.set(to, { file: to, from: f.path, size: statSync(f.path).size });
    }
  }
  const name = safeName(coll.name, 80);
  // „a/b“ und „a b“ ergeben denselben Ordner: das spätere Projekt bekommt seine ID dazu
  const twin = (db.prepare('SELECT name FROM collections WHERE rowid < (SELECT rowid FROM collections WHERE id = ?)').all(id) as { name: string }[])
    .some((c) => safeName(c.name, 80).toLowerCase() === name.toLowerCase());
  return { folder: !name || twin ? `${name} ${coll.id.slice(0, 8)}`.trim() : name, entries: [...entries.values()], missing: [...missing] };
}

let busy = false;

export async function copyCollection(
  db: DB, dataDir: string, id: string, o: { dst: unknown; lang: CopyLang; kindOf: KindOf; free?: (p: string) => number; progress?: (done: number, total: number) => void },
): Promise<CopyResult> {
  const dst = typeof o.dst === 'string' ? o.dst.trim().replace(/^"(.*)"$/, '$1') : '';
  if (!dst || !isAbsolute(dst)) throw new CollectionError('Target folder: full path expected');
  // nur eine Ebene anlegen: ein Tippfehler im Pfad baute sonst einen ganzen Ordnerbaum
  if (!existsSync(dst) && !existsSync(dirname(resolve(dst)))) throw new CollectionError(`Folder not found: ${dirname(resolve(dst))}`);
  if (existsSync(dst) && !statSync(dst).isDirectory()) throw new CollectionError('Target folder: this is a file');
  if (busy) throw new CollectionError('Another project is being copied right now');
  busy = true;
  try {
    const plan = copyPlan(db, dataDir, id, o.kindOf, o.lang);
    const folder = join(resolve(dst), plan.folder);
    const inside = relative(real(resolve(dataDir)), real(folder));
    if (!inside || (!inside.startsWith('..') && !isAbsolute(inside))) throw new CollectionError('The target folder must be outside the data folder of Brennglas');
    const todo = plan.entries.filter((e) => !existsSync(join(folder, e.file)));
    const need = todo.reduce((n, e) => n + e.size, 0);
    const free = (o.free ?? ((p) => spaceAt(p).free))(dst);
    if (need > free) throw new CollectionError(`Not enough space: ${(need / 1024 ** 3).toFixed(1)} GB needed, ${(free / 1024 ** 3).toFixed(1)} GB free`);
    mkdirSync(folder, { recursive: true });
    const missing = [...plan.missing];
    let copied = 0;
    for (const [i, e] of todo.entries()) {
      o.progress?.(i, todo.length);
      const to = join(folder, e.file);
      const part = `${to}.part`;
      try {
        // Quelle zuerst: ist sie inzwischen weg, geht der Rest trotzdem weiter
        const zip = e.work ? exportProject(db, dataDir, e.work).zip : null;
        if (e.from && !existsSync(e.from)) throw new Error('gone');
        mkdirSync(dirname(to), { recursive: true });
        if (zip) await writeFile(part, zip);
        else await copyFile(e.from as string, part, constants.COPYFILE_FICLONE);
        await settle(part, to);
        copied++;
      } catch (err) {
        await rm(part, { force: true }).catch(() => {});
        // Platte voll, abgezogen oder schreibgeschützt: jede weitere Datei scheiterte genauso
        if (['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EIO'].includes((err as NodeJS.ErrnoException).code ?? '') || !existsSync(folder)) {
          throw new CollectionError(`Stopped after ${copied} of ${todo.length} files: ${(err as Error).message}`);
        }
        missing.push(basename(e.file));
      }
    }
    o.progress?.(todo.length, todo.length);
    return { folder, copied, kept: plan.entries.length - todo.length, missing };
  } finally {
    busy = false;
  }
}
