import { afterFactor, statKey, type DurationStats, type Mode, type ModelBench, type ModelSpec, type ParamValue } from '@brennglas/shared';

/** 1× auf der RTX 3090: FLUX Text to Image 2 MP, Mittel des Testsatzes (→ plan_modellhilfe.md Phase 1). */
export const BENCH_UNIT_MS = 10200;
/** Stufe, für die speed/speedEnhanced gelten; andere Stufen stehen in speedAt. */
export const BENCH_MP = 2;

/** Ab so vielen eigenen Läufen gilt der eigene Median statt der Schätzung. */
export const MIN_RUNS = 3;

export interface BenchTimes {
  /** Eigener Median bzw. Schätzung in ms, ohne und mit Prompt-Erweiterung. */
  plain?: { ms: number; own: boolean };
  enhanced?: { ms: number; own: boolean };
  /** Eigene Läufe mit diesen Einstellungen bisher (für „n/3“). */
  runs: number;
}

/** Gemessener Faktor für Modus und Stufe (benchStage); ohne Stufe oder bei Modellen ohne Stufen der Grundwert. */
export function refFactor(b: ModelBench | undefined, mode: Mode, stage: string | undefined, enhanced: boolean): number | undefined {
  const base = b?.stage ?? (b?.speedAt ? String(BENCH_MP) : undefined);
  const set = stage === undefined || base === undefined || stage === base ? b : b?.speedAt?.[stage];
  return (enhanced ? set?.speedEnhanced : set?.speed)?.[mode];
}

/** Faktor eines Statistik-Schlüssels laut Modell-Dateien (Umkehrung von statKey). */
function factorOf(models: ModelSpec[], key: string): number | undefined {
  const m = /^(.*?)(?:@([^+]+))?(\+pe)?$/.exec(key);
  if (!m) return undefined;
  const [, wf, stage, pe] = m;
  for (const model of models) {
    const mode = (Object.entries(model.modes) as [Mode, string][]).find(([, w]) => w === wf)?.[0];
    // Video-Jobs dauern so lange wie der Clip lang ist, ihr Faktor gilt nur für 100 Frames – nicht in den Takt mischen
    if (mode === 'video' || mode === 'interp') return undefined;
    // Musik wächst mit der eingestellten Länge
    if (mode === 'music' || mode === 'cover') return undefined;
    if (mode) return refFactor(model.bench, mode, stage, !!pe);
  }
  return undefined;
}

/** Dauer von 1× auf diesem Rechner: Median über alle eigenen Läufe mit bekanntem Faktor. */
export function unitMs(models: ModelSpec[], stats: DurationStats): number | null {
  const units = Object.entries(stats).flatMap(([k, s]) => {
    const f = factorOf(models, k);
    return f && s.n >= MIN_RUNS ? [s.ms / f] : [];
  }).sort((a, b) => a - b);
  return units.length ? (units[Math.floor(units.length / 2)] as number) : null;
}

/** Eigene Zeit des Workflows bei dieser Stufe, sonst Faktor × Takt dieses Rechners, sonst nichts. */
export function benchTimes(models: ModelSpec[], stats: DurationStats, model: ModelSpec, mode: Mode, stage?: string): BenchTimes {
  const wf = model.modes[mode];
  if (!wf) return { runs: 0 };
  const unit = unitMs(models, stats);
  const pick = (enhanced: boolean) => {
    const own = stats[statKey(wf, stage, enhanced)];
    if (own && own.n >= MIN_RUNS) return { ms: own.ms, own: true };
    const factor = refFactor(model.bench, mode, stage, enhanced);
    return factor && unit ? { ms: factor * unit, own: false } : undefined;
  };
  const plain = pick(false);
  const enhanced = pick(true);
  const runs = Math.max(stats[statKey(wf, stage, false)]?.n ?? 0, stats[statKey(wf, stage, true)]?.n ?? 0);
  return { ...(plain ? { plain } : {}), ...(enhanced ? { enhanced } : {}), runs };
}

export interface ClipShape {
  mp: number;
  /** Lange Kante in px. */
  edge: number;
  frames: number;
  fps: number;
  seconds: number;
  /** Länge steht im Formular; sonst sind es angenommene 5 s. */
  known: boolean;
  /** Format steht fest; „wie Startbild“ ist nur geschätzt. */
  shaped: boolean;
}

/** Seitenverhältnis eines Formatfelds: Zahl oder Text wie „9:16 (Portrait Widescreen)“ (H3). */
function ratioOf(v: ParamValue | undefined): number | undefined {
  if (typeof v === 'number') return v > 0 ? v : undefined;
  const m = /^(\d+):(\d+)/.exec(String(v ?? ''));
  return m ? Number(m[1]) / Number(m[2]) : undefined;
}

/** Was das Formular eines Videomodells gerade ergäbe: Felder vor den Angaben des Modells (clip), Format „wie Startbild“ zählt als 16:9. source: das Video, das weitergeht. */
export function clipShape(model: ModelSpec, val: (key: string) => ParamValue | undefined, source?: { width: number; height: number; fps: number; duration: number } | null): ClipShape {
  const num = (key: string) => { const v = val(key); return typeof v === 'number' && v > 0 ? v : undefined; };
  const fps = num('fps') ?? model.clip?.fps ?? 24;
  const seconds = num('duration') ?? 5;
  if (source) {
    const all = source.duration + seconds;
    return { mp: (source.width * source.height) / 1e6, edge: Math.max(source.width, source.height), frames: Math.round(all * source.fps), fps: source.fps, seconds: all, known: true, shaped: true };
  }
  const shape = ratioOf(val('aspect'));
  const a = shape ?? 16 / 9;
  const ratio = Math.max(a, 1 / a);
  const size = num('size');
  // H3 trägt in size einen Flächenfaktor ≤ 1, dort gilt die Fläche aus der Modell-Datei
  const mp = size !== undefined && size >= 128 ? (size * size * ratio) / 1e6 : model.clip?.mp ?? 1;
  return { mp, edge: Math.round(Math.sqrt(mp * 1e6 * ratio)), frames: Math.round(seconds * fps) + 1, fps, seconds, known: num('duration') !== undefined, shaped: shape !== undefined };
}

/** Dauer eines „Danach“-Schritts am Bild: eigener Median oder geschätzt, ohne eigene Läufe der Wert der RTX 3090. */
export function stepMs(models: ModelSpec[], stats: DurationStats, model: ModelSpec, mode: Mode): number | null {
  const own = benchTimes(models, stats, model, mode).plain;
  const factor = model.bench?.speed[mode];
  return own?.ms ?? (factor === undefined ? null : factor * BENCH_UNIT_MS);
}

/** Dauer eines Video-Schritts: der Faktor gilt für clip.frames bei clip.mp und wächst mit Frames und Quellfläche. Eigene Läufe zählen nur als Takt, ihre Längen sind verschieden. */
export function afterMs(models: ModelSpec[], stats: DurationStats, model: ModelSpec, mode: Mode, clip: { mp: number; frames: number }): number | null {
  const factor = model.bench?.speed[mode];
  const base = model.bench?.clip;
  if (factor === undefined || !base) return null;
  return factor * (unitMs(models, stats) ?? BENCH_UNIT_MS) * (clip.mp / base.mp) * (clip.frames / base.frames);
}

/** Was RIFE nach dem Hochskalieren auf edge px zu rechnen hat: größere Bilder, und je Bild so viele neue, wie der Faktor verlangt. */
export function smoothClip(clip: ClipShape, edge: number): { mp: number; frames: number } {
  return { mp: clip.mp * (edge / clip.edge) ** 2, frames: clip.frames * (afterFactor(clip.fps) - 1) };
}

/** Kurz und gerundet: unter 90 s in Sekunden, sonst Minuten mit einer Stelle. */
export function shortDuration(ms: number, locale: string): string {
  const s = ms / 1000;
  if (s < 90) return `${Math.max(1, Math.round(s))} s`;
  return `${(s / 60).toLocaleString(locale, { maximumFractionDigits: 1 })} min`;
}
