import type { ParamValue } from '@brennglas/shared';
import { coerce, findNodeId, type Workflow } from './comfy/workflow.ts';

/** Pythons round (Hälfte zur geraden Zahl); mit Math.round wiche die Vorhersage bei x,5 vom Node ab. */
export function pyRound(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1;
}

/** Was ImageScaleToTotalPixels und ResolutionSelector aus w×h (Bild oder Seitenverhältnis) bei mp rechnen, gleiche Formel wie in comfy_extras. */
export function nodeSize(w: number, h: number, mp: number, step: number): { width: number; height: number } {
  const s = Math.sqrt((mp * 1024 * 1024) / (w * h));
  return { width: pyRound((w * s) / step) * step, height: pyRound((h * s) / step) * step };
}

/** Größte Megapixel-Zahl ab 1 abwärts, bei der der Node höchstens area Pixel und höchstens maxShort an der kurzen Kante liefert. */
export function fitMegapixels(w: number, h: number, step: number, area: number, maxShort = Infinity): { mp: number; width: number; height: number } {
  for (let k = 2000; k > 200; k--) {
    const size = nodeSize(w, h, k / 2000, step);
    if (size.width * size.height <= area && Math.min(size.width, size.height) <= maxShort) return { mp: k / 2000, ...size };
  }
  return { mp: 0.1, ...nodeSize(w, h, 0.1, step) };
}

/** Setzt jedes verborgene fit-Feld; image = Größe des Hauptbilds, Format-Felder liefern ihr Verhältnis („16:9 …“) selbst. */
export function fitParams(wf: Workflow, params: Record<string, ParamValue>, image: { w: number; h: number } | null): void {
  for (const [key, spec] of Object.entries(wf.map.inputs)) {
    const fit = spec.fit;
    if (!fit) continue;
    const from = wf.map.inputs[fit.from];
    if (!from) throw new Error(`${key}: unknown field ${fit.from}`);
    let dims = image;
    if (from.type !== 'image') {
      const m = /^(\d+):(\d+)/.exec(String(coerce(fit.from, from, params[fit.from], Math.random)));
      dims = m ? { w: Number(m[1]), h: Number(m[2]) } : null;
    }
    if (!dims?.w || !dims.h) throw new Error(`${key}: size of ${fit.from} unknown`);
    const node = wf.api[findNodeId(wf.api, spec.node)];
    const step = Number(node?.inputs.resolution_steps ?? node?.inputs.multiple ?? 1);
    const short = fit.short;
    const capped = short ? coerce(short.if, wf.map.inputs[short.if] ?? { type: 'bool', default: false }, params[short.if], Math.random) === true : false;
    params[key] = fitMegapixels(dims.w, dims.h, step, fit.area, capped && short ? short.max : Infinity).mp;
  }
}
