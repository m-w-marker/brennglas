// Reine Planung für Video-Jobs: Frames finden, Blöcke schneiden, Nummernmuster erkennen. Ohne I/O, darum im Harness.

const FRAME_EXT = /\.(png|jpe?g|tiff?|webp)$/i;
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|avi|m4v)$/i;

export const isVideoFile = (name: string): boolean => VIDEO_EXT.test(name);

/** Präfix für die Frames einer Videodatei: Name ohne Endung, nur Zeichen, die ffmpeg-Muster und Windows vertragen. */
export function videoStem(base: string): string {
  return base.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'video';
}

/** Quellen mit gleichem Namen ohne Endung (a.png + A.jpg): beide schrieben in dieselbe Zieldatei. */
export function sameBase(frames: string[]): string[] {
  const seen = new Map<string, string>();
  const out: string[] = [];
  for (const f of frames) {
    const b = f.replace(/\.[^.]+$/, '').toLowerCase();
    const prev = seen.get(b);
    if (prev) out.push(`${prev} + ${f}`);
    else seen.set(b, f);
  }
  return out;
}

/** name.ext, sonst name_2.ext, name_3.ext … – ein früheres Video im Ziel wird nie überschrieben. */
export function freeName(taken: (file: string) => boolean, name: string, ext: string): string {
  for (let i = 1; ; i++) {
    const f = i === 1 ? `${name}.${ext}` : `${name}_${i}.${ext}`;
    if (!taken(f)) return f;
  }
}

/** * und ? wie im Dateimanager, ohne Groß/klein; alles andere wörtlich. */
export function wildcard(pattern: string): RegExp {
  const body = pattern.trim() || '*';
  return new RegExp(`^${body.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
}

/** Bilddateien, die zum Filter passen, natürlich sortiert (frame_2 vor frame_10). */
export function listFrames(names: string[], pattern: string): string[] {
  const re = wildcard(pattern);
  return names.filter((n) => FRAME_EXT.test(n) && re.test(n))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
}

/** Frames je Block: budget in Quell-Megapixeln × Frames × Faktor m, abgerundet auf Vielfache von step (→ plan_upscaler_neu). */
export function blockSize(srcW: number, srcH: number, budget: number, step = 1, m = 1): number {
  const mp = ((srcW * srcH) / 1e6) * m;
  const n = Math.max(4, Math.min(150, Math.floor(budget / Math.max(mp, 0.1))));
  return step > 1 ? Math.max(step, n - (n % step)) : n;
}

/** Ausgabe-Indizes, die Quellframe i gehören: bei m-facher Interpolation die Zwischenbilder davor und er selbst. */
export function ownedOutputs(i: number, m: number): number[] {
  return i === 0 ? [0] : Array.from({ length: m }, (_, k) => (i - 1) * m + 1 + k);
}

/** Ausgabe k eines Blocks (am Stück, Vorlauf vorn) gehört zu Index all[0]·m + k; Ausgaben des Vorlaufs fallen weg. */
export function blockOutputs(all: number[], firstOwn: number, m: number): { k: number; idx: number }[] {
  const from = ownedOutputs(firstOwn, m)[0] as number;
  const out: { k: number; idx: number }[] = [];
  for (let k = 0; k < (all.length - 1) * m + 1; k++) {
    const idx = (all[0] as number) * m + k;
    if (idx >= from) out.push({ k, idx });
  }
  return out;
}

/** Namen der (n−1)·m+1 Ausgaben, fortgezählt im Muster der Quelle; null, wenn die Quelle nicht lückenlos nummeriert ist. */
export function interpNames(bases: string[], m: number): string[] | null {
  const seq = sequencePattern(bases);
  if (!seq) return null;
  const width = Number(/%0(\d+)d$/.exec(seq.pattern)?.[1] ?? 0);
  // grenze: feste Breite, ab 10^Breite Ausgaben wächst die Zahl und das Video-Muster greift nicht mehr
  return Array.from({ length: (bases.length - 1) * m + 1 }, (_, i) => `${seq.prefix}${String(seq.start + i).padStart(width, '0')}`);
}

export interface Block {
  /** Vorlauf für den zeitlichen Zusammenhang; wird mitgerechnet, aber nicht gespeichert. */
  ctx: number[];
  frames: number[];
}

/** Nur fehlende Frames, in Läufen am Stück; jeder Block bekommt bis zu ctx Frames Vorlauf aus der Quelle. */
export function planBlocks(total: number, done: (i: number) => boolean, size: number, ctx: number): Block[] {
  const blocks: Block[] = [];
  let cur: number[] = [];
  const flush = () => {
    if (cur.length === 0) return;
    const first = cur[0] as number;
    const pre = Array.from({ length: Math.min(ctx, first) }, (_, k) => first - Math.min(ctx, first) + k);
    blocks.push({ ctx: pre, frames: cur });
    cur = [];
  };
  for (let i = 0; i < total; i++) {
    if (done(i)) { flush(); continue; }
    cur.push(i);
    if (cur.length >= size) flush();
  }
  flush();
  return blocks;
}

/** ffmpeg-Ausgabe für eine Bildfolge; out_range=tv, weil JPG-Bilder sonst ein Video im vollen Farbbereich ergeben (yuvj420p). */
export function sequenceVideoArgs(format: string, crf: number): string[] {
  const vf = ['-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2,scale=out_range=tv'];
  return format === 'prores'
    ? [...vf, '-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le']
    : [...vf, '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
}

/** Muster für ffmpeg, wenn alle Namen gleich aufgebaut und lückenlos nummeriert sind: shot_%04d ab 1. */
export function sequencePattern(bases: string[]): { pattern: string; prefix: string; start: number } | null {
  const parts = bases.map((b) => /^(.*?)(\d+)$/.exec(b));
  const first = parts[0];
  if (!first?.[2]) return null;
  const prefix = first[1] ?? '';
  const width = first[2].length;
  const start = Number(first[2]);
  if (!parts.every((m, i) => m && m[1] === prefix && Number(m[2]) === start + i)) return null;
  const digits = parts.map((m) => m?.[2] ?? '');
  // Gleich breit → %04d; wächst die Breite (9 → 10), nur ohne führende Nullen → %d
  const fmt = digits.every((d) => d.length === width) ? `%0${width}d` : digits.every((d) => !d.startsWith('0')) ? '%d' : null;
  return fmt ? { pattern: `${prefix.replace(/%/g, '%%')}${fmt}`, prefix, start } : null;
}
