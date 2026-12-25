import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Generation, ParamValue } from '@brennglas/shared';
import { concatClips, frameAt, type ConcatOptions } from './clips.ts';
import { posterAt, type Join, type ShotEdit } from './concat-plan.ts';
import { saveOutput, type SavedImage } from './images.ts';

/** Höchstzahl der Clips eines Schnitts, wie /api/concat. */
export const FILM_MAX = 30;

/** Blende zwischen den Stücken einer Bilderkette in s: beide malen das gemeinsame Bild etwas anders neu, hart geschnitten sprang die Zeichnung. */
export const CHAIN_FADE = 1 / 3;

/** Angaben am Stück (Weiterführen, Bilderkette): daraus fügt der Server den Film, sobald das letzte fertig ist. → plan_video_workflows Phase 3 */
export const filmMeta = (filmId: string, shots: string[], edits: ShotEdit[], joins: Join[]): Record<string, ParamValue> =>
  ({ filmId, filmShots: shots.join(','), filmEdits: JSON.stringify(edits), filmJoins: JSON.stringify(joins) });

export const filmShots = (params: Record<string, ParamValue>): string[] => (typeof params.filmShots === 'string' ? params.filmShots.split(',').filter(Boolean) : []);

/** Clips des verlängerten Films. Ein selbst gefügter Film (film: true) zählt mit seinen Stücken, sonst litte das Bild mit jeder Verlängerung unter einem weiteren Kodieren –
 *  es sei denn, eins davon ist gelöscht (has) oder kam mit einem importierten Projekt nicht mit. */
export function extendFilm(source: Generation, piece: string, has: (id: string) => boolean): { shots: string[]; edits: ShotEdit[]; joins: Join[] } {
  const own = source.params.film === true && typeof source.params.shots === 'string' ? source.params.shots.split(',') : [];
  if (!own.length || own.length >= FILM_MAX || !own.every(has)) return { shots: [source.id, piece], edits: [{}, {}], joins: [{ duration: 0 }] };
  return {
    shots: [...own, piece], edits: [...(JSON.parse(String(source.params.edits)) as ShotEdit[]), {}],
    joins: [...(JSON.parse(String(source.params.joins)) as Join[]), { duration: 0 }],
  };
}

/** Rendert einen Schnitt nach data/videos samt Vorschaubildern. */
export async function renderCut(dataDir: string, id: string, files: string[], options: ConcatOptions): Promise<SavedImage & { videoPath: string }> {
  const videoPath = `videos/${id}.${options.format ?? 'mp4'}`;
  mkdirSync(join(dataDir, 'videos'), { recursive: true });
  const plan = await concatClips(files, options, join(dataDir, videoPath));
  const shots = plan.shots.slice(0, files.length).map((s, i) => (options.edits?.[i]?.gap ? null : s));
  return { ...(await saveOutput(dataDir, id, await frameAt(join(dataDir, videoPath), posterAt(shots, plan.duration)))), videoPath };
}

/** Reste eines gescheiterten Schnitts: ohne fertigen Galerie-Eintrag fände sie niemand wieder. */
export function dropCut(dataDir: string, id: string, format = 'mp4'): void {
  for (const p of [`videos/${id}.${format}`, `images/${id}.png`, `previews/${id}.webp`, `thumbs/${id}.webp`]) rmSync(join(dataDir, p), { force: true });
}
