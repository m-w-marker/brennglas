import { gradeActive, gradeNumbers, type Grade } from '@brennglas/shared';

const SVG = 'http://www.w3.org/2000/svg';
const FILTER_ID = 'cut-grade-live';
const C0 = 128 / 255;
const matrix = (rows: number[][]) => [...rows.map((r) => [...r.slice(0, 3), 0, r[3] ?? 0]), [0, 0, 0, 1, 0]].flat().map((x) => x.toFixed(6)).join(' ');
const TO_YUV = matrix([[65.481, 128.553, 24.966, 16], [-37.797, -74.203, 112, 128], [112, -93.786, -18.214, 128]].map((r) => r.map((x) => x / 255)));
const FROM_YUV = matrix([[1.164383, 0, 1.596027], [1.164383, -0.391762, -0.812968], [1.164383, 2.017232, 0]]
  .map(([y = 0, cb = 0, cr = 0]) => [y, cb, cr, -(y * 16 / 255 + (cb + cr) * C0)]));

/** Kanal-Faktoren wie ffmpegs colortemperature (kelvin2rgb), auf 0 … 1. */
function kelvinRgb(k: number): [number, number, number] {
  const t = k / 100;
  const r = t <= 66 ? 1 : 1.29293618606274509804 * Math.max(t - 60, 0) ** -0.1332047592;
  const g = t <= 66 ? 0.39008157876901960784 * Math.log(t) - 0.63184144378862745098 : 1.12989086089529411765 * Math.max(t - 60, 0) ** -0.0755148492;
  const b = t >= 66 ? 1 : t <= 19 ? 0 : 0.54320678911019607843 * Math.log(t - 10) - 1.19625408914;
  const c = (x: number) => Math.min(1, Math.max(0, x));
  return [c(r), c(g), c(b)];
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, ...kids: SVGElement[]): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}

/** Eine Farbstufe wie ffmpegs eq und colortemperature; eq rechnet auf Y/U/V (BT.601, begrenzter Bereich): dorthin, R = Y, G = Cb, B = Cr, und zurück. */
function colorStage(): { nodes: SVGElement[]; apply(g: Grade): void } {
  const contrast = el('feFuncR', { type: 'linear' });
  const gamma = el('feFuncR', { type: 'gamma', amplitude: 1, offset: 0 });
  const chroma = [el('feFuncG', { type: 'linear' }), el('feFuncB', { type: 'linear' })];
  const temp = el('feColorMatrix', { type: 'matrix', values: '' });
  return {
    nodes: [el('feColorMatrix', { type: 'matrix', values: TO_YUV }), el('feComponentTransfer', {}, contrast),
      el('feComponentTransfer', {}, gamma, ...chroma), el('feColorMatrix', { type: 'matrix', values: FROM_YUV }), temp],
    apply(g) {
      const n = gradeNumbers(g);
      contrast.setAttribute('slope', String(n.contrast));
      contrast.setAttribute('intercept', String(0.5 - 0.5 * n.contrast));
      gamma.setAttribute('exponent', String(1 / n.gamma));
      for (const f of chroma) {
        f.setAttribute('slope', String(n.saturation));
        f.setAttribute('intercept', String(C0 * (1 - n.saturation)));
      }
      const [r, gg, b] = kelvinRgb(n.kelvin);
      // ffmpegs pl=1 hält die Helligkeit je Pixel; für Grau genau dieser Faktor. Ohne Wärme läuft kein colortemperature: Einheitsmatrix
      const k = 2 / (Math.max(r, gg, b) + Math.min(r, gg, b));
      temp.setAttribute('values', g.warmth ? `${r * k} 0 0 0 0 0 ${gg * k} 0 0 0 0 0 ${b * k} 0 0 0 0 0 1 0` : '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0');
    },
  };
}

let filters = 0;
/** SVG-Filter aus einer Farbstufe, eingehängt in host; sRGB wie ffmpeg, der SVG-Standard rechnete in linearem RGB. */
function colorFilter(host: HTMLElement): { url: string; apply(g: Grade | null): boolean } {
  const stage = colorStage();
  const id = `${FILTER_ID}-${++filters}`;
  host.append(el('svg', { width: 0, height: 0, style: 'position:absolute', 'aria-hidden': 'true' },
    el('filter', { id, 'color-interpolation-filters': 'sRGB' }, ...stage.nodes)));
  return {
    url: `url(#${id})`,
    apply(g) {
      if (!g || !gradeActive(g)) return false;
      stage.apply(g);
      return true;
    },
  };
}

/** Korrektur eines einzelnen Clips (Farbe je Clip) auf seinem Video-Element. */
export function clipColor(video: HTMLElement, host: HTMLElement): { set(g: Grade | null): void } {
  const f = colorFilter(host);
  return { set: (g) => { video.style.filter = f.apply(g) ? f.url : ''; } };
}

/** Film-Look live über der ganzen Bildfläche: SVG-Filter für die Farben, Ebenen für Vignette und Korn; eine Annäherung,
 *  genau ist erst die Vorschau. Die Fläche hat das Format des Films, Vignette und Korn decken sie ganz. */
export function gradeLive(target: HTMLElement): { set(g: Grade): void; playing(on: boolean): void } {
  const film = colorFilter(target);
  const vignette = document.createElement('div');
  const grain = document.createElement('canvas');
  for (const o of [vignette, grain]) o.className = 'cut-live hidden';
  // direkt über die Bilder, unter Endkarte, Logo und Schilder; Korn über der Vignette wie in ffmpeg
  target.after(vignette, grain);
  grain.style.mixBlendMode = 'overlay';

  let cur: Grade | null = null;
  let frames: HTMLCanvasElement[] = [];
  let frame = 0;
  let timer: number | undefined;
  let running = false;

  let grainKey = '';
  function makeGrain(w: number, h: number, amp: number) {
    // grenze: Korn in Bildschirm- statt Videopixeln, bei stark verkleinerter Fläche wirkt es gröber als im Ergebnis
    const cw = Math.min(w, 1280);
    const ch = Math.round((h * cw) / w);
    const key = `${cw}x${ch}:${amp}`;
    if (key === grainKey) return;
    grainKey = key;
    grain.width = cw;
    grain.height = ch;
    frames = [0, 1, 2, 3].map(() => {
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const ctx = c.getContext('2d');
      if (!ctx) return c;
      const img = ctx.createImageData(cw, ch);
      // overlay: Grau 128 ist neutral, im Mittelton wirkt die Abweichung wie ffmpegs ± amp
      for (let p = 0; p < img.data.length; p += 4) {
        const v = 128 + Math.round((Math.random() * 2 - 1) * amp);
        img.data[p] = v;
        img.data[p + 1] = v;
        img.data[p + 2] = v;
        img.data[p + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      return c;
    });
    draw();
  }

  function draw() {
    const f = frames[frame++ % frames.length];
    if (f) grain.getContext('2d')?.drawImage(f, 0, 0);
  }

  function tick() {
    clearInterval(timer);
    timer = undefined;
    // Korn läuft nur mit, solange abgespielt wird; angehalten bleibt es stehen wie im Standbild
    if (cur?.grain && running) timer = window.setInterval(draw, 1000 / 24);
  }

  function place() {
    // ausgeblendete Fläche (display:none) meldet 0 × 0: nichts zu legen, sonst scheitert createImageData
    if (cur?.grain && target.clientWidth && target.clientHeight) makeGrain(target.clientWidth, target.clientHeight, gradeNumbers(cur).grain);
  }

  function set(g: Grade) {
    cur = gradeActive(g) ? { ...g } : null;
    target.style.filter = cur && film.apply(cur) ? film.url : '';
    vignette.classList.toggle('hidden', !cur?.vignette);
    grain.classList.toggle('hidden', !cur?.grain);
    if (!cur) return void tick();
    const n = gradeNumbers(cur);
    if (cur.vignette) {
      const from = n.vignetteFrom;
      const stops = [`transparent ${from * 100}%`];
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        stops.push(`rgba(0,0,0,${(n.vignetteDepth * t * t * (3 - 2 * t)).toFixed(3)}) ${((from + (1 - from) * t) * 100).toFixed(1)}%`);
      }
      // farthest-corner: 100 % liegt in den Ecken, die Ellipse folgt dem Bildformat wie die ffmpeg-Maske
      vignette.style.background = `radial-gradient(ellipse farthest-corner at 50% 50%, ${stops.join(', ')})`;
    }
    place();
    tick();
  }

  new ResizeObserver(place).observe(target);
  return { set, playing: (on) => { running = on; tick(); } };
}
