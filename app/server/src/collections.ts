import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { COLLECTION_NAME_MAX, type CollectionInfo, type CollectionKind, type CollectionRef, type ProjectInfo } from '@brennglas/shared';
import { activeCollection, type DB } from './db.ts';
import { projectRefs } from './project-io.ts';
import { listProjects, projectId, projectsDir, readProject } from './projects.ts';

/** Projekte (→ 016-plan_projekte): ordnen Galerie-Einträge und Werke nur zu, Dateien bleiben, wo sie sind. */
export class CollectionError extends Error {}

/** Neue Zugehörigkeit der betroffenen Galerie-Einträge, für offene Seiten. */
export type Members = Record<string, string[]>;
export type KindOf = (workflow: string) => 'image' | 'video' | 'music';

interface CollRow { id: string; name: string; active: number; updated_at: string }

export function getCollection(db: DB, id: string): CollRow | undefined {
  return db.prepare('SELECT id, name, active, updated_at FROM collections WHERE id = ?').get(id) as CollRow | undefined;
}

function refsIn(db: DB, id: string, kind: CollectionKind): string[] {
  return (db.prepare('SELECT ref FROM collection_items WHERE collection_id = ? AND kind = ? ORDER BY rowid').all(id, kind) as { ref: string }[]).map((r) => r.ref);
}

export function collectionsOf(db: DB, kind: CollectionKind, ref: string): string[] {
  return (db.prepare('SELECT collection_id FROM collection_items WHERE kind = ? AND ref = ?').all(kind, ref) as { collection_id: string }[]).map((r) => r.collection_id);
}

const membersOf = (db: DB, gens: Iterable<string>): Members => Object.fromEntries([...gens].map((g) => [g, collectionsOf(db, 'gen', g)]));

/** Alle Projekte, zuletzt geänderte zuerst. Verweise auf Dateien, die es nicht mehr gibt, zählen nicht. */
export function listCollections(db: DB, dataDir: string, kindOf: KindOf): CollectionInfo[] {
  const rows = db.prepare('SELECT id, name, active, updated_at FROM collections ORDER BY updated_at DESC, rowid DESC').all() as CollRow[];
  const counted = db.prepare(`SELECT c.collection_id AS id, g.workflow, COUNT(*) AS n FROM collection_items c JOIN generations g ON g.id = c.ref
    WHERE c.kind = 'gen' AND g.status = 'done' GROUP BY c.collection_id, g.workflow`).all() as { id: string; workflow: string; n: number }[];
  const newest = db.prepare(`SELECT g.id FROM collection_items c JOIN generations g ON g.id = c.ref
    WHERE c.kind = 'gen' AND c.collection_id = ? AND g.status = 'done' ORDER BY g.audio_path IS NOT NULL, g.rowid DESC LIMIT 3`);
  const works = new Map<string, ProjectInfo>();
  if (db.prepare("SELECT 1 FROM collection_items WHERE kind = 'work' LIMIT 1").get()) for (const p of listProjects(dataDir)) works.set(p.id, p);
  return rows.map((r) => {
    const counts = { image: 0, video: 0, music: 0, cut: 0, edit: 0 };
    for (const c of counted) if (c.id === r.id) counts[kindOf(c.workflow)] += c.n;
    const own = refsIn(db, r.id, 'work').flatMap((x) => works.get(x) ?? []);
    for (const p of own) counts[p.kind === 'cut' ? 'cut' : 'edit']++;
    const covers: CollectionInfo['covers'] = (newest.all(r.id) as { id: string }[]).map((g) => ({ kind: 'gen', id: g.id }));
    for (const p of own.sort((a, b) => b.updated - a.updated)) if (covers.length < 3 && p.thumb) covers.push({ kind: 'work', id: p.id, updated: p.updated });
    return { id: r.id, name: r.name, active: r.active === 1, updated: r.updated_at, counts, covers };
  });
}

/** Schnitte und Bildbearbeitungen eines Projekts, zuletzt geänderte zuerst. */
export function collectionWorks(db: DB, dataDir: string, id: string): ProjectInfo[] {
  const own = new Set(refsIn(db, id, 'work'));
  return own.size ? listProjects(dataDir).filter((p) => own.has(p.id)) : [];
}

/** Zugehörigkeit an die Liste von /api/projects hängen. */
export function withCollections(db: DB, list: ProjectInfo[]): ProjectInfo[] {
  return list.map((p) => ({ ...p, collections: collectionsOf(db, 'work', p.id) }));
}

function cleanName(db: DB, raw: unknown, own?: string): string {
  const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, COLLECTION_NAME_MAX).trim() : '';
  if (!name) throw new CollectionError('name expected');
  // in JS verglichen: SQLite kennt Groß/klein nur bei ASCII
  const taken = (db.prepare('SELECT id, name FROM collections').all() as { id: string; name: string }[]).some((c) => c.id !== own && c.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new CollectionError(`A project named "${name}" already exists`);
  return name;
}

export function createCollection(db: DB, rawName: unknown, active = true): string {
  const id = randomUUID();
  const name = cleanName(db, rawName);
  db.transaction(() => {
    db.prepare('INSERT INTO collections (id, name) VALUES (?, ?)').run(id, name);
    if (active) setActive(db, id);
  })();
  return id;
}

export function renameCollection(db: DB, id: string, rawName: unknown): void {
  if (!getCollection(db, id)) throw new CollectionError('Project not found');
  db.prepare('UPDATE collections SET name = ? WHERE id = ?').run(cleanName(db, rawName, id), id);
}

/** Löscht nur das Projekt und seine Zuordnungen, nie Galerie-Einträge oder Werke. */
export function deleteCollection(db: DB, id: string): boolean {
  return db.prepare('DELETE FROM collections WHERE id = ?').run(id).changes > 0;
}

/** null = kein Projekt. */
export function setActive(db: DB, id: string | null): void {
  if (id !== null && !getCollection(db, id)) throw new CollectionError('Project not found');
  db.prepare('UPDATE collections SET active = (id IS ?)').run(id);
}

const touch = (db: DB, id: string) => db.prepare("UPDATE collections SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(id);

/** Inhalts-Hash je Musikstück der Galerie: im Schnitt liegt es nur noch als Tondatei, die nach ihrem Hash heißt. */
const trackHash = new Map<string, string>();
function gensOfTracks(db: DB, dataDir: string, paths: string[]): string[] {
  const names = new Map(paths.filter((p) => existsSync(p)).map((p) => [basename(p, extname(p)), statSync(p).size]));
  if (!names.size) return [];
  const rows = db.prepare('SELECT id, audio_path FROM generations WHERE audio_path IS NOT NULL').all() as { id: string; audio_path: string }[];
  return rows.filter((r) => {
    const file = join(dataDir, r.audio_path);
    if (!trackHash.has(r.id)) {
      // nur gleich große Dateien lesen
      if (!existsSync(file) || ![...names.values()].includes(statSync(file).size)) return false;
      trackHash.set(r.id, createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 32));
    }
    return names.has(trackHash.get(r.id) as string);
  }).map((r) => r.id);
}

/** Galerie-Einträge, die ein Werk benutzt. */
function usedGens(db: DB, dataDir: string, work: string): string[] {
  let state: unknown;
  try {
    state = readProject(dataDir, work)?.state;
  } catch {
    return []; // beschädigt: das Werk selbst zählt trotzdem
  }
  const refs = projectRefs(state);
  const known = db.prepare('SELECT 1 FROM generations WHERE id = ?');
  return [...new Set([...refs.ids.filter((x) => known.get(x)), ...gensOfTracks(db, dataDir, refs.audio)])];
}

/** Hinzufügen; ein Werk bringt mit, was es aus der Galerie benutzt. Unbekanntes wird übergangen. */
export function addItems(db: DB, dataDir: string, id: string, items: CollectionRef[]): Members {
  if (!getCollection(db, id)) throw new CollectionError('Project not found');
  const put = db.prepare('INSERT OR IGNORE INTO collection_items (collection_id, kind, ref) VALUES (?, ?, ?)');
  const known = db.prepare('SELECT 1 FROM generations WHERE id = ?');
  const changed = new Set<string>();
  let works = 0;
  const addGen = (g: string) => { if (put.run(id, 'gen', g).changes) changed.add(g); };
  db.transaction(() => {
    for (const it of items) {
      if (it.kind === 'gen') {
        if (known.get(it.id)) addGen(it.id);
      } else if (projectId(it.id) && existsSync(join(projectsDir(dataDir), `${it.id}.json`))) {
        works += put.run(id, 'work', it.id).changes;
        usedGens(db, dataDir, it.id).forEach(addGen);
      }
    }
    if (changed.size || works) touch(db, id);
  })();
  return membersOf(db, changed);
}

export function removeItems(db: DB, id: string, items: CollectionRef[]): Members {
  if (!getCollection(db, id)) throw new CollectionError('Project not found');
  const del = db.prepare('DELETE FROM collection_items WHERE collection_id = ? AND kind = ? AND ref = ?');
  const changed = new Set<string>();
  db.transaction(() => {
    let n = 0;
    for (const it of items) {
      const hit = del.run(id, it.kind, it.id).changes;
      n += hit;
      if (hit && it.kind === 'gen') changed.add(it.id);
    }
    if (n) touch(db, id);
  })();
  return membersOf(db, changed);
}

/** Vor dem Sichern abfragen: was ein zugeordnetes Werk bisher benutzt. */
export const usedBefore = (db: DB, dataDir: string, work: string): string[] => (collectionsOf(db, 'work', work).length ? usedGens(db, dataDir, work) : []);

/** Nach dem Sichern: ein neues Werk kommt ins Projekt (Kopie: in die ihrer Vorlage), neu Benutztes dazu; was schon in before steht, hat der Nutzer
 *  vielleicht herausgenommen. null = liegt in keinem Projekt. */
export function workSaved(db: DB, dataDir: string, work: string, isNew: { from?: string; into?: string | null } | null, before: string[] = []): Members | null {
  if (isNew) {
    const like = isNew.from ? collectionsOf(db, 'work', isNew.from) : [];
    const into = isNew.into === undefined ? activeCollection(db) : isNew.into;
    const put = db.prepare("INSERT OR IGNORE INTO collection_items (collection_id, kind, ref) SELECT id, 'work', ? FROM collections WHERE id = ?");
    for (const c of like.length ? like : into ? [into] : []) put.run(work, c);
  }
  const own = collectionsOf(db, 'work', work);
  if (!own.length) return null;
  const used = usedGens(db, dataDir, work).filter((g) => !before.includes(g));
  const members: Members = {};
  for (const c of own) {
    Object.assign(members, addItems(db, dataDir, c, used.map((g) => ({ kind: 'gen', id: g }))));
    touch(db, c);
  }
  return members;
}

export function forgetWork(db: DB, work: string): boolean {
  return db.prepare("DELETE FROM collection_items WHERE kind = 'work' AND ref = ?").run(work).changes > 0;
}

/** Fremde Daten: [{ kind: 'gen' | 'work', id }]. */
export function parseRefs(raw: unknown): CollectionRef[] {
  if (!Array.isArray(raw) || !raw.length) throw new CollectionError('items: [{ kind: "gen" | "work", id }] expected');
  return raw.map((x: unknown) => {
    const r = x as { kind?: unknown; id?: unknown } | null;
    if ((r?.kind !== 'gen' && r?.kind !== 'work') || typeof r.id !== 'string') throw new CollectionError('items: [{ kind: "gen" | "work", id }] expected');
    return { kind: r.kind, id: r.id };
  });
}
