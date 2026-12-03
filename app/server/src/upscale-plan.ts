// Bild-Hochskalieren in zwei Stufen mit Kacheln; Messungen und Begründung → plan_upscaler_neu Phase 4.

/** Kachel-Ausgang, passt laut Messung C auch auf 12 GB. */
export const TILE_OUT = 4096;
/** Rand je Kachel im Eingang; überlappt mit dem Nachbarn um das Doppelte. */
export const TILE_PAD = 128;
/** Zugabe ringsum je Kachel im Eingang: SeedVR2 liefert dunkle Randpixel, die fallen mit der Zugabe weg. */
export const TILE_MARGIN = 16;
/** Bis zu diesem Faktor geht es ohne Stufe 1 direkt in die Kacheln (gemessen gut: 2×, schlecht: 6×). */
export const DIRECT_FACTOR = 2.2;

/** Größte Zielkante: Vielfaches der langen Kante, gedeckelt. */
export const limitFor = (w: number, h: number, factor: number, max: number) => Math.min(max, Math.floor(Math.max(w, h) * factor));

/** Stufe 1 am Stück bis höchstens 8192 (ab 16 GB) bzw. 6144, und nie mehr als die Hälfte des Ziels; null = direkt in die Kacheln. */
export function stage1For(w: number, h: number, target: number, vramGB: number): number | null {
  const long = Math.max(w, h);
  if (target / long <= DIRECT_FACTOR) return null;
  // grenze: Karten unter 12 GB ungemessen, bekommen die 12-GB-Werte
  const s1 = Math.min(vramGB >= 15 ? 8192 : 6144, Math.ceil(target / 2));
  return s1 > long ? s1 : null;
}

export interface Tile {
  /** Ausschnitt im Eingang. */
  x: number; y: number; w: number; h: number;
  /** Platz im Ergebnis. */
  ox: number; oy: number; ow: number; oh: number;
  /** Breite der Überblendung links und oben im Ergebnis, 0 = kein Nachbar. */
  rampX: number; rampY: number;
}

/** Raster mit gleich großen Kernen; Ausgang je Kachel höchstens TILE_OUT an der langen Seite (± Rundung). */
export function tileGrid(sw: number, sh: number, ow: number, oh: number, maxOut = TILE_OUT, pad = TILE_PAD): Tile[] {
  const fx = ow / sw;
  const fy = oh / sh;
  const core = Math.max(64, Math.floor(maxOut / Math.max(fx, fy)) - 2 * pad);
  const cuts = (n: number) => { const k = Math.ceil(n / core); return Array.from({ length: k + 1 }, (_, i) => Math.round((i * n) / k)); };
  const xs = cuts(sw);
  const ys = cuts(sh);
  const tiles: Tile[] = [];
  for (let j = 0; j < ys.length - 1; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      const x0 = Math.max(0, (xs[i] as number) - pad), x1 = Math.min(sw, (xs[i + 1] as number) + pad);
      const y0 = Math.max(0, (ys[j] as number) - pad), y1 = Math.min(sh, (ys[j + 1] as number) + pad);
      const ox = Math.round(x0 * fx), oy = Math.round(y0 * fy);
      // Die Rampe endet, wo der linke bzw. obere Nachbar aufhört
      const rampX = i > 0 ? Math.round(Math.min(sw, (xs[i] as number) + pad) * fx) - ox : 0;
      const rampY = j > 0 ? Math.round(Math.min(sh, (ys[j] as number) + pad) * fy) - oy : 0;
      tiles.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, ox, oy, ow: Math.round(x1 * fx) - ox, oh: Math.round(y1 * fy) - oy, rampX, rampY });
    }
  }
  return tiles;
}

/** Ausschnitt samt Zugabe; was außerhalb des Bilds läge, ergänzt der Aufrufer gespiegelt (extend). */
export function marginBox(t: Tile, sw: number, sh: number, m = TILE_MARGIN) {
  const l = Math.min(m, t.x), tp = Math.min(m, t.y), r = Math.min(m, sw - t.x - t.w), b = Math.min(m, sh - t.y - t.h);
  return { left: t.x - l, top: t.y - tp, width: t.w + l + r, height: t.h + tp + b, extend: { left: m - l, top: m - tp, right: m - r, bottom: m - b } };
}

/** Kachel (RGB roh) ins Ergebnis überblenden; Reihenfolge wie aus tileGrid, linear über die Überlappung. */
export function blendTile(canvas: Uint8Array, cw: number, tile: Uint8Array, t: Tile): void {
  for (let y = 0; y < t.oh; y++) {
    const ay = t.rampY > 0 && y < t.rampY ? (y + 0.5) / t.rampY : 1;
    const row = ((t.oy + y) * cw + t.ox) * 3;
    for (let x = 0; x < t.ow; x++) {
      const a = (t.rampX > 0 && x < t.rampX ? (x + 0.5) / t.rampX : 1) * ay;
      const s = (y * t.ow + x) * 3;
      const d = row + x * 3;
      if (a >= 1) {
        canvas[d] = tile[s] as number; canvas[d + 1] = tile[s + 1] as number; canvas[d + 2] = tile[s + 2] as number;
      } else {
        for (let c = 0; c < 3; c++) canvas[d + c] = Math.round((canvas[d + c] as number) * (1 - a) + (tile[s + c] as number) * a);
      }
    }
  }
}

/** Zähler oben: ComfyUIs Queue plus Backend-Jobs (Kacheln, Video); deren Prompt in ComfyUI zählt nicht doppelt. */
export function queueTotal(inComfy: ReadonlySet<string>, own: ReadonlyArray<{ jobs: number; pids: string[] }>): number {
  return own.reduce((n, o) => n + o.jobs - o.pids.filter((p) => inComfy.has(p)).length, inComfy.size);
}
