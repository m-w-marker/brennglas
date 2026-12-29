import { ADJUST_DEFAULT, BLEND_MODES, EDIT_MAX_LAYERS, EDIT_MAX_PIXELS, levelsTransfer, lightnessTransfer, parseEditProject, snapAxis, zoomStep } from '@brennglas/shared';
import type { Adjust, BlendMode, EditLayer, EditProject, Generation, LayerMask, LayerSource } from '@brennglas/shared';
import { api, GEN_DRAG, imageUrl, inputUrl } from '../api.ts';
import { fillRange, h } from '../dom.ts';
import { t } from '../i18n.ts';
import { ASPECTS } from './input-panel.ts';
import { serverFiles } from './layer-files.ts';

/** Bildbearbeitung → plan_bildbearbeitung: links Arbeitsfläche, Werkzeug und Ebenen, in der Mitte die Fläche. */
const OP: Record<BlendMode, GlobalCompositeOperation> = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', 'soft-light': 'soft-light', 'color-dodge': 'color-dodge',
};
const BLEND_KEY = {
  normal: 'ie.blend.normal', multiply: 'ie.blend.multiply', screen: 'ie.blend.screen', overlay: 'ie.blend.overlay',
  'soft-light': 'ie.blend.softLight', 'color-dodge': 'ie.blend.colorDodge',
} as const;
const TOOLS = ['move', 'brush', 'eraser', 'lasso', 'pick'] as const;
type ToolName = (typeof TOOLS)[number];
const TOOL_KEY = { brush: 'ie.tool.brush', eraser: 'ie.tool.eraser', move: 'ie.tool.move', lasso: 'ie.tool.lasso', pick: 'ie.tool.pick' } as const;
const HINT_KEY = { brush: 'ie.hint.brush', eraser: 'ie.hint.eraser', move: 'ie.hint.move', lasso: 'ie.hint.lasso', pick: 'ie.hint.pick' } as const;
const TOOL_HOTKEY: Record<string, ToolName> = { b: 'brush', e: 'eraser', v: 'move', l: 'lasso', i: 'pick' };
const SIZES = [1, 2, 4] as const;
const FIT_KEY = { all: 'ie.fitAll', w: 'ie.fitW', h: 'ie.fitH' } as const;
/** Strich-Symbole auf 20 × 20; [Pfad, gefüllt]. */
type Icon = [string, boolean?][];
const ICONS: Record<ToolName | 'paint' | 'fill' | 'adjust' | 'mask' | 'trash', Icon> = {
  move: [['M10 2v16M2 10h16M7.5 4.5L10 2l2.5 2.5M7.5 15.5L10 18l2.5-2.5M4.5 7.5L2 10l2.5 2.5M15.5 7.5L18 10l-2.5 2.5']],
  brush: [['M16.5 3.5l-7 7M9.5 10.5c-2 0-3.5 1.5-3.5 3.5 0 1-.8 2-2.5 2.5 3 .8 7 0 7-3.5']],
  eraser: [['M8 16.5h9M3.5 12.5l7.5-7.5 5 5-6.5 6.5H7.5z']],
  lasso: [['M6 14c-3-1-4-3.5-3-6 1.5-3.5 7-5 11-3s3.5 6 0 7.5c-2.5 1-5 .5-7 0M6 14c1 1.5 0 3-1.5 3.5']],
  pick: [['M13 3.5l3.5 3.5-2 2-3.5-3.5zM11.5 7l-7 7-.5 2.5 2.5-.5 7-7']],
  paint: [['M3 3h14v14H3zM10 6.5v7M6.5 10h7']],
  fill: [['M4 4h12v12H4z', true]],
  adjust: [['M10 3a7 7 0 1 0 0 14a7 7 0 1 0 0-14z'], ['M10 3a7 7 0 0 1 0 14z', true]],
  mask: [['M3 4h14v12H3z'], ['M10 6.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7z', true]],
  trash: [['M4 5.5h12M8 5.5V4h4v1.5M5.5 5.5l.8 10.5h7.4l.8-10.5']],
};
function icon(paths: Icon): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of [['width', '20'], ['height', '20'], ['viewBox', '0 0 20 20'], ['aria-hidden', 'true']]) svg.setAttribute(k as string, v as string);
  for (const [d, filled] of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', filled ? 'currentColor' : 'none');
    p.setAttribute('stroke', filled ? 'none' : 'currentColor');
    p.setAttribute('stroke-width', '1.4');
    svg.append(p);
  }
  return svg;
}
const HISTORY = 40;
/** Einrasten ab diesem Abstand in Bildschirmpixeln. */
const SNAP_PX = 8;

interface Layer {
  kind: 'image' | 'fill' | 'adjust';
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  x: number;
  y: number;
  scale: number;
  flip: boolean;
  color: string;
  /** Bildebene: die Pixel, verändert sich beim Malen. */
  canvas: HTMLCanvasElement | null;
  /** Wo die Pixel unverändert liegen; null = neu oder bemalt, wird beim Speichern hochgeladen. */
  src: LayerSource | null;
  /** Einstellungsebene; wird beim Ändern ersetzt, nie verändert (der Verlauf hält Verweise). */
  adjust: Adjust | null;
  /** Ebenenmaske, Deckkraft = sichtbar; Bildebene in ihren Pixeln, sonst in Größe der Fläche ab x/y. */
  mask: HTMLCanvasElement | null;
  /** Maske, deren Datei beim Öffnen fehlte: die Ebene zeigt sich ohne sie, der Verweis bleibt im Projekt (wie die Platzhalter-Ebene, P-04). */
  lostMask: LayerMask | null;
  /** Einstellungsebene wirkt nur auf die Bild- oder Farbebene direkt darunter. */
  clip: boolean;
}
type Meta = Omit<Layer, 'canvas' | 'src'>;
interface Snap { w: number; h: number; layers: Layer[]; meta: Meta[]; active: Layer | null }
interface Step { undo(): void; redo(): void }

export interface ImageEdit {
  settings: HTMLElement;
  stage: HTMLElement;
  /** Galerie-Bild als neue Ebene; ist die Fläche leer, gibt es ihre Größe vor. */
  add(g: Generation): void;
  /** Gespeicherte Bildbearbeitung wieder öffnen (rückgängig machbar). */
  open(g: Generation): void;
  /** Als neues Bild in die Galerie; wirft mit Meldung für das Formular. */
  save(): Promise<Generation>;
  enter(): void;
  leave(): void;
  /** Projekt (→ plan_projekte): Stand mit Ebenen im Projektordner, Laden, Leeren, Änderungen melden. */
  snapshot(up: (b: Blob) => Promise<string>): Promise<{ state: EditProject | null; thumb: string | null }>;
  loadProject(state: unknown, fileUrl: (name: string) => string): Promise<void>;
  /** true = es gibt Ebenen, die beim nächsten Sichern neu hochgeladen werden. */
  missingFiles(names: string[]): boolean;
  /** Stand beim Verlassen, synchron, Pixel ungesicherter Ebenen eingebettet; null = leere Fläche. */
  urgent(): { state: unknown } | null;
  reset(): void;
  watch(fn: () => void): void;
  isEmpty(): boolean;
}

const canvasOf = (w: number, h: number) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d') as CanvasRenderingContext2D;
const toBlob = (c: HTMLCanvasElement) => new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error(t('ie.encodeFail')))), 'image/png'));
const pct = (x: number) => `${Math.round(x * 100)} %`;

/** Bild laden und auf EDIT_MAX_PIXELS verkleinern; Handyfotos stehen dank createImageBitmap richtig herum. */
async function bitmap(from: Blob | string): Promise<HTMLCanvasElement> {
  const blob = typeof from === 'string' ? await fetch(from).then((r) => { if (!r.ok) throw new Error(t('ie.loadFail')); return r.blob(); }) : from;
  const img = await createImageBitmap(blob).catch(() => { throw new Error(t('ie.loadFail')); });
  const s = Math.min(1, Math.sqrt(EDIT_MAX_PIXELS / (img.width * img.height)));
  const c = canvasOf(Math.max(1, Math.floor(img.width * s)), Math.max(1, Math.floor(img.height * s)));
  const x = ctx2d(c);
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c;
}

/** Größte Fläche mit Seitenverhältnis a und etwa mp Megapixeln, Kanten auf 16 gerundet. */
function sizeFor(a: number, mp: number): [number, number] {
  const px = Math.min(EDIT_MAX_PIXELS, mp * 1024 * 1024);
  const w = Math.max(16, Math.floor(Math.sqrt(px * a) / 16) * 16);
  const hh = Math.max(16, Math.floor(w / a / 16) * 16);
  return [w, hh];
}

export function imageEditView(onToEdit: (g: Generation) => void, cutouts: { name: string; workflow: string }[] = []): ImageEdit {
  let docW = 0;
  let docH = 0;
  let layers: Layer[] = [];
  let active: Layer | null = null;
  let tool: ToolName = 'move';
  const brush = { size: 40, hardness: 0.8, opacity: 1, color: '#ff8a1f' };
  const past: Step[] = [];
  const future: Step[] = [];
  let dirty = false;
  let lastSaved: Generation | null = null;
  /** Projekt (→ plan_projekte): meldet jede Änderung; quiet beim Laden, sonst gälte ein geöffnetes Projekt sofort als geändert. */
  let notify: () => void = () => {};
  let quiet = false;
  let on = false;
  let newAspect = 16 / 9;
  let newMp: (typeof SIZES)[number] = 2;
  let newColor = '#ffffff';
  let cropAspect = 1;
  /** Pinsel und Radierer wirken auf die Maske der gewählten Ebene statt auf ihre Pixel. */
  let onMask = false;
  /** Pinsel auf der Maske: Schwarz verbirgt, Weiß zeigt (X oder Klick aufs Farbfeld wechselt). */
  let maskBlack = false;
  /** Lasso-Auswahl in Pixeln der Fläche; lasso = der Umriss, der gerade gezogen wird. */
  let sel: [number, number][] | null = null;
  let lasso: [number, number][] | null = null;
  /** Wo eine Maske unverändert hochgeladen liegt (am Canvas, damit Rückgängig den Stand mitnimmt) und ihre Pixeländerungen. */
  const maskSaved = new WeakMap<HTMLCanvasElement, LayerMask>();
  const maskPix = new WeakMap<HTMLCanvasElement, number>();
  const onServer = serverFiles();

  // --- Mitte ---
  const status = h('div', { class: 'status' });
  const sizeInfo = h('div', { class: 'cut-total' });
  const undoBtn = h('button', { type: 'button', class: 'button ghost', title: 'Strg+Z' }, t('ie.undo'));
  const redoBtn = h('button', { type: 'button', class: 'button ghost', title: 'Strg+Y' }, t('ie.redo'));
  const toEditBtn = h('button', { type: 'button', class: 'button ghost' }, t('ie.toEdit'));
  const zoomBtn = h('button', { type: 'button', class: 'button ghost hidden', title: t('ie.zoomTitle') });
  const view = h('canvas', { class: 'ie-canvas hidden' });
  const board = h('div', { class: 'ie-board hidden' });
  const cursor = h('div', { class: 'ie-cursor hidden' });
  const empty = h('p', { class: 'cut-empty ie-empty' }, t('ie.empty'));
  const hint = h('p', { class: 'ie-hint' });
  const wrap = h('div', { class: 'ie-wrap' }, board, view, cursor, empty);
  const error = h('p', { class: 'form-error' });
  // Wie in Bildprogrammen: oben die Optionen des Werkzeugs, links die Werkzeuge, links außen (settings) die Ebenen
  const optbar = h('div', { class: 'ie-optbar' });
  const toolbar = h('div', { class: 'ie-tools' });
  const stage = h('section', { class: 'result ie-stage hidden' }, optbar, h('div', { class: 'ie-main' }, toolbar, wrap), hint, error);
  const vctx = ctx2d(view);

  // --- Verlauf ---
  const metaOf = (l: Layer): Meta => ({
    kind: l.kind, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, x: l.x, y: l.y, scale: l.scale, flip: l.flip, color: l.color, adjust: l.adjust, mask: l.mask,
    lostMask: l.lostMask, clip: l.clip,
  });
  const snap = (): Snap => ({ w: docW, h: docH, layers: [...layers], meta: layers.map(metaOf), active });
  function restore(s: Snap) {
    docW = s.w;
    docH = s.h;
    layers = [...s.layers];
    layers.forEach((l, i) => Object.assign(l, s.meta[i]));
    active = s.active && layers.includes(s.active) ? s.active : layers[layers.length - 1] ?? null;
    fit();
    drawPanel();
  }
  /** Zählt jede Änderung; Speichern übernimmt sein Ergebnis nur, wenn währenddessen nichts geschah. */
  let rev = 0;
  /** Zählt Pixeländerungen je Ebene, damit ein laufendes Speichern eine danach bemalte Ebene nicht als hochgeladen markiert. */
  const pixRev = new WeakMap<Layer, number>();
  const touch = (l: Layer) => pixRev.set(l, (pixRev.get(l) ?? 0) + 1);
  function push(step: Step) {
    rev++;
    past.push(step);
    if (past.length > HISTORY) past.shift();
    future.length = 0;
    dirty = true;
    if (!quiet) notify();
    lastSaved = null;
    drawHistory();
  }
  /** Aufbau oder Eigenschaften ändern, als ein Schritt rückgängig machbar. */
  function change(fn: () => void) {
    const before = snap();
    try {
      fn();
    } catch (e) {
      restore(before);
      error.textContent = (e as Error).message;
      return;
    }
    const after = snap();
    push({ undo: () => restore(before), redo: () => restore(after) });
    fit();
    drawPanel();
  }
  // Regler und Ziehen: Anfang merken, beim Loslassen ein einziger Schritt
  let pending: Snap | null = null;
  const begin = () => { pending ??= snap(); };
  function commit() {
    if (!pending) return;
    const before = pending;
    const after = snap();
    pending = null;
    // Klick ohne Bewegung: kein Schritt, sonst gälte ein gespeicherter Stand als geändert
    const same = before.w === after.w && before.h === after.h && before.layers.length === after.layers.length
      && before.layers.every((l, i) => l === after.layers[i]) && JSON.stringify(before.meta) === JSON.stringify(after.meta);
    if (same) return;
    push({ undo: () => restore(before), redo: () => restore(after) });
  }
  // Während Ziehen, Malen oder Verschieben der Ansicht nicht: der laufende Vorgang landete sonst in keinem Schritt
  const busyPointer = () => drag !== null || stroke !== null || pan !== null || lasso !== null;
  function undo() {
    if (busyPointer()) return;
    commit();
    const s = past.pop();
    if (!s) return;
    s.undo();
    future.push(s);
    rev++;
    dirty = true;
    if (!quiet) notify();
    lastSaved = null;
    drawHistory();
  }
  function redo() {
    if (busyPointer()) return;
    const s = future.pop();
    if (!s) return;
    s.redo();
    past.push(s);
    rev++;
    dirty = true;
    if (!quiet) notify();
    lastSaved = null;
    drawHistory();
  }
  function drawHistory() {
    undoBtn.disabled = !past.length;
    redoBtn.disabled = !future.length;
  }
  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);

  // --- Ansicht: das Mausrad zoomt um den Zeiger, Zoom 1 = eingepasst; Versatz ox/oy in CSS-Pixeln ---
  let fitScale = 1;
  let zoom = 1;
  let ox = 0;
  let oy = 0;
  let fitFor = '';
  /** Eingepasst: folgt beim Ändern der Fenstergröße; nach Zoomen oder Verschieben bleibt der Ausschnitt. */
  let fitted = true;
  let queued = false;
  const viewS = () => fitScale * zoom;
  const dpr = () => window.devicePixelRatio || 1;
  function center() {
    zoom = 1;
    fitted = true;
    ox = (view.clientWidth - docW * viewS()) / 2;
    oy = (view.clientHeight - docH * viewS()) / 2;
  }
  function fit() {
    const has = docW > 0 && layers.length > 0;
    for (const x of [view, board, zoomBtn]) x.classList.toggle('hidden', !has);
    empty.classList.toggle('hidden', has);
    sizeInfo.textContent = docW ? `${docW}×${docH}` : '';
    if (!has) return;
    // Innenmaß der Fläche: der Umschlag hat einen Rahmen, die Fläche liegt darin
    const vw = view.clientWidth;
    const vh = view.clientHeight;
    // Höchstens 100 % in echten Bildschirmpixeln, auch bei Windows-Skalierung
    fitScale = Math.min(1 / dpr(), Math.max(0.01, Math.min((vw - 2) / docW, (vh - 2) / docH)));
    if (fitFor !== `${docW}x${docH}` || fitted) center();
    fitFor = `${docW}x${docH}`;
    view.width = Math.max(1, Math.round(vw * dpr()));
    view.height = Math.max(1, Math.round(vh * dpr()));
    redraw();
  }
  new ResizeObserver(() => { if (on) fit(); }).observe(wrap);
  function redraw() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const s = viewS();
      Object.assign(board.style, { left: `${ox}px`, top: `${oy}px`, width: `${docW * s}px`, height: `${docH * s}px` });
      zoomBtn.textContent = `${Math.round(s * dpr() * 100)} %`;
      // Auf ganze Bildschirmpixel, sonst ist auch 100 % leicht unscharf
      compose(vctx, s * dpr(), Math.round(ox * dpr()), Math.round(oy * dpr()));
      drawGuides();
      drawSel();
    });
  }
  /** Auswahl als Umriss, schwarz und weiß gestrichelt, damit er auf jedem Grund zu sehen ist. */
  function drawSel() {
    const pts = lasso ?? sel;
    if (!pts || pts.length < 2) return;
    const s = viewS() * dpr();
    vctx.save();
    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.beginPath();
    pts.forEach(([x, y], i) => vctx[i ? 'lineTo' : 'moveTo'](x * s + ox * dpr(), y * s + oy * dpr()));
    if (!lasso) vctx.closePath();
    vctx.lineWidth = Math.max(1, dpr());
    vctx.setLineDash([5 * dpr(), 5 * dpr()]);
    vctx.strokeStyle = '#000000';
    vctx.stroke();
    vctx.lineDashOffset = 5 * dpr();
    vctx.strokeStyle = '#ffffff';
    vctx.stroke();
    vctx.restore();
  }
  zoomBtn.addEventListener('click', () => { center(); redraw(); });

  // --- Einrasten beim Verschieben: Kanten an Rand der Fläche und an Kanten der anderen Bildebenen ---
  let guides: { x: number | null; y: number | null } = { x: null, y: null };
  function drawGuides() {
    if (guides.x === null && guides.y === null) return;
    const s = viewS() * dpr();
    const gx = guides.x === null ? null : guides.x * s + ox * dpr();
    const gy = guides.y === null ? null : guides.y * s + oy * dpr();
    vctx.save();
    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.strokeStyle = '#c8f04a';
    vctx.lineWidth = Math.max(1, dpr());
    vctx.beginPath();
    if (gx !== null) { vctx.moveTo(gx, 0); vctx.lineTo(gx, view.height); }
    if (gy !== null) { vctx.moveTo(0, gy); vctx.lineTo(view.width, gy); }
    vctx.stroke();
    vctx.restore();
  }
  /** Nächste Kante je Achse innerhalb SNAP_PX; ohne Treffer bleibt die Lage, auf ganze Pixel gerundet. */
  function snapped(l: Layer, nx: number, ny: number): [number, number] {
    const w = (l.canvas?.width ?? 0) * l.scale;
    const hh = (l.canvas?.height ?? 0) * l.scale;
    const thr = SNAP_PX / viewS();
    const xs = [0, docW];
    const ys = [0, docH];
    for (const o of layers) {
      if (o === l || !o.visible || o.kind !== 'image' || !o.canvas) continue;
      xs.push(o.x, o.x + o.canvas.width * o.scale);
      ys.push(o.y, o.y + o.canvas.height * o.scale);
    }
    const [x, gx] = snapAxis(nx, w, xs, thr);
    const [y, gy] = snapAxis(ny, hh, ys, thr);
    guides = { x: gx, y: gy };
    return [x, y];
  }

  /** Alle sichtbaren Ebenen von unten nach oben, beschnitten auf die Fläche; ein laufender Strich wird in seine Ebene gemischt. */
  function compose(c: CanvasRenderingContext2D, s: number, dx = 0, dy = 0) {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.imageSmoothingQuality = 'high';
    // Ab 200 % harte Pixel, damit man sieht, was wirklich im Bild steht
    c.imageSmoothingEnabled = s < 2;
    c.save();
    c.beginPath();
    c.rect(dx, dy, docW * s, docH * s);
    c.clip();
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i] as Layer;
      // Einstellungen mit Schnittmaske direkt darüber gehören zu dieser Ebene und werden mit ihr gezeichnet
      const clips: Layer[] = [];
      while (l.kind !== 'adjust' && layers[i + 1]?.kind === 'adjust' && layers[i + 1]?.clip) clips.push(layers[++i] as Layer);
      if (!l.visible) continue;
      const own = clips.filter((a) => a.visible && a.adjust);
      const m = maskOf(l);
      c.save();
      c.globalAlpha = l.opacity;
      c.globalCompositeOperation = OP[l.blend];
      if (l.kind === 'adjust') {
        if (l.adjust) adjustBelow(c, l, m, s, dx, dy);
      } else {
        // Mit Maske oder Schnittmaske erst allein in einen Puffer, dann mit Deckkraft und Mischmodus darüber
        const t = m || own.length ? buffer(c) : c;
        if (l.kind === 'fill') {
          t.fillStyle = l.color;
          t.fillRect(dx, dy, docW * s, docH * s);
        } else if (l.canvas) {
          frame(t, l, s, dx, dy);
          t.drawImage(stroke?.target === l.canvas ? strokeMix(l.canvas) : l.canvas, 0, 0);
        }
        if (m) applyMask(t, l, m, s, dx, dy);
        for (const a of own) adjustClipped(t, a, s, dx, dy);
        if (t !== c) {
          c.setTransform(1, 0, 0, 1, 0, 0);
          c.drawImage(t.canvas, 0, 0);
        }
      }
      c.restore();
    }
    c.restore();
  }
  const maskOf = (l: Layer) => (l.mask && stroke?.target === l.mask ? strokeMix(l.mask) : l.mask);
  const clipBuf = canvasOf(1, 1);
  /** Einstellung nur auf den Puffer der Ebene darunter: gefilterte Kopie, von der eigenen Maske beschnitten, nur wo die Ebene deckt. */
  function adjustClipped(t: CanvasRenderingContext2D, a: Layer, s: number, dx: number, dy: number) {
    if (clipBuf.width !== t.canvas.width || clipBuf.height !== t.canvas.height) Object.assign(clipBuf, { width: t.canvas.width, height: t.canvas.height });
    const k = ctx2d(clipBuf);
    k.setTransform(1, 0, 0, 1, 0, 0);
    k.globalAlpha = 1;
    k.globalCompositeOperation = 'copy';
    const normal = a.blend === 'normal';
    // grenze: andere Mischmodi decken an halbtransparenten Kanten etwas mehr, wie in adjustBelow
    k.filter = `url(#${filterOf(a, a.adjust as Adjust, normal ? a.opacity : null)})`;
    k.drawImage(t.canvas, 0, 0);
    k.filter = 'none';
    const m = maskOf(a);
    if (m) applyMask(k, a, m, s, dx, dy);
    t.save();
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalAlpha = normal ? 1 : a.opacity;
    t.globalCompositeOperation = normal ? 'source-atop' : OP[a.blend];
    t.drawImage(clipBuf, 0, 0);
    t.restore();
  }
  /** Breite des eigenen Rahmens (für die Spiegelung): Bildebene ihre Pixel, sonst die Maske. */
  const frameW = (l: Layer) => l.canvas?.width ?? l.mask?.width ?? docW;
  /** Transformation von Pixeln der Ebene (oder ihrer Maske) auf die Ausgabe. */
  function frame(c: CanvasRenderingContext2D, l: Layer, s: number, dx: number, dy: number) {
    c.setTransform((l.flip ? -1 : 1) * l.scale * s, 0, 0, l.scale * s, (l.x + (l.flip ? frameW(l) * l.scale : 0)) * s + dx, l.y * s + dy);
  }
  function applyMask(t: CanvasRenderingContext2D, l: Layer, m: HTMLCanvasElement, s: number, dx: number, dy: number) {
    t.globalCompositeOperation = 'destination-in';
    frame(t, l, s, dx, dy);
    t.drawImage(m, 0, 0);
  }
  const layerBuf = canvasOf(1, 1);
  /** Leerer Puffer in Größe der Ausgabe, gleiche Glättung. */
  function buffer(c: CanvasRenderingContext2D): CanvasRenderingContext2D {
    if (layerBuf.width !== c.canvas.width || layerBuf.height !== c.canvas.height) Object.assign(layerBuf, { width: c.canvas.width, height: c.canvas.height });
    const t = ctx2d(layerBuf);
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalAlpha = 1;
    t.globalCompositeOperation = 'source-over';
    t.filter = 'none';
    t.clearRect(0, 0, layerBuf.width, layerBuf.height);
    t.imageSmoothingEnabled = c.imageSmoothingEnabled;
    t.imageSmoothingQuality = 'high';
    return t;
  }

  // Einstellungsebenen: je Ebene ein SVG-Filter (sRGB wie Bildprogramme) auf einer Kopie des bisher Gemischten
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svgNode = (tag: string, attrs: Record<string, string | number>) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  };
  const svg = svgNode('svg', { style: 'position:absolute;width:0;height:0', 'aria-hidden': 'true' });
  const filters = new WeakMap<Layer, { id: string; el: Element; key: string }>();
  let filterN = 0;
  const below = canvasOf(1, 1);
  // ctx.filter = url(#…) findet nur Filter, die im Dokument hängen
  stage.append(svg);
  function filterOf(l: Layer, a: Adjust, alpha: number | null): string {
    let f = filters.get(l);
    if (!f) {
      f = { id: `ie-adjust-${++filterN}`, el: svgNode('filter', { 'color-interpolation-filters': 'sRGB' }), key: '' };
      f.el.id = f.id;
      svg.append(f.el);
      filters.set(l, f);
    }
    const key = `${JSON.stringify(a)}|${alpha}`;
    if (f.key === key) return f.id;
    f.key = key;
    // je Kanal entweder linear oder gamma; Tonwerte brauchen beides nacheinander
    const rgb = (fn: Record<string, string | number>) => {
      const ct = svgNode('feComponentTransfer', {});
      for (const ch of ['R', 'G', 'B']) ct.append(svgNode(`feFunc${ch}`, fn));
      return ct;
    };
    if (a.type === 'hsl') {
      const lt = lightnessTransfer(a.lightness);
      f.el.replaceChildren(svgNode('feColorMatrix', { type: 'hueRotate', values: a.hue }), svgNode('feColorMatrix', { type: 'saturate', values: 1 + a.saturation }),
        rgb({ type: 'linear', slope: lt.slope, intercept: lt.intercept }));
    } else {
      const lv = levelsTransfer(a);
      f.el.replaceChildren(rgb({ type: 'linear', slope: lv.slope, intercept: lv.intercept }), rgb({ type: 'gamma', amplitude: 1, exponent: lv.exponent, offset: 0 }));
    }
    // Deckkraft der Ebene statt der darunter: source-atop behält dann die Deckkraft darunter (globalAlpha wirkte vor dem Filter und ginge verloren)
    if (alpha !== null) f.el.append(svgNode('feComponentTransfer', {}).appendChild(svgNode('feFuncA', { type: 'linear', slope: 0, intercept: alpha })).parentNode as Element);
    return f.id;
  }
  /** Kopie von allem darunter, gefiltert und mit Deckkraft und Mischmodus der Ebene darübergelegt; Normal hält die Deckkraft darunter genau (halbtransparente Kanten). */
  function adjustBelow(c: CanvasRenderingContext2D, l: Layer, m: HTMLCanvasElement | null, s: number, dx: number, dy: number) {
    const cv = c.canvas;
    if (below.width !== cv.width || below.height !== cv.height) Object.assign(below, { width: cv.width, height: cv.height });
    const b = ctx2d(below);
    b.globalCompositeOperation = 'copy';
    b.drawImage(cv, 0, 0);
    c.setTransform(1, 0, 0, 1, 0, 0);
    const normal = l.blend === 'normal';
    // grenze: andere Mischmodi über Halbtransparentem decken etwas mehr, ab Bedarf dort ebenfalls auf eine eigene Mischung
    if (normal) {
      c.globalCompositeOperation = 'source-atop';
      c.globalAlpha = 1;
    }
    const filter = `url(#${filterOf(l, l.adjust as Adjust, normal ? l.opacity : null)})`;
    if (!m) {
      c.filter = filter;
      c.drawImage(below, 0, 0);
      return;
    }
    // Maske: gefilterte Kopie im Puffer beschneiden, die Maske nimmt dort Deckkraft weg
    const t = buffer(c);
    t.filter = filter;
    t.drawImage(below, 0, 0);
    t.filter = 'none';
    applyMask(t, l, m, s, dx, dy);
    c.drawImage(t.canvas, 0, 0);
  }

  // --- Malen ---
  /** target = Pixel der Ebene oder ihre Maske; auf der Maske verbirgt der Radierer, der Pinsel zeigt wieder. */
  interface Stroke { layer: Layer; target: HTMLCanvasElement; canvas: HTMLCanvasElement; stamp: HTMLCanvasElement; r: number; last: [number, number]; box: [number, number, number, number]; erase: boolean }
  let stroke: Stroke | null = null;
  const mix = canvasOf(1, 1);
  function strokeMix(base: HTMLCanvasElement): HTMLCanvasElement {
    if (!stroke) return base;
    if (mix.width !== base.width || mix.height !== base.height) Object.assign(mix, { width: base.width, height: base.height });
    const m = ctx2d(mix);
    m.globalCompositeOperation = 'copy';
    m.globalAlpha = 1;
    m.drawImage(base, 0, 0);
    m.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    m.globalAlpha = brush.opacity;
    m.drawImage(stroke.canvas, 0, 0);
    return mix;
  }
  /** Arbeitsfläche → Pixel der Ebene (Lage, Größe, Spiegelung zurückgerechnet). */
  function toLayer(l: Layer, x: number, y: number): [number, number] {
    const u = (x - l.x) / l.scale;
    return [l.flip ? frameW(l) - u : u, (y - l.y) / l.scale];
  }
  function makeStamp(r: number, color: string): HTMLCanvasElement {
    const d = Math.max(2, Math.ceil(r * 2));
    const c = canvasOf(d, d);
    const x = ctx2d(c);
    const g = x.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
    g.addColorStop(0, color);
    g.addColorStop(Math.min(0.99, brush.hardness), color);
    g.addColorStop(1, `${color}00`);
    x.fillStyle = g;
    x.fillRect(0, 0, d, d);
    return c;
  }
  function dab(st: Stroke, x: number, y: number) {
    const [lx, ly] = st.last;
    const dist = Math.hypot(x - lx, y - ly);
    const step = Math.max(0.5, st.r * 0.15);
    const n = Math.max(1, Math.ceil(dist / step));
    const c = ctx2d(st.canvas);
    for (let i = 1; i <= n; i++) {
      const px = lx + ((x - lx) * i) / n;
      const py = ly + ((y - ly) * i) / n;
      c.drawImage(st.stamp, px - st.stamp.width / 2, py - st.stamp.height / 2);
    }
    const b = st.box;
    const m = st.stamp.width / 2 + 1;
    st.box = [Math.min(b[0], x - m), Math.min(b[1], y - m), Math.max(b[2], x + m), Math.max(b[3], y + m)];
    st.last = [x, y];
  }
  function startStroke(x: number, y: number) {
    const l = active;
    const target = onMask ? l?.mask : l?.kind === 'image' ? l.canvas : null;
    if (!l || !target) return void (status.textContent = t('ie.paintWhere'));
    if (!l.visible) return void (status.textContent = t('ie.paintHidden'));
    const [lx, ly] = toLayer(l, x, y);
    const r = Math.max(0.5, brush.size / 2 / l.scale);
    const stamp = makeStamp(r, tool === 'eraser' ? '#000000' : onMask ? '#ffffff' : brush.color);
    // Der Stempel ragt über r hinaus (gerundete Größe): der gesicherte Ausschnitt muss ihn ganz fassen, sonst bleiben nach Rückgängig Reste
    const m = stamp.width / 2 + 1;
    const st: Stroke = {
      layer: l, target, canvas: canvasOf(target.width, target.height), stamp,
      r, last: [lx, ly], box: [lx - m, ly - m, lx + m, ly + m], erase: tool === 'eraser' || (onMask && maskBlack),
    };
    ctx2d(st.canvas).drawImage(st.stamp, lx - st.stamp.width / 2, ly - st.stamp.height / 2);
    stroke = st;
    redraw();
  }
  function endStroke() {
    const st = stroke;
    stroke = null;
    if (!st) return;
    const c = st.target;
    const x0 = Math.max(0, Math.floor(st.box[0]));
    const y0 = Math.max(0, Math.floor(st.box[1]));
    const w = Math.min(c.width, Math.ceil(st.box[2])) - x0;
    const hh = Math.min(c.height, Math.ceil(st.box[3])) - y0;
    if (w <= 0 || hh <= 0) return redraw();
    const lc = ctx2d(c);
    // Nur der berührte Ausschnitt kommt in den Verlauf, ganze Ebenen wären je Schritt bis zu 16 MB
    const before = lc.getImageData(x0, y0, w, hh);
    lc.save();
    lc.globalAlpha = brush.opacity;
    lc.globalCompositeOperation = st.erase ? 'destination-out' : 'source-over';
    lc.drawImage(st.canvas, 0, 0);
    lc.restore();
    const after = lc.getImageData(x0, y0, w, hh);
    const l = st.layer;
    if (c !== l.canvas) {
      const prev = maskSaved.get(c);
      const bump = () => maskPix.set(c, (maskPix.get(c) ?? 0) + 1);
      maskSaved.delete(c);
      bump();
      push({
        undo: () => { lc.putImageData(before, x0, y0); if (prev) maskSaved.set(c, prev); else maskSaved.delete(c); bump(); paintThumbs(); redraw(); },
        redo: () => { lc.putImageData(after, x0, y0); maskSaved.delete(c); bump(); paintThumbs(); redraw(); },
      });
      paintThumbs();
      return redraw();
    }
    const prevSrc = l.src;
    l.src = null;
    touch(l);
    push({
      undo: () => { lc.putImageData(before, x0, y0); l.src = prevSrc; touch(l); paintThumbs(); redraw(); },
      redo: () => { lc.putImageData(after, x0, y0); l.src = null; touch(l); paintThumbs(); redraw(); },
    });
    paintThumbs();
    redraw();
  }

  // --- Zeiger auf der Fläche ---
  const docPos = (e: PointerEvent | WheelEvent): [number, number] => {
    const r = view.getBoundingClientRect();
    return [(e.clientX - r.left - ox) / viewS(), (e.clientY - r.top - oy) / viewS()];
  };
  function pick(e: PointerEvent) {
    const [x, y] = docPos(e);
    if (x < 0 || y < 0 || x >= docW || y >= docH) return;
    const r = view.getBoundingClientRect();
    const [cr, cg, cb] = vctx.getImageData(Math.floor((e.clientX - r.left) * dpr()), Math.floor((e.clientY - r.top) * dpr()), 1, 1).data;
    brush.color = `#${[cr, cg, cb].map((v) => (v ?? 0).toString(16).padStart(2, '0')).join('')}`;
    drawPanel();
  }
  let drag: { x: number; y: number; lx: number; ly: number } | null = null;
  // Ansicht verschieben: mittlere Maustaste oder Leertaste + Ziehen
  let pan: { x: number; y: number; ox: number; oy: number } | null = null;
  let space = false;
  view.addEventListener('pointerdown', (e) => {
    if (e.button === 1 || (e.button === 0 && space)) {
      e.preventDefault();
      view.setPointerCapture(e.pointerId);
      pan = { x: e.clientX, y: e.clientY, ox, oy };
      view.classList.add('panning');
      return;
    }
    if (e.button !== 0) return;
    error.textContent = '';
    if (tool === 'pick' || e.altKey) return pick(e);
    view.setPointerCapture(e.pointerId);
    const [x, y] = docPos(e);
    if (tool === 'move') {
      if (!active || active.kind !== 'image') return void (status.textContent = t('ie.moveWhere'));
      begin();
      drag = { x, y, lx: active.x, ly: active.y };
      return;
    }
    if (tool === 'lasso') {
      lasso = [[x, y]];
      sel = null;
      return redraw();
    }
    startStroke(x, y);
  });
  view.addEventListener('pointermove', (e) => {
    if (pan) {
      ox = pan.ox + e.clientX - pan.x;
      oy = pan.oy + e.clientY - pan.y;
      fitted = false;
      return redraw();
    }
    moveCursor(e);
    const [x, y] = docPos(e);
    if (drag && active) {
      const nx = drag.lx + x - drag.x;
      const ny = drag.ly + y - drag.y;
      // Strg hält das Einrasten ab
      if (e.ctrlKey) guides = { x: null, y: null };
      [active.x, active.y] = e.ctrlKey ? [Math.round(nx), Math.round(ny)] : snapped(active, nx, ny);
      return redraw();
    }
    if (lasso) {
      const last = lasso[lasso.length - 1] as [number, number];
      // Punkte erst ab einem Bildschirmpixel Abstand, sonst wächst der Umriss bei jedem Zittern
      if (Math.hypot(x - last[0], y - last[1]) * viewS() >= 1) lasso.push([x, y]);
      return redraw();
    }
    if (!stroke) return;
    for (const ev of e.getCoalescedEvents?.() ?? [e]) {
      const [dx, dy] = docPos(ev);
      const [lx, ly] = toLayer(stroke.layer, dx, dy);
      dab(stroke, lx, ly);
    }
    redraw();
  });
  const release = () => {
    if (pan) {
      pan = null;
      view.classList.remove('panning');
    }
    if (drag) {
      drag = null;
      guides = { x: null, y: null };
      commit();
      redraw();
    }
    if (lasso) {
      sel = lasso.length >= 3 ? lasso : null;
      lasso = null;
      drawPanel();
    }
    endStroke();
  };
  // Sonst startet Chrome mit der mittleren Taste den Bildlauf-Modus
  view.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  view.addEventListener('pointerup', release);
  view.addEventListener('pointercancel', release);
  view.addEventListener('pointerleave', () => cursor.classList.add('hidden'));
  view.addEventListener('wheel', (e) => {
    if (!docW) return;
    e.preventDefault();
    const r = view.getBoundingClientRect();
    zoomTo(zoomStep(viewS() * dpr(), e.deltaY < 0 ? 1 : -1), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  /** Zoom auf eine Stufe in Bildschirmpixeln je Bildpixel; der Punkt cx/cy (CSS-Pixel in der Fläche) bleibt stehen. */
  function zoomTo(level: number, cx: number, cy: number) {
    const old = viewS();
    fitted = false;
    zoom = level / dpr() / fitScale;
    ox = cx - ((cx - ox) * viewS()) / old;
    oy = cy - ((cy - oy) * viewS()) / old;
    redraw();
  }
  function moveCursor(e: PointerEvent) {
    const paint = (tool === 'brush' || tool === 'eraser') && !space;
    cursor.classList.toggle('hidden', !paint);
    if (!paint) return;
    const w = view.getBoundingClientRect();
    const d = brush.size * viewS();
    Object.assign(cursor.style, { width: `${d}px`, height: `${d}px`, left: `${e.clientX - w.left - d / 2}px`, top: `${e.clientY - w.top - d / 2}px` });
  }

  // --- Ebenen anlegen ---
  function insert(l: Layer) {
    if (layers.length >= EDIT_MAX_LAYERS) throw new Error(t('ie.tooMany', { n: EDIT_MAX_LAYERS }));
    const i = active ? layers.indexOf(active) + 1 : layers.length;
    layers.splice(i, 0, l);
    active = l;
  }
  const layerOf = (kind: Layer['kind'], name: string, extra: Partial<Layer> = {}): Layer => ({
    kind, name, visible: true, opacity: 1, blend: 'normal', x: 0, y: 0, scale: 1, flip: false, color: '#ffffff', canvas: null, src: null, adjust: null, mask: null, lostMask: null, clip: false, ...extra,
  });
  /** Bild als Ebene: auf eine leere Fläche in Originalgröße, sonst eingepasst und mittig. */
  function placeImage(canvas: HTMLCanvasElement, name: string, src: LayerSource | null) {
    change(() => {
      if (!layers.length) {
        docW = canvas.width;
        docH = canvas.height;
        insert(layerOf('image', name, { canvas, src }));
        return;
      }
      const s = Math.min(1, docW / canvas.width, docH / canvas.height);
      insert(layerOf('image', name, { canvas, src, scale: s, x: Math.round((docW - canvas.width * s) / 2), y: Math.round((docH - canvas.height * s) / 2) }));
    });
  }
  function guard<T>(p: Promise<T>) {
    status.textContent = t('ie.loading');
    p.then(() => { status.textContent = ''; }, (e: Error) => { status.textContent = ''; error.textContent = e.message; });
  }
  function add(g: Generation) {
    error.textContent = '';
    if (g.video || g.audio || g.status !== 'done') return void (error.textContent = t('ie.onlyImage'));
    guard(bitmap(imageUrl(g.id, 'full')).then((c) => placeImage(c, g.prompt.slice(0, 40) || t('ie.layerImage'), { kind: 'output', id: g.id })));
  }
  function addFile(file: File) {
    error.textContent = '';
    if (!file.type.startsWith('image/')) return void (error.textContent = t('ie.onlyImage'));
    guard(bitmap(file).then((c) => placeImage(c, file.name.replace(/\.[^.]+$/, '').slice(0, 40), null)));
  }
  function addPaint() {
    if (!docW) return void (error.textContent = t('ie.needCanvas'));
    const n = layers.filter((l) => l.name.startsWith(t('ie.layerPaint'))).length + 1;
    change(() => insert(layerOf('image', `${t('ie.layerPaint')} ${n}`, { canvas: canvasOf(docW, docH) })));
  }
  function addFill() {
    if (!docW) return void (error.textContent = t('ie.needCanvas'));
    change(() => insert(layerOf('fill', t('ie.layerFill'), { color: brush.color })));
  }
  function addAdjust(type: Adjust['type']) {
    if (!docW) return void (error.textContent = t('ie.needCanvas'));
    change(() => insert(layerOf('adjust', t(type === 'hsl' ? 'ie.layerHsl' : 'ie.layerLevels'), { adjust: { ...ADJUST_DEFAULT[type] } })));
  }
  // --- Masken und Auswahl ---
  /** Neue Maske im Rahmen der Ebene, ganz weiß oder nur die Auswahl. Farbfläche und Einstellung bekommen die Fläche ab 0/0. */
  function maskFor(l: Layer, fromSel: boolean): HTMLCanvasElement {
    if (l.kind !== 'image') Object.assign(l, { x: 0, y: 0, scale: 1, flip: false });
    const m = l.canvas ? canvasOf(l.canvas.width, l.canvas.height) : canvasOf(docW, docH);
    const x = ctx2d(m);
    x.fillStyle = '#ffffff';
    if (!fromSel || !sel) x.fillRect(0, 0, m.width, m.height);
    else {
      selPath(x, l);
      x.fill();
    }
    return m;
  }
  /** Auswahl als Pfad in Pixeln der Ebene. */
  function selPath(x: CanvasRenderingContext2D, l: Layer) {
    x.beginPath();
    (sel ?? []).forEach(([px, py], i) => {
      const [u, v] = toLayer(l, px, py);
      if (i) x.lineTo(u, v);
      else x.moveTo(u, v);
    });
    x.closePath();
  }
  function addMask(l: Layer, fromSel: boolean) {
    // eine neue Maske ersetzt auch eine fehlende
    change(() => { l.mask = maskFor(l, fromSel); l.lostMask = null; });
    onMask = true;
    if (fromSel) sel = null;
    drawPanel();
  }
  function invertMask(l: Layer) {
    const m = l.mask;
    if (!m) return;
    const inv = canvasOf(m.width, m.height);
    const x = ctx2d(inv);
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, inv.width, inv.height);
    x.globalCompositeOperation = 'destination-out';
    x.drawImage(m, 0, 0);
    change(() => { l.mask = inv; });
  }
  /** Auswahl aus der gewählten Bildebene als neue Ebene darüber, das Original bleibt; die Maske schneidet mit. */
  function cutToLayer() {
    const l = active;
    if (!l?.canvas || !sel) return void (error.textContent = t('ie.selNeedImage'));
    const cut = canvasOf(l.canvas.width, l.canvas.height);
    const x = ctx2d(cut);
    selPath(x, l);
    x.fill();
    x.globalCompositeOperation = 'source-in';
    x.drawImage(l.canvas, 0, 0);
    if (l.mask) {
      x.globalCompositeOperation = 'destination-in';
      x.drawImage(l.mask, 0, 0);
    }
    change(() => insert(layerOf('image', `${l.name || t('ie.layerImage')} – ${t('ie.selCut')}`.slice(0, 80), { canvas: cut, x: l.x, y: l.y, scale: l.scale, flip: l.flip })));
    sel = null;
    onMask = false;
    drawPanel();
  }

  function newCanvas() {
    const [w, hh] = sizeFor(newAspect, newMp);
    sel = null;
    change(() => {
      docW = w;
      docH = hh;
      layers = [];
      active = null;
      insert(layerOf('fill', t('ie.layerBack'), { color: newColor }));
      insert(layerOf('image', `${t('ie.layerPaint')} 1`, { canvas: canvasOf(w, hh) }));
    });
    status.textContent = t('ie.newDone');
  }
  function crop() {
    if (!docW) return;
    const a = cropAspect;
    const w = docW / docH > a ? Math.round(docH * a) : docW;
    const hh = docW / docH > a ? docH : Math.round(docW / a);
    const dx = Math.round((docW - w) / 2);
    const dy = Math.round((docH - hh) / 2);
    sel = null;
    change(() => {
      docW = w;
      docH = hh;
      for (const l of layers) { l.x -= dx; l.y -= dy; }
    });
  }

  // --- Projekt ---
  let saving: Promise<Generation> | null = null;
  let savingRev = -1;
  /** Ein laufendes Speichern wird geteilt (Formular-Knopf und „An Edit schicken“ ergäben sonst zwei Einträge); kam seither etwas dazu, folgt ein neues. */
  function save(): Promise<Generation> {
    commit();
    if (!docW || !layers.length) return Promise.reject(new Error(t('ie.nothing')));
    if (!dirty && lastSaved) return Promise.resolve(lastSaved);
    if (saving && savingRev === rev) return saving;
    savingRev = rev;
    const run: Promise<Generation> = (saving ?? Promise.resolve()).catch(() => undefined).then(() => saveNow())
      .finally(() => { if (saving === run) saving = null; });
    saving = run;
    return run;
  }
  type Up = (b: Blob) => Promise<{ kind: 'input' | 'project'; id: string }>;
  const savedMeta = (l: Layer) => ({ kind: l.kind, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, x: l.x, y: l.y, scale: l.scale, flip: l.flip, color: l.color, adjust: l.adjust, clip: l.clip });
  /** Eine Ebene als Eintrag im Stand; src und mask wie übergeben (Verweis auf einen Upload oder beim Verlassen die Pixel selbst). */
  function entry<S, M>(meta: ReturnType<typeof savedMeta>, src: S | null, mask: M | null) {
    const { color, adjust, clip, ...rest } = meta;
    const m = mask ? { mask } : {};
    return rest.kind === 'fill' ? { ...rest, color, ...m } : rest.kind === 'adjust' && adjust ? { ...rest, adjust, ...m, ...(clip ? { clip } : {}) } : { ...rest, ...(src ? { src } : {}), ...m };
  }
  /** Ebenen als EditProject; up lädt Pixel hoch, keep sagt, welche schon hochgeladene Quelle bleiben darf.
   *  Alles im selben Augenblick festhalten (toBlob kopiert die Pixel sofort), dann erst hochladen: Weitermalen ändert das Gespeicherte nicht. */
  async function pack(up: Up, keep: (s: LayerSource | LayerMask) => boolean, holes = false): Promise<EditProject> {
    const w = docW;
    const hh = docH;
    // Platzhalter (Quelle fehlt, keine Pixel): im Projekt mit Quelle (holes), im Galerie-Bild unsichtbar und darum weggelassen
    const parts = layers.filter((l) => l.kind !== 'image' || l.canvas || holes).map((l) => {
      const src = l.src && keep(l.src) ? l.src : null;
      const maskId = l.mask ? maskSaved.get(l.mask) ?? null : null;
      const maskKeep = maskId && keep(maskId) ? maskId : null;
      return {
        l, src, pix: pixRev.get(l) ?? 0,
        blob: l.kind === 'image' && l.canvas && !src ? toBlob(l.canvas) : null,
        mask: l.mask, maskPix: l.mask ? maskPix.get(l.mask) ?? 0 : 0,
        maskBlob: l.mask && !maskKeep ? toBlob(l.mask) : null,
        // fehlende Maske: im Projekt mit Verweis, im Galerie-Bild wirkt sie nicht und fehlt darum
        maskId: maskKeep ?? (holes && !l.mask ? l.lostMask : null),
        meta: savedMeta(l),
      };
    });
    // Bricht ein Upload ab, sollen die übrigen Kodierungen nicht als unbehandelte Fehler auflaufen
    for (const p of parts.flatMap((x) => [x.blob, x.maskBlob])) p?.catch(() => {});
    const saved: EditLayer[] = [];
    for (const p of parts) {
      let src: LayerSource | null = p.src;
      if (p.blob) {
        src = await up(await p.blob);
        if ((pixRev.get(p.l) ?? 0) === p.pix) p.l.src = src;
      }
      let mask: LayerMask | null = p.maskId;
      if (p.mask && p.maskBlob) {
        mask = await up(await p.maskBlob);
        if ((maskPix.get(p.mask) ?? 0) === p.maskPix) maskSaved.set(p.mask, mask);
      }
      saved.push(entry(p.meta, src, mask));
    }
    return { width: w, height: hh, layers: saved };
  }
  /** Stand beim Verlassen, ganz synchron: Pixel ungesicherter Ebenen als data-URL, der Server legt sie ab.
   *  toBlob käme erst nach der Rückfrage, und solange sie steht, hält Chrome das Skript an (→ P-01). */
  function urgent(): { state: unknown } | null {
    if (!docW || !layers.length) return null;
    const inline = (c: HTMLCanvasElement) => ({ kind: 'inline', data: c.toDataURL('image/png') });
    // ein Verweis nur auf Dateien, die der Server sicher hat: Rückgängig über ein Sichern hinweg nennt sonst eine gelöschte
    const used: string[] = [];
    const ref = <R extends LayerSource | LayerMask>(r: R | null | undefined) => {
      const s = onServer.ref(r);
      if (s?.kind === 'project') used.push(s.id);
      return s;
    };
    const state = { width: docW, height: docH, layers: layers.map((l) => entry(savedMeta(l), l.canvas ? ref(l.src) ?? inline(l.canvas) : l.src,
      l.mask ? ref(maskSaved.get(l.mask)) ?? inline(l.mask) : l.lostMask)) };
    onServer.only(used);
    return { state };
  }
  async function saveNow(): Promise<Generation> {
    status.textContent = t('ie.saving');
    const startRev = rev;
    const out = canvasOf(docW, docH);
    compose(ctx2d(out), 1);
    const image = toBlob(out);
    image.catch(() => {});
    try {
      // Galerie-Eintrag: Ebenen aus dem Projektordner werden zu eigenen Uploads, sonst hinge er am Projekt
      const project = await pack(async (b) => ({ kind: 'input', id: (await api.upload(b)).inputId }), (x) => x.kind !== 'project');
      const { inputId } = await api.upload(await image);
      const g = await api.imageEdit(inputId, project);
      if (rev === startRev) {
        dirty = false;
        lastSaved = g;
      }
      status.textContent = t('ie.saved');
      return g;
    } catch (e) {
      status.textContent = '';
      throw e;
    }
  }
  /** Stand fürs Projekt: Ebenen-Pixel in den Projektordner (up), dazu ein kleines Vorschaubild; null = leere Fläche. */
  async function snapshot(up: (b: Blob) => Promise<string>): Promise<{ state: EditProject | null; thumb: string | null }> {
    // kein commit(): das automatische Sichern fiele mitten in ein Ziehen, der Rest landete in keinem Schritt; die Ebenen tragen den Stand schon
    if (!docW || !layers.length) return { state: null, thumb: null };
    const s = Math.min(1, 320 / Math.max(docW, docH));
    const small = canvasOf(Math.max(1, Math.round(docW * s)), Math.max(1, Math.round(docH * s)));
    compose(ctx2d(small), s);
    const thumb = small.toDataURL('image/jpeg', 0.85);
    const state = await pack(async (b) => {
      const id = await up(b);
      onServer.add(id);
      return { kind: 'project', id };
    }, () => true, true);
    // dieser Stand geht gleich hinaus, das Aufräumen danach löscht, was er nicht nennt
    onServer.only(state.layers.flatMap((l) => [l.kind === 'image' ? l.src : undefined, l.mask]).flatMap((r) => (r?.kind === 'project' ? [r.id] : [])));
    return { state, thumb };
  }
  /** Der Server fand genannte Ebenen-Dateien nicht (z. B. nach Rückgängig über ein Speichern hinweg): beim nächsten Mal neu hochladen. */
  function missingFiles(names: string[]): boolean {
    onServer.drop(names);
    let again = false;
    for (const l of layers) {
      // ein Platzhalter (Ebene oder lostMask) hat keine Pixel zum Nachladen: sein Verweis bleibt genannt, sonst fiele er beim Laden weg
      if (l.canvas && l.src?.kind === 'project' && names.includes(l.src.id)) {
        l.src = null;
        again = true;
      }
      const m = l.mask ? maskSaved.get(l.mask) : undefined;
      if (l.mask && m?.kind === 'project' && names.includes(m.id)) {
        maskSaved.delete(l.mask);
        again = true;
      }
    }
    return again;
  }
  toEditBtn.addEventListener('click', () => {
    error.textContent = '';
    toEditBtn.disabled = true;
    save().then(onToEdit, (e: Error) => { error.textContent = e.message; }).finally(() => { toEditBtn.disabled = false; });
  });
  function open(g: Generation) {
    error.textContent = '';
    let raw: unknown = null;
    try {
      raw = typeof g.params.project === 'string' ? JSON.parse(g.params.project) : null;
    } catch {
      // unten gemeldet
    }
    const p = parseEditProject(raw);
    if (!p) return void (error.textContent = t('ie.badProject'));
    guard(openProject(p, g, () => '').then(() => { status.textContent = t('ie.opened'); }));
  }
  /** Ebenen laden; fileUrl löst Quellen im Projektordner auf. Fehlt eine Quelle, bleibt die Ebene als Platzhalter und wird gemeldet. */
  function openProject(p: EditProject, g: Generation | null, fileUrl: (name: string) => string): Promise<void> {
    return (async () => {
      const loaded: Layer[] = [];
      const lost: string[] = [];
      const kept: string[] = [];
      const found: string[] = [];
      for (const { mask: ms, ...l } of p.layers) {
        // Fehlt die Maske, zeigt sich die Ebene ohne sie und es kommt eine Meldung; der Verweis bleibt und wird so gesichert (wie P-04)
        let mask: HTMLCanvasElement | null = null;
        let lostMask: LayerMask | null = null;
        if (ms) {
          try {
            mask = await bitmap(ms.kind === 'project' ? fileUrl(ms.id) : inputUrl(ms.id));
            maskSaved.set(mask, ms);
            if (ms.kind === 'project') found.push(ms.id);
          } catch {
            lostMask = ms;
            lost.push(l.name || '?');
          }
        }
        if (l.kind === 'adjust') {
          loaded.push(layerOf('adjust', l.name, { ...l, color: '#ffffff', adjust: l.adjust ?? null, mask, lostMask, clip: l.clip === true }));
          continue;
        }
        if (l.kind === 'fill') {
          loaded.push(layerOf('fill', l.name, { ...l, color: l.color ?? '#ffffff', mask, lostMask }));
          continue;
        }
        const src = l.src as LayerSource;
        try {
          const canvas = await bitmap(src.kind === 'output' ? imageUrl(src.id, 'full') : src.kind === 'project' ? fileUrl(src.id) : inputUrl(src.id));
          loaded.push(layerOf('image', l.name, { ...l, canvas, src, mask, lostMask }));
          if (src.kind === 'project') found.push(src.id);
        } catch {
          // Quelle, Lage und Einstellungen bleiben und werden so gesichert, sonst wäre die Ebene beim nächsten Sichern endgültig weg (→ P-04)
          loaded.push(layerOf('image', l.name, { ...l, canvas: null, src, mask, lostMask }));
          kept.push(l.name || '?');
        }
      }
      sel = null;
      onMask = false;
      quiet = true;
      try {
        change(() => {
          docW = p.width;
          docH = p.height;
          layers = loaded;
          active = loaded[loaded.length - 1] ?? null;
        });
      } finally {
        quiet = false;
      }
      onServer.only([]);
      found.forEach(onServer.add);
      dirty = false;
      lastSaved = g;
      error.textContent = [kept.length ? t('ie.placeholder', { names: kept.join(', ') }) : '', lost.length ? t('ie.lost', { names: lost.join(', ') }) : ''].filter(Boolean).join(' · ');
    })();
  }
  /** Leere Fläche ohne Verlauf (neues Projekt). */
  function reset() {
    release();
    pending = null;
    sel = null;
    onMask = false;
    docW = 0;
    docH = 0;
    layers = [];
    active = null;
    onServer.only([]);
    past.length = 0;
    future.length = 0;
    dirty = false;
    lastSaved = null;
    error.textContent = '';
    status.textContent = '';
    fit();
    drawPanel();
    drawHistory();
  }

  // --- Ablegen und Einfügen ---
  wrap.addEventListener('dragover', (e) => { e.preventDefault(); wrap.classList.add('over'); });
  wrap.addEventListener('dragleave', () => wrap.classList.remove('over'));
  wrap.addEventListener('drop', (e) => {
    e.preventDefault();
    wrap.classList.remove('over');
    const id = e.dataTransfer?.getData(GEN_DRAG);
    if (id) return void api.generation(id).then(add, (err: Error) => { error.textContent = err.message; });
    for (const f of e.dataTransfer?.files ?? []) addFile(f);
  });
  window.addEventListener('paste', (e) => {
    if (!on) return;
    const file = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    addFile(file);
  });
  window.addEventListener('keydown', (e) => {
    if (!on || (e.target as HTMLElement | null)?.closest('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); return redo(); }
    if ((e.ctrlKey || e.metaKey) && k === 'i') { e.preventDefault(); if (active?.mask) invertMask(active); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); if (sel) { sel = null; drawPanel(); } return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === ' ') {
      e.preventDefault();
      if (!space) { space = true; view.classList.add('grab'); cursor.classList.add('hidden'); }
      return;
    }
    if (k === 'escape' && (pop || sel)) { if (pop) pop = null; else sel = null; drawPanel(); return; }
    // Auf der Maske wechselt X zwischen Schwarz und Weiß, wie die Farben in Bildprogrammen
    if (k === 'x' && onMask) { maskBlack = !maskBlack; drawPanel(); return; }
    // Einpassen auf 0 wie hier und auf F wie im Ergebnis-Viewer
    if (k === '0' || k === 'f') { center(); redraw(); return; }
    if (k === '1' && docW) {
      const r = view.getBoundingClientRect();
      zoomTo(1, r.width / 2, r.height / 2);
      return;
    }
    const next = TOOL_HOTKEY[k];
    if (next) { tool = next; drawPanel(); return; }
    if (k === '[' || k === ']') {
      brush.size = Math.min(400, Math.max(1, Math.round(brush.size * (k === ']' ? 1.2 : 1 / 1.2))));
      drawPanel();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key !== ' ' || !space) return;
    space = false;
    view.classList.remove('grab');
  });
  window.addEventListener('blur', () => { space = false; view.classList.remove('grab'); });

  // --- Links: Einstellungen ---
  const settings = h('div', { class: 'section ie-settings hidden' });
  const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden' });
  fileInput.addEventListener('change', () => {
    for (const f of fileInput.files ?? []) addFile(f);
    fileInput.value = '';
  });

  /** Regler mit Zahlenfeld: live beim Ziehen, getippt mit Enter oder Wegklicken; ein Verlaufsschritt je Änderung (sofern hist). */
  function slider(label: string, min: number, max: number, step: number, value: number, unit: '%' | 'px' | '°' | '', onInput: (v: number) => void, hist = true): HTMLElement {
    const f = unit === '%' ? 100 : 1;
    // Gamma braucht Nachkommastellen, alles andere ganze Zahlen
    const show = (v: number) => (unit === '' && step < 1 ? v.toFixed(2) : String(Math.round(v * f)));
    const input = h('input', { type: 'range', min, max, step, value: String(value) });
    const num = h('input', { type: 'number', class: 'ie-num', min: min * f, max: max * f, step: 'any', value: show(value) });
    const apply = (v: number) => {
      if (hist) begin();
      onInput(v);
      redraw();
    };
    input.addEventListener('input', () => {
      num.value = show(Number(input.value));
      apply(Number(input.value));
    });
    num.addEventListener('change', () => {
      const typed = Number(num.value.replace(',', '.'));
      const v = Number.isFinite(typed) && num.value !== '' ? Math.min(max, Math.max(min, typed / f)) : Number(input.value);
      num.value = show(v);
      input.value = String(v);
      fillRange(input);
      apply(v);
      if (hist) { commit(); drawPanel(); }
    });
    num.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); num.blur(); } });
    if (hist) input.addEventListener('change', () => { commit(); drawPanel(); });
    return h('label', {}, h('span', { class: 'lbl' }, label), h('div', { class: 'row' }, input, h('span', { class: 'ie-numbox' }, num, h('span', { class: 'ie-unit' }, unit))));
  }
  function segs<T extends string | number>(label: string | null, values: readonly T[], current: T, text: (v: T) => string, onPick: (v: T) => void): HTMLElement {
    const buttons = values.map((v) => h('button', { type: 'button', class: `seg${v === current ? ' on' : ''}`, onclick: () => onPick(v) }, text(v)));
    const row = h('div', { class: 'segs', style: `--n:${values.length}` }, ...buttons);
    return label ? h('div', { class: 'field' }, h('span', { class: 'lbl' }, label), row) : row;
  }
  const aspectSelect = (value: number, onPick: (v: number) => void) => {
    const s = h('select', {}, ...ASPECTS.map(([l, v]) => h('option', { value: String(v), selected: Math.abs(v - value) < 1e-6 }, l)));
    s.addEventListener('change', () => onPick(Number(s.value)));
    return s;
  };
  const colorInput = (value: string, onPick: (v: string) => void, onDone?: () => void) => {
    const c = h('input', { type: 'color', value, class: 'ie-color' });
    c.addEventListener('input', () => { onPick(c.value); redraw(); });
    if (onDone) c.addEventListener('change', onDone);
    return c;
  };

  // --- Kleine Fenster unter einem Knopf (Neu, Zuschneiden, Einstellung) ---
  type Pop = 'new' | 'crop' | 'adjust';
  let pop: Pop | null = null;
  function togglePop(p: Pop) {
    pop = pop === p ? null : p;
    drawPanel();
  }
  const popWrap = (p: Pop, anchor: HTMLElement, content: () => (HTMLElement | null)[]) =>
    h('span', { class: 'ie-popwrap' }, anchor, pop === p ? h('div', { class: 'ie-pop' }, ...content()) : null);
  document.addEventListener('pointerdown', (e) => {
    if (pop && !(e.target as Element | null)?.closest?.('.ie-popwrap')) {
      pop = null;
      drawPanel();
    }
  });
  const ghost = (text: string, fn: () => void, cls = '') => h('button', { type: 'button', class: `button ghost${cls}`, onclick: fn }, text);

  // --- Ebenen-Bedienfeld ---
  /** Vorschaubilder; nach jedem Strich neu gemalt, ohne das Bedienfeld neu aufzubauen. */
  const thumbs = new Map<HTMLCanvasElement, { src: () => HTMLCanvasElement | null; back: string }>();
  function thumb(src: () => HTMLCanvasElement | null, back: string): HTMLCanvasElement {
    const c = canvasOf(72, 72);
    c.className = 'ie-thumb';
    thumbs.set(c, { src, back });
    return c;
  }
  function paintThumbs() {
    for (const [c, { src, back }] of thumbs) {
      const x = ctx2d(c);
      x.fillStyle = '#1d2026';
      x.fillRect(0, 0, c.width, c.height);
      const s = src();
      if (!s?.width || !s.height) continue;
      const f = Math.min(c.width / s.width, c.height / s.height);
      const [dx, dy, dw, dh] = [(c.width - s.width * f) / 2, (c.height - s.height * f) / 2, s.width * f, s.height * f];
      // Grund nur unter dem Bild: schwarze Ränder sähen bei der Maske wie verborgene Bereiche aus
      x.fillStyle = back;
      x.fillRect(dx, dy, dw, dh);
      x.imageSmoothingQuality = 'high';
      x.drawImage(s, dx, dy, dw, dh);
    }
  }
  function removeActive() {
    const l = active;
    if (!l) return;
    const i = layers.indexOf(l);
    change(() => {
      layers.splice(i, 1);
      active = layers[Math.max(0, i - 1)] ?? null;
    });
  }

  /** Wirkt die Schnittmaske der Ebene i? Darunter nur weitere Schnittmasken, dann eine Bild- oder Farbebene. */
  function clipBase(i: number): boolean {
    let k = i - 1;
    while (layers[k]?.kind === 'adjust' && layers[k]?.clip) k--;
    const b = layers[k];
    return !!b && b.kind !== 'adjust';
  }

  let dragFrom: number | null = null;
  function layerRows(): HTMLElement {
    const rows = [...layers].reverse().map((l) => {
      const i = layers.indexOf(l);
      const editing = l === active && onMask;
      const eye = h('button', { type: 'button', class: `ie-eye${l.visible ? ' on' : ''}`, title: t('ie.visible') }, l.visible ? '●' : '○');
      eye.addEventListener('click', (e) => { e.stopPropagation(); change(() => { l.visible = !l.visible; }); });
      const pic: HTMLElement = l.kind === 'image' && !l.canvas ? h('span', { class: 'ie-thumb ie-thumb-icon', title: t('ie.placeholderTitle') }, '?')
        : l.kind === 'image' ? thumb(() => l.canvas, '#2a2e35')
        : l.kind === 'fill' ? h('span', { class: 'ie-thumb', style: `background:${l.color}` })
        : h('span', { class: 'ie-thumb ie-thumb-icon' }, icon(ICONS.adjust));
      // Rahmen zeigt, was Pinsel und Radierer treffen: die Ebene oder ihre Maske
      pic.classList.toggle('on', l === active && !onMask && !!l.mask);
      pic.addEventListener('click', (e) => { e.stopPropagation(); active = l; onMask = false; drawPanel(); });
      let maskPic: HTMLElement | null = null;
      if (l.mask) {
        const mp = thumb(() => l.mask, '#000000');
        mp.classList.toggle('on', editing);
        mp.title = t('ie.maskTitle');
        mp.addEventListener('click', (e) => { e.stopPropagation(); active = l; onMask = true; drawPanel(); });
        const del = h('button', { type: 'button', class: 'ie-maskdel', title: t('ie.maskRemove'), 'aria-label': t('ie.maskRemove'), onclick: (e: Event) => {
          e.stopPropagation();
          change(() => { l.mask = null; });
          if (active === l) onMask = false;
          drawPanel();
        } }, '×');
        maskPic = h('span', { class: 'ie-maskbox' }, mp, del);
      } else if (l.lostMask) {
        // Platzhalter der fehlenden Maske; × gibt ihren Verweis auf
        const del = h('button', { type: 'button', class: 'ie-maskdel', title: t('ie.maskRemove'), 'aria-label': t('ie.maskRemove'), onclick: (e: Event) => {
          e.stopPropagation();
          change(() => { l.lostMask = null; });
        } }, '×');
        maskPic = h('span', { class: 'ie-maskbox' }, h('span', { class: 'ie-thumb ie-thumb-icon', title: t('ie.maskLostTitle') }, '?'), del);
      }
      const info = editing ? t('ie.maskEditing') : [l.blend === 'normal' ? '' : t(BLEND_KEY[l.blend]), l.opacity < 1 ? pct(l.opacity) : ''].filter(Boolean).join(' · ');
      const clipped = l.clip && clipBase(i);
      const clipTitle = t(clipped ? 'ie.clipOff' : l.clip ? 'ie.clipNone' : 'ie.clipOn');
      const clip = l.kind === 'adjust'
        ? h('button', { type: 'button', class: `ie-clip${clipped ? ' on' : l.clip ? ' idle' : ''}`, title: clipTitle, 'aria-label': clipTitle, onclick: (e: Event) => {
          e.stopPropagation();
          change(() => { l.clip = !l.clip; });
        } }, '↓')
        : null;
      const row = h('div', { class: `ie-layer${l === active ? ' on' : ''}${l.visible ? '' : ' off'}${clipped ? ' clipped' : ''}`, draggable: true },
        eye, clipped ? h('span', { class: 'ie-clipmark', 'aria-hidden': 'true' }, '↳') : null, pic, maskPic,
        h('div', { class: 'ie-name' }, h('div', { class: 'ie-title' }, l.name || t('ie.layerImage')), info ? h('div', { class: `ie-sub${editing ? ' on' : ''}` }, info) : null), clip);
      row.addEventListener('click', () => { active = l; onMask = false; drawPanel(); });
      row.addEventListener('dragstart', (e) => { dragFrom = i; e.dataTransfer?.setData('text/plain', String(i)); });
      row.addEventListener('dragend', () => { dragFrom = null; });
      row.addEventListener('dragover', (e) => { if (dragFrom !== null) e.preventDefault(); });
      row.addEventListener('drop', (e) => {
        if (dragFrom === null) return;
        e.preventDefault();
        e.stopPropagation();
        const from = dragFrom;
        dragFrom = null;
        if (from === i) return;
        change(() => {
          const [moved] = layers.splice(from, 1);
          if (moved) layers.splice(i, 0, moved);
        });
      });
      return row;
    });
    return h('div', { class: `ie-layers${rows.length ? '' : ' empty'}` }, ...(rows.length ? rows : [h('p', { class: 'cut-hint' }, t('ie.noLayers'))]));
  }

  /** Freistellen per Modell: das Ergebnis wird die Maske der Ebene, nachbessern mit Pinsel und Radierer. */
  let cutting = false;
  let cutModel = cutouts[0]?.workflow ?? '';
  async function cutout(l: Layer) {
    const c = l.canvas;
    if (!c || cutting) return;
    if (!cutModel) return void (error.textContent = t('ie.cutoutNone'));
    cutting = true;
    error.textContent = '';
    status.textContent = t('ie.cutoutBusy');
    drawPanel();
    try {
      // die Pixel jetzt festhalten: Weitermalen während des Rechnens ändert nicht, was freigestellt wird
      const { inputId } = await api.upload(await toBlob(c));
      const { id } = await api.generate({ workflow: cutModel, images: [{ kind: 'upload', id: inputId }] });
      let g = await api.generation(id);
      while (g.status === 'queued' || g.status === 'running') {
        await new Promise((ok) => setTimeout(ok, 600));
        g = await api.generation(id);
      }
      if (g.status !== 'done') throw new Error(g.error ?? t('res.unknown'));
      const img = await createImageBitmap(await (await fetch(imageUrl(id, 'full'))).blob());
      // Alpha des Ergebnisses = sichtbar, als weiße Maske in Größe der Ebene
      const m = canvasOf(c.width, c.height);
      const x = ctx2d(m);
      x.drawImage(img, 0, 0, c.width, c.height);
      x.globalCompositeOperation = 'source-in';
      x.fillStyle = '#ffffff';
      x.fillRect(0, 0, m.width, m.height);
      // Ebene inzwischen gelöscht oder die Fläche neu: nichts überschreiben
      if (!layers.includes(l) || l.canvas !== c) return void (status.textContent = '');
      change(() => { l.mask = m; l.lostMask = null; });
      status.textContent = t('ie.cutoutDone');
    } catch (e) {
      status.textContent = '';
      error.textContent = (e as Error).message;
    } finally {
      cutting = false;
      drawPanel();
    }
  }

  /** Knopfleiste unter der Liste; die Maske nimmt eine Auswahl mit, wie in Photoshop. */
  function layerBar(): HTMLElement {
    const l = active;
    const b = (ic: Icon, title: string, fn: () => void, on = false, cls = '') =>
      h('button', { type: 'button', class: `ie-barbtn${on ? ' on' : ''}${cls}`, title, 'aria-label': title, onclick: fn }, icon(ic));
    const maskTitle = l?.mask ? t('ie.maskTitle') : sel ? t('ie.maskFromSel') : t('ie.maskAdd');
    const onMaskBtn = () => {
      if (!l) return void (error.textContent = t('ie.selNeedLayer'));
      if (l.mask) {
        onMask = true;
        drawPanel();
      } else addMask(l, !!sel);
    };
    return h('div', { class: 'ie-bar' },
      b(ICONS.paint, t('ie.addPaint'), addPaint),
      b(ICONS.fill, t('ie.addFill'), addFill),
      popWrap('adjust', b(ICONS.adjust, t('ie.addAdjust'), () => togglePop('adjust'), pop === 'adjust'), () => [
        ghost(t('ie.addHsl'), () => { pop = null; addAdjust('hsl'); }),
        ghost(t('ie.addLevels'), () => { pop = null; addAdjust('levels'); }),
      ]),
      b(ICONS.mask, maskTitle, onMaskBtn, onMask),
      h('button', { type: 'button', class: 'ie-bartext', onclick: () => fileInput.click() }, t('ie.loadImage')),
      b(ICONS.trash, t('ie.remove'), removeActive, false, ' end'));
  }

  /** Oben im Bedienfeld: Mischmodus und Deckkraft der gewählten Ebene. */
  function activeTop(l: Layer): HTMLElement {
    const blendSel = h('select', {}, ...BLEND_MODES.map((b) => h('option', { value: b, selected: b === l.blend }, t(BLEND_KEY[b]))));
    blendSel.addEventListener('change', () => change(() => { l.blend = blendSel.value as BlendMode; }));
    return h('div', { class: 'ie-top' },
      h('label', {}, h('span', { class: 'lbl' }, t('ie.blend')), blendSel),
      slider(t('ie.opacity'), 0, 1, 0.01, l.opacity, '%', (v) => { l.opacity = v; }));
  }

  /** Nur was zur gewählten Ebene gehört, bzw. zu ihrer Maske, solange die bearbeitet wird. */
  function layerProps(l: Layer): HTMLElement[] {
    const kind = onMask ? t('ie.mask') : l.kind === 'fill' ? t('ie.layerFill') : l.kind === 'adjust' ? t(l.adjust?.type === 'hsl' ? 'ie.layerHsl' : 'ie.layerLevels') : t('ie.kindImage');
    const out: HTMLElement[] = [h('span', { class: 'lbl ie-head' }, `${t('ie.props')} · ${kind}`)];
    if (onMask) {
      out.push(
        h('div', { class: 'pg-actions' },
          h('button', { type: 'button', class: 'button ghost', title: 'Strg+I', onclick: () => invertMask(l) }, t('ie.maskInvert')),
          ghost(t('ie.maskRemove'), () => { change(() => { l.mask = null; }); onMask = false; drawPanel(); })),
        h('p', { class: 'cut-hint' }, t('ie.hint.mask')),
      );
      return out;
    }
    if (l.kind === 'fill') out.push(h('label', {}, h('span', { class: 'lbl' }, t('ie.color')), colorInput(l.color, (v) => { begin(); l.color = v; }, () => { commit(); drawPanel(); })));
    const a = l.adjust;
    // Neues Objekt je Änderung: der Verlauf hält Verweise auf die alten Werte
    const setA = (patch: Partial<Adjust>) => { l.adjust = { ...(l.adjust as Adjust), ...patch } as Adjust; };
    const lv = () => l.adjust as Extract<Adjust, { type: 'levels' }>;
    if (a?.type === 'hsl') {
      out.push(
        slider(t('ie.hue'), -180, 180, 1, a.hue, '°', (v) => setA({ hue: v })),
        slider(t('ie.saturation'), -1, 1, 0.01, a.saturation, '%', (v) => setA({ saturation: v })),
        slider(t('ie.lightness'), -1, 1, 0.01, a.lightness, '%', (v) => setA({ lightness: v })),
      );
    }
    if (a?.type === 'levels') {
      out.push(
        slider(t('ie.black'), 0, 253, 1, a.black, '', (v) => setA({ black: Math.min(v, lv().white - 2) })),
        slider(t('ie.white'), 2, 255, 1, a.white, '', (v) => setA({ white: Math.max(v, lv().black + 2) })),
        slider(t('ie.gamma'), 0.1, 10, 0.01, a.gamma, '', (v) => setA({ gamma: v })),
      );
    }
    if (a) out.push(ghost(t('ie.adjustReset'), () => change(() => { l.adjust = { ...ADJUST_DEFAULT[a.type] }; })));
    if (l.kind === 'image' && l.canvas) {
      const c = l.canvas;
      const pick = h('select', { title: t('ie.cutoutModel') }, ...cutouts.map((m) => h('option', { value: m.workflow, selected: m.workflow === cutModel }, m.name)));
      pick.addEventListener('change', () => { cutModel = pick.value; });
      out.push(h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('ie.cutout')),
        h('div', { class: 'ie-cutout' },
          h('button', { type: 'button', class: 'button ghost', disabled: cutting, title: t('ie.cutoutTitle'), onclick: () => void cutout(l) }, cutting ? t('ie.cutoutBusy') : t('ie.cutout')),
          ...(cutouts.length > 1 ? [pick] : []))));
      out.push(
        slider(t('ie.scale'), 0.05, 4, 0.01, l.scale, '%', (v) => {
          // Um die Mitte der Ebene skalieren
          l.x += (c.width * (l.scale - v)) / 2;
          l.y += (c.height * (l.scale - v)) / 2;
          l.scale = v;
        }),
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('ie.fit')),
          h('div', { class: 'ie-fit' }, ...(['all', 'w', 'h'] as const).map((m) => ghost(t(FIT_KEY[m]), () => change(() => {
            // Ganz = alles sichtbar, Breite/Höhe = diese Kante füllt die Fläche, jeweils mittig
            const s = m === 'w' ? docW / c.width : m === 'h' ? docH / c.height : Math.min(docW / c.width, docH / c.height);
            Object.assign(l, { scale: s, x: Math.round((docW - c.width * s) / 2), y: Math.round((docH - c.height * s) / 2) });
          }))), ghost(t('ie.flip'), () => change(() => { l.flip = !l.flip; })))),
      );
    }
    return out;
  }

  // --- Werkzeugleiste und Optionsleiste ---
  const colorWell = h('input', { type: 'color', class: 'ie-well', title: t('ie.color') });
  colorWell.addEventListener('input', () => { brush.color = colorWell.value; });
  const paintTool = () => tool === 'brush' || tool === 'eraser';
  function drawTools() {
    const keyOf = (v: ToolName) => Object.entries(TOOL_HOTKEY).find(([, n]) => n === v)?.[0].toUpperCase() ?? '';
    const buttons = TOOLS.map((v) => {
      const title = `${t(TOOL_KEY[v])} (${keyOf(v)})`;
      return h('button', { type: 'button', class: `ie-tool${v === tool ? ' on' : ''}`, title, 'aria-label': title, onclick: () => { tool = v; drawPanel(); } }, icon(ICONS[v]));
    });
    colorWell.value = brush.color;
    // Auf der Maske malt der Pinsel weiß und der Radierer nimmt weg: dort gibt es keine Farbe zu wählen
    const front = maskBlack ? '#000000' : '#ffffff';
    const back = maskBlack ? '#ffffff' : '#000000';
    const well = onMask
      ? h('button', { type: 'button', class: 'ie-wells', title: t('ie.maskSwap'), 'aria-label': t('ie.maskSwap'), onclick: () => { maskBlack = !maskBlack; drawPanel(); } },
        h('span', { class: 'ie-wb', style: `background:${back}` }), h('span', { class: 'ie-wf', style: `background:${front}` }))
      : colorWell;
    toolbar.replaceChildren(...buttons, h('span', { class: 'ie-rule' }), well);
  }
  function drawOpts() {
    const name = `${t(TOOL_KEY[tool])}${paintTool() && onMask ? ` · ${t('ie.mask')}${tool === 'brush' ? ` · ${t(maskBlack ? 'ie.black0' : 'ie.white0')}` : ''}` : ''}${tool === 'lasso' && sel ? ` · ${t('ie.selection')}` : ''}`;
    const opts: HTMLElement[] = [];
    if (paintTool()) {
      opts.push(
        slider(t('ie.size'), 1, 400, 1, brush.size, 'px', (v) => { brush.size = v; }, false),
        slider(t('ie.hardness'), 0, 1, 0.05, brush.hardness, '%', (v) => { brush.hardness = v; }, false),
        slider(t('ie.flow'), 0.05, 1, 0.05, brush.opacity, '%', (v) => { brush.opacity = v; }, false),
      );
    }
    if (tool === 'lasso' && sel) {
      opts.push(
        ghost(t('ie.selMask'), () => { if (active) addMask(active, true); else error.textContent = t('ie.selNeedLayer'); }, ' ie-accent'),
        ghost(t('ie.selLayer'), cutToLayer, ' ie-accent'),
        h('button', { type: 'button', class: 'button ghost', title: 'Strg+D, Esc', onclick: () => { sel = null; drawPanel(); } }, t('ie.selClear')),
      );
    }
    optbar.replaceChildren(
      popWrap('new', ghost(t('ie.newDots'), () => togglePop('new')), () => [
        h('label', {}, h('span', { class: 'lbl' }, t('ie.aspect')), aspectSelect(newAspect, (v) => { newAspect = v; })),
        h('label', {}, h('span', { class: 'lbl' }, t('ie.fillColor')), colorInput(newColor, (v) => { newColor = v; })),
        segs(t('ie.mp'), SIZES, newMp, (v) => `${v} MP`, (v) => { newMp = v; drawPanel(); }),
        ghost(t('ie.new'), () => { pop = null; newCanvas(); }),
      ]),
      ...(docW ? [popWrap('crop', ghost(t('ie.cropDots'), () => togglePop('crop')), () => [
        h('label', {}, h('span', { class: 'lbl' }, t('ie.crop')), aspectSelect(cropAspect, (v) => { cropAspect = v; })),
        ghost(t('ie.cropDo'), () => { pop = null; crop(); }),
      ])] : []),
      h('span', { class: 'ie-sep' }),
      h('span', { class: 'ie-optname' }, name),
      ...opts,
      status, undoBtn, redoBtn, zoomBtn, sizeInfo);
  }

  function drawPanel() {
    if (!active?.mask) onMask = false;
    thumbs.clear();
    settings.replaceChildren(
      h('div', { class: 'ie-phead' }, h('span', { class: 'lbl' }, t('ie.layers')), h('span', { class: 'ie-count' }, layers.length ? String(layers.length) : '')),
      ...(active ? [activeTop(active)] : []),
      layerRows(),
      layerBar(),
      fileInput,
      ...(active ? layerProps(active) : []),
      h('div', { class: 'pg-actions ie-send' }, toEditBtn),
    );
    paintThumbs();
    drawTools();
    drawOpts();
    hint.textContent = docW ? t(onMask && paintTool() ? 'ie.hint.mask' : HINT_KEY[tool]) : '';
    redraw();
  }

  drawPanel();
  drawHistory();
  fit();
  return {
    settings, stage, add, open, save, snapshot, missingFiles, urgent, reset,
    loadProject: (state, fileUrl) => {
      const p = parseEditProject(state, true);
      if (!p) return Promise.reject(new Error(t('ie.badProject')));
      reset();
      return openProject(p, null, fileUrl);
    },
    watch: (fn) => { notify = fn; },
    isEmpty: () => !docW || !layers.length,
    enter: () => { on = true; fit(); },
    leave: () => { on = false; release(); commit(); },
  };
}
