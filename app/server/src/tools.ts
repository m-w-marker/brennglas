// ffmpeg und ffprobe: die Fassung aus install.bat (app/runtime/ffmpeg) vor der im PATH.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FFMPEG_DIR = join(fileURLToPath(new URL('../../', import.meta.url)), 'runtime', 'ffmpeg');

export function toolPath(name: 'ffmpeg' | 'ffprobe', dir = FFMPEG_DIR, exists: (f: string) => boolean = existsSync): string {
  const local = join(dir, 'bin', `${name}.exe`);
  return exists(local) ? local : name;
}

/** Was die App von ffmpeg braucht: H.264 fürs MP4, VP9 und Opus fürs WebM (AAC ist eingebaut). */
export const NEEDED_ENCODERS = ['libx264', 'libvpx-vp9', 'libopus'];

/** Encoder aus want, die in der Ausgabe von `ffmpeg -encoders` fehlen; ein ffmpeg im PATH kann ohne VP9 gebaut sein. */
export function missingEncoders(listing: string, want: readonly string[] = NEEDED_ENCODERS): string[] {
  const have = new Set(listing.split(/\r?\n/).map((l) => /^\s*[VAS][A-Z.]{5}\s+(\S+)/.exec(l)?.[1]));
  return want.filter((e) => !have.has(e));
}
