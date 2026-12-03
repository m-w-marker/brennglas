import { statKey, type DurationStats, type Mode, type ModelBench, type ModelSpec } from '@brennglas/shared';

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

/** Kurz und gerundet: unter 90 s in Sekunden, sonst Minuten mit einer Stelle. */
export function shortDuration(ms: number, locale: string): string {
  const s = ms / 1000;
  if (s < 90) return `${Math.max(1, Math.round(s))} s`;
  return `${(s / 60).toLocaleString(locale, { maximumFractionDigits: 1 })} min`;
}
