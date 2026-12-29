import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import sharp from 'sharp';
import { AUDIO_NAME } from '@brennglas/shared';
import type { AudioInfo, ParamValue } from '@brennglas/shared';
import { audioInfo, run } from './clips.ts';
import { analyse, RATE } from './music-info.ts';
import { saveOutput, type SavedImage } from './images.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Kürzere Vorlagen kann ACE-Step nicht sinnvoll neu einspielen; die Obergrenze steht in der Map. */
export const SOURCE_MIN = 10;
/** Die Auswertung blockiert den Server rund 0,25 s je 30 s Musik. */
const LISTEN = 120;
const WAVE = { width: 1600, height: 400 };

/** Datei (relativ zu data/) zu einem Audio-Feld: UUID = Musikstück der Galerie, sonst ein Name aus /api/audio – nie ein Pfad. */
export function audioInputPath(value: unknown, galleryAudio: (id: string) => string | null, exists: (rel: string) => boolean): string {
  if (typeof value !== 'string' || !value) throw new Error('Audio expected: gallery ID or uploaded file');
  if (AUDIO_NAME.test(value)) {
    if (!exists(`audio/${value}`)) throw new Error('Uploaded audio not found – please upload it again');
    return `audio/${value}`;
  }
  if (UUID.test(value)) {
    const rel = galleryAudio(value);
    if (!rel || !exists(rel)) throw new Error('This gallery item has no finished music');
    return rel;
  }
  throw new Error('Audio: gallery ID or uploaded file expected');
}

async function viaFfmpeg(ext: string, args: (out: string) => string[], look?: (out: string) => Promise<void>): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'brennglas-music-'));
  try {
    const out = join(dir, `out${ext}`);
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args(out)]);
    await look?.(out);
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Schlüssel wie bei heard: der Inhalt hinter einem Pfad ändert sich nicht
const lengths = new Map<string, Promise<number>>();
/** Vorlage für ComfyUI: eigenes FLAC unverändert, alles andere als FLAC mit höchstens zwei Kanälen. Nur dekodiert stimmt die Länge
 *  (AAC und MP3 ohne Kopf schätzt ffprobe, gemessen 635 statt 60 s), und 8-Bit-WAV lehnt ComfyUI ab. */
export async function readSourceAudio(file: string): Promise<{ data: Buffer; ext: string; duration: number }> {
  const info = await audioInfo(file);
  if (!info) throw new Error('Not a readable audio file');
  if (extname(file).toLowerCase() === '.flac' && info.channels <= 2 && info.duration) return { data: readFileSync(file), ext: '.flac', duration: info.duration };
  let duration = 0;
  // grenze: höchstens 20 min dekodiert, die Vorlage darf 10 min haben; darüber nennt die Absage 1200 s
  const data = await viaFfmpeg('.flac', (out) => ['-i', file, '-map', '0:a:0', '-map_metadata', '-1', '-t', '1200', ...(info.channels > 2 ? ['-ac', '2'] : []), out],
    async (out) => { duration = (await audioInfo(out))?.duration ?? 0; });
  if (!duration) throw new Error('Not a readable audio file');
  lengths.set(file, Promise.resolve(duration));
  return { data, ext: '.flac', duration };
}

// Inhalt je Pfad unveränderlich (Name aus Hash oder Galerie-ID), darum genügt der Pfad als Schlüssel
const heard = new Map<string, Promise<{ bpm: number | null; key: string | null }>>();
function listen(file: string): Promise<{ bpm: number | null; key: string | null }> {
  const known = heard.get(file);
  if (known) return known;
  const fresh = viaFfmpeg('.f32', (out) => ['-i', file, '-map', '0:a:0', '-t', String(LISTEN), '-ac', '1', '-ar', String(RATE), '-f', 'f32le', out])
    .then((b) => analyse(new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength - (b.byteLength % 4)))));
  heard.set(file, fresh);
  fresh.catch(() => heard.delete(file));
  return fresh;
}

function lengthOf(file: string): Promise<number> {
  const known = lengths.get(file);
  if (known) return known;
  const fresh = readSourceAudio(file).then((s) => s.duration);
  lengths.set(file, fresh);
  fresh.catch(() => lengths.delete(file));
  return fresh;
}

/** Länge, Tempo und Tonart; params = Auftrag eines eigenen Stücks, dessen Angaben sind exakt statt geschätzt. */
export async function musicInfo(file: string, params: Record<string, ParamValue> = {}): Promise<AudioInfo> {
  const duration = await lengthOf(file);
  const bpm = typeof params.bpm === 'number' ? params.bpm : null;
  const key = typeof params.key === 'string' ? params.key : null;
  const est = bpm !== null && key !== null ? null : await listen(file);
  return { duration, bpm: bpm ?? est?.bpm ?? null, key: key ?? est?.key ?? null };
}

// OGG als Vorbis: das nehmen Spiele-Engines, und es läuft anders als MP3 ohne Lücke in der Schleife
const EXPORTS = { mp3: ['-c:a', 'libmp3lame', '-b:a', '320k'], ogg: ['-c:a', 'libvorbis', '-q:a', '8'] } as const;
export type ExportFormat = keyof typeof EXPORTS;
export const isExport = (v: unknown): v is ExportFormat => typeof v === 'string' && Object.hasOwn(EXPORTS, v);

/** Fassung zum Weitergeben, ohne Metadaten: ComfyUI schreibt den ganzen Auftrag samt Prompt ins FLAC. */
export const exportMusic = (file: string, format: ExportFormat): Promise<Buffer> =>
  viaFfmpeg(`.${format}`, (out) => ['-i', file, '-map', '0:a:0', '-map_metadata', '-1', ...EXPORTS[format], out]);

/** Wellenform als Vorschaubild. */
export const waveform = (file: string): Promise<Buffer> => viaFfmpeg('.png', (out) => ['-i', file, '-filter_complex',
  `color=c=0x15181d:s=${WAVE.width}x${WAVE.height}[bg];[0:a:0]aformat=channel_layouts=mono,showwavespic=s=${WAVE.width}x${WAVE.height}:colors=0x7fa7b8[w];[bg][w]overlay=format=rgb`,
  '-frames:v', '1', out]);

/** Musikstück samt Wellenform ablegen; scheitert nur die Wellenform, bleibt die Musik mit leerem Vorschaubild erhalten. */
export async function saveMusic(dataDir: string, id: string, data: Buffer, ext: string): Promise<SavedImage & { audioPath: string }> {
  const audioPath = `music/${id}${ext || '.flac'}`;
  mkdirSync(join(dataDir, 'music'), { recursive: true });
  try {
    writeFileSync(join(dataDir, audioPath), data);
  } catch (e) {
    dropMusic(dataDir, id, ext);
    throw e;
  }
  const png = await waveform(join(dataDir, audioPath)).catch((e: Error) => {
    console.error(`Wellenform ${id}:`, e.message);
    return sharp({ create: { ...WAVE, channels: 3, background: '#15181d' } }).png().toBuffer();
  });
  try {
    return { ...(await saveOutput(dataDir, id, png)), audioPath };
  } catch (e) {
    dropMusic(dataDir, id, ext);
    throw e;
  }
}

/** Reste eines Musikstücks ohne fertigen Galerie-Eintrag. */
export function dropMusic(dataDir: string, id: string, ext: string): void {
  for (const p of [`music/${id}${ext || '.flac'}`, `images/${id}.png`, `previews/${id}.webp`, `thumbs/${id}.webp`]) {
    if (existsSync(join(dataDir, p))) rmSync(join(dataDir, p), { force: true });
  }
}
