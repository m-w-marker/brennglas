import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { coverFit, type VideoCover } from '@brennglas/shared';

/** Content-Type eines hochgeladenen Videos → Endung der Ablage in data/inputs/. */
export const VIDEO_TYPES: Readonly<Record<string, string>> = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv' };
const EXTS = [...new Set(Object.values(VIDEO_TYPES))];
const HASH = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Datei (relativ zu data/) zu einem Video-Feld: Hash = hochgeladenes Video, UUID = Video eines Galerie-Eintrags. */
export function videoInputPath(value: unknown, galleryVideo: (id: string) => string | null, exists: (rel: string) => boolean): string {
  if (typeof value !== 'string') throw new Error('Video expected');
  if (HASH.test(value)) {
    const rel = EXTS.map((e) => `inputs/${value}${e}`).find(exists);
    if (!rel) throw new Error('Uploaded video not found – please upload it again');
    return rel;
  }
  if (UUID.test(value)) {
    const rel = galleryVideo(value);
    if (!rel || !exists(rel)) throw new Error('This gallery item has no finished video');
    return rel;
  }
  throw new Error('Video: gallery ID or uploaded video expected');
}

/** Startzeit eines Frames; gleiche Formel im Graphen (h3v2v-v2v, „Start in s“). Bei 24/25 fps trifft der Loader genau diesen Frame. */
export const frameSeconds = (frame: number, fps: number): number => Math.max(0, frame / fps);

/** Frames ab 0 gezählt: höchster gültiger Start- oder Bildfeld-Frame ist frameCount − 1. */
export const frameCount = (info: { duration: number; fps: number }): number => Math.round(info.duration * info.fps);

/** Seek-Argumente wie VHS_LoadVideoFFmpeg (load_video_nodes.py): ab 4 s grob vor -i, Rest danach – sonst läge das 24-fps-Raster anders. */
export function loaderSeek(at: number): { pre: string[]; post: string[] } {
  if (!(at > 0)) return { pre: [], post: [] };
  return at > 4 ? { pre: ['-ss', String(at - 4)], post: ['-ss', '4'] } : { pre: [], post: ['-ss', String(at)] };
}

/** Passt das Video zu den Feldern (Tonspur, Start + Länge)? Grund als Text, sonst null; sonst scheitert der Job erst nach dem Rechnen. */
export function videoFitError(key: string, cover: VideoCover, value: (field: string) => unknown, info: { duration: number; hasAudio: boolean; fps: number }): string | null {
  if (cover.audioIf && value(cover.audioIf) === true && !info.hasAudio) return `${key}: the video has no sound track – switch off ${cover.audioIf}`;
  if (!cover.length) return null;
  const frame = cover.startFrame ? Number(value(cover.startFrame) ?? 0) : 0;
  const length = Number(value(cover.length));
  const margin = cover.margin ?? 0;
  const fit = coverFit({ frame, fps: info.fps, duration: info.duration, length, margin });
  if (fit.ok) return null;
  const what = `Video too short: from frame ${frame} on it has ${Math.max(0, fit.have).toFixed(1)} s, but ${length} s length needs ${fit.need.toFixed(1)} s (length + ${margin} s run-out).`;
  return fit.latest >= 0 ? `${what} Start at frame ${fit.latest} or earlier.` : `${what} Use a longer video (at least ${fit.need.toFixed(1)} s).`;
}

/** Upload gestreamt ablegen (kein Größendeckel), gleicher Inhalt = gleiche ID; created sagt, ob die Datei erst jetzt entstand (nur dann darf der Aufrufer sie wieder löschen). */
// grenze: Videos bleiben beim Löschen von Einträgen liegen (Parameter werden nicht abgeglichen), aufräumen wenn inputs/ wächst
export async function saveVideoInput(dataDir: string, body: Readable, contentType: string): Promise<{ inputId: string; rel: string; created: boolean }> {
  const ext = VIDEO_TYPES[contentType.split(';')[0]?.trim().toLowerCase() ?? ''];
  if (!ext) throw new Error('Video expected as MP4, WebM, MOV or MKV');
  mkdirSync(join(dataDir, 'inputs'), { recursive: true });
  // eigener Zwischenname je Upload: der Hash steht erst am Ende fest, und eine halbe Datei darf nie als vorhanden gelten
  const part = join(dataDir, 'inputs', `upload-${randomUUID()}.part`);
  const hash = createHash('sha256');
  try {
    await pipeline(body, new Transform({ transform(chunk: Buffer, _enc, done) { hash.update(chunk); done(null, chunk); } }), createWriteStream(part));
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
  const inputId = hash.digest('hex');
  const rel = `inputs/${inputId}${ext}`;
  if (existsSync(join(dataDir, rel))) {
    rmSync(part, { force: true });
    return { inputId, rel, created: false };
  }
  renameSync(part, join(dataDir, rel));
  return { inputId, rel, created: true };
}
