/** Tempo und Tonart eines Stücks, damit ein Cover zur Vorlage passt (→ 014-plan_musik Phase 1). Eingabe: Mono, RATE Hz. */
export const RATE = 22050;
const HOP = 512;
const SIZE = 4096;
/** Schreibweise wie im Feld „Tonart“ der Workflows. */
const MAJOR = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
// Tonprofile nach Krumhansl und Kessler
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** FFT an Ort und Stelle, Länge eine Zweierpotenz. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const r = re[i]!; re[i] = re[j]!; re[j] = r; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    for (let k = 0; k < half; k++) {
      const c = Math.cos((-2 * Math.PI * k) / len);
      const s = Math.sin((-2 * Math.PI * k) / len);
      for (let a = k; a < n; a += len) {
        const b = a + half;
        const r = re[b]! * c - im[b]! * s;
        const i = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - r; im[b] = im[a]! - i;
        re[a] = re[a]! + r; im[a] = im[a]! + i;
      }
    }
  }
}

function correlate(a: number[], b: number[]): number {
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! - ma, y = b[i]! - mb;
    ab += x * y; aa += x * x; bb += y * y;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

export function analyse(x: Float32Array): { bpm: number | null; key: string | null } {
  const frames = Math.floor((x.length - SIZE) / HOP) + 1;
  // unter 6 s steckt kein verlässliches Tempo
  if (frames * HOP < 6 * RATE) return { bpm: null, key: null };
  const window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  const pitch = Int8Array.from({ length: SIZE / 2 }, (_, i) => {
    const f = (i * RATE) / SIZE;
    return f > 55 && f < 2000 ? (((Math.round(12 * Math.log2(f / 440)) + 9) % 12) + 12) % 12 : -1;
  });
  const chroma = new Array<number>(12).fill(0);
  const onset = new Float64Array(frames);
  let last = new Float64Array(SIZE / 2);
  let now = new Float64Array(SIZE / 2);
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < SIZE; i++) re[i] = x[f * HOP + i]! * window[i]!;
    im.fill(0);
    fft(re, im);
    let rise = 0;
    for (let i = 1; i < SIZE / 2; i++) {
      const m = Math.hypot(re[i]!, im[i]!);
      const p = pitch[i]!;
      if (p >= 0) chroma[p]! += m;
      now[i] = Math.log1p(m);
      if (f && now[i]! > last[i]!) rise += now[i]! - last[i]!;
    }
    onset[f] = rise;
    [last, now] = [now, last];
  }
  if (!chroma.some((c) => c > 1e-3)) return { bpm: null, key: null };
  return { bpm: tempo(onset), key: keyOf(chroma) };
}

function keyOf(chroma: number[]): string {
  let best = { v: -2, name: '' };
  for (let k = 0; k < 12; k++) {
    const turned = chroma.map((_, i) => chroma[(i + k) % 12]!);
    for (const [profile, names, kind] of [[MAJ, MAJOR, 'major'], [MIN, MINOR, 'minor']] as const) {
      const v = correlate(turned, profile);
      if (v > best.v) best = { v, name: `${names[k]!} ${kind}` };
    }
  }
  return best.name;
}

/** Autokorrelation der Anschläge; halbes und doppeltes Tempo klingen gleich, darum der Vorzug für die Mitte um 120. */
function tempo(onset: Float64Array): number | null {
  const n = onset.length;
  const flat = Float64Array.from(onset, (v, i) => {
    let sum = 0, c = 0;
    for (let j = Math.max(0, i - 21); j <= Math.min(n - 1, i + 21); j++) { sum += onset[j]!; c++; }
    return Math.max(0, v - sum / c);
  });
  const fps = RATE / HOP;
  const max = Math.min(n - 1, Math.ceil((8 * 60 * fps) / 60) + 1);
  const mean = flat.reduce((a, b) => a + b, 0) / n;
  const ac = Float64Array.from({ length: max + 1 }, (_, l) => {
    let s = 0;
    for (let i = 0; i + l < n; i++) s += (flat[i]! - mean) * (flat[i + l]! - mean);
    return s / (n - l);
  });
  if (!(ac[0]! > 0)) return null;
  const at = (l: number) => (l >= max ? 0 : ac[Math.floor(l)]! * (1 - (l % 1)) + ac[Math.floor(l) + 1]! * (l % 1));
  let best = { v: 0, bpm: 0 };
  for (let bpm = 60; bpm <= 200; bpm += 0.25) {
    const beat = (60 * fps) / bpm;
    const comb = (at(beat) + at(2 * beat) + at(3 * beat) + at(4 * beat) + at(8 * beat)) / 5;
    const v = comb * Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    if (v > best.v) best = { v, bpm };
  }
  return best.v > 0.05 * ac[0]! ? Math.round(best.bpm) : null;
}
