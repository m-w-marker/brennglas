/** Wellenform und Taktspitzen einer Tondatei (→ plan_schnitt_ausbau Phase 2), einmal je Datei im Browser dekodiert. */
/** peak = lautester Wert: die Wellenform wird darauf hochgezogen, sonst bleibt leiser Ton ein Strich. */
export interface Wave { duration: number; peaks: Float32Array; rate: number; onsets: number[]; peak: number }

const cache = new Map<string, Promise<Wave | null>>();
export function wave(url: string): Promise<Wave | null> {
  let p = cache.get(url);
  if (!p) {
    p = load(url).catch(() => null);
    cache.set(url, p);
  }
  return p;
}

/** Werte je Sekunde: fein genug für Schnitte auf einzelne Schläge. */
const RATE = 100;

async function load(url: string): Promise<Wave> {
  const buf = await (await fetch(url)).arrayBuffer();
  const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf);
  const ch = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const step = Math.max(1, Math.floor(audio.sampleRate / RATE));
  const n = Math.ceil(audio.length / step);
  const peaks = new Float32Array(n);
  const energy = new Float32Array(n);
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const end = Math.min(audio.length, (k + 1) * step);
    let m = 0;
    let e = 0;
    for (let i = k * step; i < end; i++) {
      let v = 0;
      for (const c of ch) v += Math.abs(c[i] ?? 0);
      v /= ch.length;
      if (v > m) m = v;
      e += v * v;
    }
    peaks[k] = m;
    energy[k] = e / Math.max(1, end - k * step);
    sum += energy[k] ?? 0;
  }
  // Taktspitze: Energie springt deutlich über das Mittel der letzten 0,2 s, höchstens alle 0,15 s eine
  const mean = sum / Math.max(1, n);
  const onsets: number[] = [];
  let last = -100;
  for (let k = 20; k < n; k++) {
    let before = 0;
    for (let j = k - 20; j < k; j++) before += energy[j] ?? 0;
    before /= 20;
    const e = energy[k] ?? 0;
    if (e > before * 2.5 && e > mean * 0.5 && k - last >= 15) {
      onsets.push(k / RATE);
      last = k;
    }
  }
  return { duration: audio.duration, peaks, rate: RATE, onsets, peak: peaks.reduce((a, b) => Math.max(a, b), 0) };
}

/** Ausschnitt from–to (Sekunden der Datei, rückwärts wenn from > to) in width × height Pixel, gespiegelt um die Mitte; gain = Lautstärke. */
export function drawWave(canvas: HTMLCanvasElement, w: Wave, from: number, to: number, color: string, width: number, height: number, gain = 1) {
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, width, height);
  g.fillStyle = color;
  const per = ((to - from) * w.rate) / width;
  for (let x = 0; x < width; x++) {
    const a = Math.floor(from * w.rate + x * per);
    const b = Math.max(a + 1, Math.floor(from * w.rate + (x + 1) * per));
    let m = 0;
    for (let k = a; k < b && k < w.peaks.length; k++) m = Math.max(m, w.peaks[k] ?? 0);
    const bar = Math.max(1, Math.min(1, (m / Math.max(w.peak, 0.001)) * gain) * height);
    g.fillRect(x, (height - bar) / 2, 1, bar);
  }
}
