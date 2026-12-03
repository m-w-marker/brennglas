import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { SHEET_IMPORT, SHEET_PANELS, SHEET_SIZE, SHEET_UPLOADED, type FigureKind, type GenerateRequest, type ImageSource, type ParamValue, type SheetPanel, type WorkflowMap } from '@brennglas/shared';

/** Leere Fläche ~1 MP im Raster 32; die Workflows skalieren selbst auf ihre MP, es zählt nur das Seitenverhältnis. */
export function blankSize(aspect: number): [number, number] {
  const side = (v: number) => Math.max(32, Math.round(v / 32) * 32);
  return [side(Math.sqrt(1_048_576 * aspect)), side(Math.sqrt(1_048_576 / aspect))];
}

export function blankPng(aspect: number): Promise<Buffer> {
  const [width, height] = blankSize(aspect);
  return sharp({ create: { width, height, channels: 3, background: '#d9d9d9' } }).png().toBuffer();
}

/** Bild n (ab 1) im Prompt, Schreibweise aus refs.token der Map: {n} zählt ab 1, {i} ab 0. */
export const imageToken = (token: string, n: number) => token.replace('{n}', String(n)).replace('{i}', String(n - 1));

// Kurz und positiv: lange Aufzählungen und Verbote machten FLUX unruhig, es erfand Riemen, Aufdrucke, Schrift (gemessen 23.11.2026)
const SHEET_LOOK = 'Natural studio lighting, detailed textures, sharp focus, clean seamless white background, no text or labels.';

/** Blatt per Edit: Bild 1 die Vorlage der Art, Bild 2 Porträt oder Packshot, danach `views` weitere Fotos derselben Figur;
 *  detail = Kleidung bzw. Details, die das Foto nicht zeigt. Stil kommt aus dem Porträt. → plan_figurenblatt */
export function sheetPrompt(kind: FigureKind, token: string, detail?: string, views = 0, template = true): string {
  const tpl = imageToken(token, 1);
  const ref = imageToken(token, 2);
  const noun = kind === 'person' ? 'character' : kind;
  const more = Array.from({ length: views }, (_, i) => imageToken(token, 3 + i));
  const further = more.length ? ` ${more.join(', ')} ${more.length > 1 ? 'show' : 'shows'} further views of the same ${noun}.` : '';
  if (!template) return freeSheetPrompt(kind, tpl, ref, further, detail);
  const place = `Use ${tpl} strictly for the placement of the four views on a clean white background`;
  const style = `in the same style as ${ref}`;
  if (kind === 'product') {
    // Kein „logo“, kein „characteristic detail“: beides ließ FLUX Schrift und Plaketten erfinden
    return `${place}, ignoring the shape of its grey patches, and generate a product reference sheet of the product from ${ref}, `
      + `${style}. Arrange the four views from left to right: 1) front view, 2) three-quarter (45-degree) view, 3) back view, `
      + `4) large close-up of a detail that is clearly visible in ${ref}, such as its material, a seam or a fitting. Keep the shape, `
      + `proportions, colours and materials exactly as in ${ref} and copy every surface as it appears there.${further}`
      + `${detail ? ` Details not visible in ${ref}: ${detail}.` : ''} ${SHEET_LOOK}`;
  }
  if (kind === 'creature') {
    return `${place} in a 2 × 2 grid, ignoring the shape of its grey patches, and generate a creature reference sheet of the `
      + `creature from ${ref}, ${style}. Arrange the four views: 1) top left, full body front view, 2) top right, full body side view `
      + `in exact profile facing right, 3) bottom left, full body back view, 4) bottom right, head close-up in three-quarter view. `
      + `Keep the anatomy, body shape, colours and markings from ${ref} consistent across all views.${further}`
      + `${detail ? ` Details not visible in ${ref}: ${detail}.` : ''} ${SHEET_LOOK}`;
  }
  return `${place}, ignoring its body shapes and proportions, and generate a character reference sheet of the character `
    + `from ${ref}, ${style}. Arrange the four views from left to right matching the layout of ${tpl}: 1) full body frontal view, `
    + `2) full body back view, 3) medium shot from the waist up in three-quarter (45-degree) view, cropped by the bottom edge, `
    + `4) close-up of the head and shoulders with the face turned slightly to the right, the shoulders `
    + `continuing out of the bottom edge. Keep the identity, facial features, hair and body build from ${ref} consistent across all views.`
    + `${further}${detail ? ` The character is wearing ${detail}.` : ''} ${SHEET_LOOK}`;
}

/** Ohne Vorlage: Bild 1 ist eine weiße Fläche, Lage und Größe der Felder stehen nur im Text (Person: Variante A des Benchmarks). */
function freeSheetPrompt(kind: FigureKind, canvas: string, ref: string, further: string, detail?: string): string {
  const fill = `Use ${canvas} as an empty white canvas and fill it with`;
  if (kind === 'product') {
    return `${fill} a product reference sheet of the product from ${ref}, in the same style as ${ref}. Four views side by side from `
      + `left to right, each filling one quarter of the width: 1) front view, 2) three-quarter (45-degree) view, 3) back view, `
      + `4) large close-up of a detail that is clearly visible in ${ref}, such as its material, a seam or a fitting. Keep the shape, `
      + `proportions, colours and materials exactly as in ${ref}.${further}${detail ? ` Details not visible in ${ref}: ${detail}.` : ''} ${SHEET_LOOK}`;
  }
  if (kind === 'creature') {
    return `${fill} a creature reference sheet of the creature from ${ref}, in the same style as ${ref}, as a 2 × 2 grid of equal `
      + `cells: 1) top left, full body front view, 2) top right, full body side view in exact profile facing right, 3) bottom left, `
      + `full body back view, 4) bottom right, head close-up in three-quarter view. Keep the anatomy, body shape, colours and markings `
      + `from ${ref} consistent across all views.${further}${detail ? ` Details not visible in ${ref}: ${detail}.` : ''} ${SHEET_LOOK}`;
  }
  return `${fill} a character reference sheet of the character from ${ref}, in the same style as ${ref}. `
    + `Four views side by side from left to right, each filling one quarter of the width and the full height of the canvas: `
    + `1) full body frontal view from head to feet, 2) full body back view from head to feet, `
    + `3) medium shot from the waist up in three-quarter (45-degree) view, larger, cropped by the bottom edge, `
    + `4) close-up of the head and shoulders with the face turned slightly to the right, largest, the shoulders continuing out of the bottom edge. `
    + `Keep the identity, facial features, hair, body build and clothing from ${ref} consistent across all views.`
    + `${further}${detail ? ` The character is wearing ${detail}.` : ''} ${SHEET_LOOK}`;
}

/** Warum ein vorhandenes Bild nicht als Blatt einer neuen Figur taugt, sonst null; refs = Zahl der Referenzen, owner = Figur, die es schon nutzt. */
export function sheetProblem(status: string | undefined, refs: number, owner: string | null): string | null {
  if (status === undefined) return 'Sheet not found';
  if (status !== 'done') return 'The sheet is not finished yet or failed';
  if (owner) return `The sheet already belongs to figure "${owner}"`;
  // Szenen holen das Porträt als Referenz 1 des Blatts
  if (refs < 1) return 'The image is not a figure sheet (portrait missing)';
  return null;
}

/** Vorlage der Art, liegt neben den Beispielbildern; `sheet-<art>.<workflow>.png` geht vor (FLUX braucht scharfe Formen). */
export function templateFile(samplesDir: string, kind: FigureKind, workflow?: string): string {
  const own = workflow ? join(samplesDir, `sheet-${kind}.${workflow}.png`) : '';
  return own && existsSync(own) ? own : join(samplesDir, `sheet-${kind}.png`);
}

/** Bild ins Feld einpassen: ganz sichtbar, unverzerrt, mittig; abgerundet nach innen, damit es nie ins Nachbarfeld ragt. */
export function fitInto(w: number, h: number, p: SheetPanel): { left: number; top: number; width: number; height: number } {
  const s = Math.min(p.w / w, p.h / h);
  const width = Math.max(1, Math.floor(w * s));
  const height = Math.max(1, Math.floor(h * s));
  return { left: p.x + Math.floor((p.w - width) / 2), top: p.y + Math.floor((p.h - height) / 2), width, height };
}

/** Ein Foto je Feld zu einem Blatt auf Weiß. */
export async function composeSheet(kind: FigureKind, images: Buffer[]): Promise<Buffer> {
  if (images.length !== SHEET_PANELS[kind].length) throw new Error(`One photo per panel, ${SHEET_PANELS[kind].length} expected`);
  return composeCanvas(kind, SHEET_STEP, null, images.map((photo) => ({ photo })));
}

/** Blattgröße in 1/32-Schritten von 1920 × 1088: so trifft jede Feldkante (Raster 32) ganze Pixel. n = 32 ist das Grundblatt. */
const SHEET_STEP = 32;
export function sheetGrid(megapixels: number): { width: number; height: number; n: number } {
  const unit = (SHEET_SIZE.width / SHEET_STEP) * (SHEET_SIZE.height / SHEET_STEP);
  const n = Math.max(1, Math.floor(Math.sqrt((megapixels * 2 ** 20) / unit)));
  return { width: (SHEET_SIZE.width / SHEET_STEP) * n, height: (SHEET_SIZE.height / SHEET_STEP) * n, n };
}

/** Felder der Art auf einem Blatt der Stufe n. */
export function gridPanels(kind: FigureKind, n: number): SheetPanel[] {
  const s = (v: number) => (v / SHEET_STEP) * n;
  return SHEET_PANELS[kind].map((p) => ({ x: s(p.x), y: s(p.y), w: s(p.w), h: s(p.h) }));
}

/** Inhalt eines Felds: Foto (eingepasst auf Weiß), Ausschnitt eines fertigen Blatts oder null = leer für das Modell. */
export type PanelFill = { photo: Buffer } | { sheet: Buffer } | null;

/** Blatt der Stufe n: Grund (Vorlage, sonst Weiß) auf Blattgröße, darüber je Feld Foto oder Blatt-Ausschnitt. */
export async function composeCanvas(kind: FigureKind, n: number, base: Buffer | null, fills: PanelFill[]): Promise<Buffer> {
  const panels = gridPanels(kind, n);
  if (fills.length !== panels.length) throw new Error(`${panels.length} panels expected`);
  const size = { width: (SHEET_SIZE.width / SHEET_STEP) * n, height: (SHEET_SIZE.height / SHEET_STEP) * n };
  const ground = base ? sharp(await sharp(base).resize(size.width, size.height, { fit: 'fill' }).removeAlpha().png().toBuffer())
    : sharp({ create: { ...size, channels: 3, background: '#ffffff' } });
  const layers = (await Promise.all(fills.map(async (f, i) => {
    const p = panels[i] as SheetPanel;
    if (!f) return [];
    if ('sheet' in f) {
      const whole = await sharp(f.sheet).resize(size.width, size.height, { fit: 'fill' }).removeAlpha().png().toBuffer();
      return [{ input: await sharp(whole).extract({ left: p.x, top: p.y, width: p.w, height: p.h }).png().toBuffer(), left: p.x, top: p.y }];
    }
    const meta = await sharp(f.photo).metadata();
    const at = fitInto(meta.width ?? 1, meta.height ?? 1, p);
    // Feld erst weiß, damit von der Vorlage nichts neben dem Foto stehen bleibt
    return [{ input: { create: { width: p.w, height: p.h, channels: 3 as const, background: '#ffffff' } }, left: p.x, top: p.y },
      { input: await sharp(f.photo).resize(at.width, at.height, { fit: 'fill' }).removeAlpha().png().toBuffer(), left: at.left, top: at.top }];
  }))).flat();
  return sharp(await ground.composite(layers).png().toBuffer()).removeAlpha().png().toBuffer();
}

/** Ergebnis des Modells aufs Raster des Bild-1-Blatts bringen und die Felder keep (ab 0) pixelgenau daraus zurückkleben. */
export async function pasteBack(kind: FigureKind, keep: number[], canvasPng: Buffer, outPng: Buffer): Promise<Buffer> {
  const c = await sharp(canvasPng).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = (c.info.width * SHEET_STEP) / SHEET_SIZE.width;
  if (!Number.isInteger(n) || c.info.height !== (SHEET_SIZE.height / SHEET_STEP) * n) throw new Error(`Sheet ${c.info.width}x${c.info.height} is off the grid`);
  const meta = await sharp(outPng).metadata();
  const same = meta.width === c.info.width && meta.height === c.info.height;
  // Modelle runden auf ihr Latent-Raster (16/32), die Abweichung zum Blatt sind wenige Pixel
  const o = await (same ? sharp(outPng) : sharp(outPng).resize(c.info.width, c.info.height, { fit: 'fill', kernel: 'lanczos3' }))
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = o.data;
  const panels = gridPanels(kind, n);
  for (const i of keep) {
    const p = panels[i];
    if (!p) continue;
    for (let y = p.y; y < p.y + p.h; y++) {
      const a = (y * c.info.width + p.x) * 3;
      c.data.copy(out, a, a, a + p.w * 3);
    }
  }
  return sharp(out, { raw: { width: c.info.width, height: c.info.height, channels: 3 } }).png().toBuffer();
}

/** Nach einem Blatt-Lauf (params sheetKind, sheetKeep „1,3“ ab 1): Ausgabe aufs Raster, echte Felder aus Bild 1 zurück. */
export async function finishSheet(params: Record<string, unknown>, canvasPng: Buffer | null, outPng: Buffer): Promise<Buffer> {
  const kind = params.sheetKind;
  if (kind !== 'person' && kind !== 'creature' && kind !== 'product') return outPng;
  if (!canvasPng) throw new Error('Sheet canvas (image 1) missing');
  const keep = String(params.sheetKeep ?? '').split(',').filter(Boolean).map((s) => Number(s) - 1);
  return pasteBack(kind, keep, canvasPng, outPng);
}

const PANEL_SHOTS: Record<FigureKind, (ref: string) => string[]> = {
  person: () => ['full body frontal view from head to feet', 'full body back view from head to feet',
    'medium shot from the waist up in three-quarter (45-degree) view, cropped by the bottom edge',
    'close-up of the head and shoulders with the face turned slightly to the right, the shoulders continuing out of the bottom edge'],
  creature: () => ['full body front view', 'full body side view in exact profile facing right', 'full body back view', 'head close-up in three-quarter view'],
  product: (ref) => ['front view', 'three-quarter (45-degree) view', 'back view',
    `large close-up of a detail that is clearly visible in ${ref}, such as its material, a seam or a fitting`],
};
const PANEL_PLACE: Record<FigureKind, string[]> = {
  person: ['first panel from the left', 'second panel from the left', 'third panel from the left', 'fourth panel from the left'],
  creature: ['top left panel', 'top right panel', 'bottom left panel', 'bottom right panel'],
  product: ['first panel from the left', 'second panel from the left', 'third panel from the left', 'fourth panel from the left'],
};

/** Lücken füllen: Bild 1 ist das Blatt mit Fotos, filled = Felder (ab 0), die das Modell ergänzt; Rest wie sheetPrompt. → plan_figurenblatt Phase 3 */
export function fillPrompt(kind: FigureKind, token: string, filled: number[], detail?: string, views = 0, template = true): string {
  const sheet = imageToken(token, 1);
  const ref = imageToken(token, 2);
  const noun = kind === 'person' ? 'character' : kind;
  const shots = PANEL_SHOTS[kind](ref);
  const kept = PANEL_PLACE[kind].map((p, i) => (filled.includes(i) ? null : `the ${p}`)).filter((p): p is string => !!p);
  const more = Array.from({ length: views }, (_, i) => imageToken(token, 3 + i));
  const further = more.length ? ` ${more.join(', ')} ${more.length > 1 ? 'show' : 'shows'} further views of the same ${noun}.` : '';
  const layout = kind === 'creature' ? 'in a 2 × 2 grid' : 'side by side from left to right';
  const keepText = kept.length ? ` Keep ${kept.join(', ')} exactly as they are.` : '';
  const todo = filled.map((i) => `the ${PANEL_PLACE[kind][i]}: ${shots[i]}`).join('; ');
  const grey = template ? ' The grey shapes in the empty panels only mark the placement; ignore their body shapes and proportions.' : '';
  const keepId = kind === 'person' ? 'identity, facial features, hair, body build and clothing'
    : kind === 'creature' ? 'anatomy, body shape, colours and markings' : 'shape, proportions, colours and materials';
  const extra = detail ? (kind === 'person' ? ` The character is wearing ${detail}.` : ` Details not visible in ${ref}: ${detail}.`) : '';
  return `${sheet} is a ${noun} reference sheet with four panels ${layout}.${keepText} Fill the empty `
    + `${filled.length > 1 ? 'panels' : 'panel'} with the same ${noun} as in ${ref} and on the sheet, in the same style: ${todo}.${grey} `
    + `Keep the ${keepId} consistent across all panels.${further}${extra} Sharp focus, realistic textures, plain white background `
    + 'in the filled panels, no text or labels.';
}

/** Falsche Eingabe zum Blatt (400), kein Server-Fehler. */
export class SheetError extends Error {}

/** Ein Blatt-Auftrag, schon geprüft; views[i] null = Feld leer, redo = Feld (ab 0) eines fertigen Blatts neu. */
export interface SheetOrder {
  kind: FigureKind;
  map: WorkflowMap;
  portrait: ImageSource;
  extra: ImageSource[];
  views: (ImageSource | null)[];
  sheet?: ImageSource;
  redo?: { sheetId: string; panel: number };
  outfit: string;
  template: boolean;
  /** Größe des Laufs in MP; das Blatt bekommt die Rastergröße darunter (sheetGrid). */
  megapixels: number;
  /** Megapixel als Parameter mitgeben (Workflows mit Feld megapixels). */
  params: Record<string, ParamValue>;
}

export interface SheetDeps {
  samplesDir: string;
  read: (s: ImageSource) => Buffer;
  importImage: (png: Buffer, d: { workflow: string; prompt: string; refs: ImageSource[] }) => Promise<string>;
  /** Bild ablegen, liefert die Upload-ID. */
  saveInput: (png: Buffer) => Promise<string>;
  create: (req: GenerateRequest, meta: Record<string, ParamValue>) => Promise<string>;
}

/** Blatt als Galerie-Eintrag, Porträt als Referenz 1: fertiges Blatt, volle Fotos, Fotos mit Lücken, ein Feld neu oder ganz per Modell. */
export async function makeSheet(o: SheetOrder, d: SheetDeps): Promise<string> {
  const refs = [o.portrait, ...o.extra];
  // Ein Feld neu geht vor: Fotos und fertiges Blatt zählen dann nicht
  const views = o.redo ? [] : o.views;
  if (o.sheet && !o.redo) {
    const png = await sharp(d.read(o.sheet)).png().toBuffer();
    return d.importImage(png, { workflow: SHEET_IMPORT, prompt: SHEET_UPLOADED, refs });
  }
  const panels = SHEET_PANELS[o.kind].length;
  if (views.length && views.length !== panels) throw new SheetError(`One entry per panel, ${panels} needed (null = empty)`);
  const photos = views.filter((v): v is ImageSource => !!v);
  if (views.length && photos.length === panels) {
    return d.importImage(await composeSheet(o.kind, photos.map(d.read)), { workflow: SHEET_IMPORT, prompt: 'Blatt aus Fotos', refs });
  }
  if (views.length && !photos.length) throw new SheetError('No photo in any panel; leave views out to render the whole sheet');
  const token = o.map.refs?.token ?? '';
  const { n } = sheetGrid(o.megapixels);
  const base = o.template ? readFileSync(templateFile(d.samplesDir, o.kind, o.map.name)) : null;
  let fills: PanelFill[] = Array.from({ length: panels }, () => null);
  let prompt: string;
  if (o.redo) {
    if (!Number.isInteger(o.redo.panel) || o.redo.panel < 0 || o.redo.panel >= panels) throw new SheetError(`panel: 1 to ${panels}`);
    const old = d.read({ kind: 'output', id: o.redo.sheetId });
    fills = fills.map((_, i) => (i === o.redo?.panel ? null : { sheet: old }));
    prompt = fillPrompt(o.kind, token, [o.redo.panel], o.outfit, o.extra.length, o.template);
  } else if (photos.length) {
    fills = views.map((v) => (v ? { photo: d.read(v) } : null));
    prompt = fillPrompt(o.kind, token, fills.flatMap((f, i) => (f ? [] : [i])), o.outfit, o.extra.length, o.template);
  } else {
    prompt = sheetPrompt(o.kind, token, o.outfit, o.extra.length, o.template);
  }
  const canvas = await composeCanvas(o.kind, n, base, fills);
  const keep = fills.flatMap((f, i) => (f ? [String(i + 1)] : [])).join(',');
  return d.create(
    { workflow: o.map.name, prompt, params: o.params, images: [{ kind: 'upload', id: await d.saveInput(canvas) }, ...refs] },
    { sheetKind: o.kind, sheetKeep: keep },
  );
}

export interface SceneFigure {
  name: string;
  kind: FigureKind;
}

/** Szene aus Figuren: Bild 1 leere Fläche, je Figur Porträt + Blatt (Bild 2/3, 4/5 …), danach weitere Bilder. */
export function scenePrompt(figures: SceneFigure[], token: string, extra: number, scene: string): string {
  const roles = figures.map((f, i) => {
    const [a, b] = [imageToken(token, 2 + 2 * i), imageToken(token, 3 + 2 * i)];
    return f.kind === 'person' ? `${a} and ${b} show ${f.name} (portrait and character sheet of the same person).`
      : f.kind === 'creature' ? `${a} and ${b} show the creature ${f.name} (portrait and reference sheet of the same creature).`
      : `${a} and ${b} show the product ${f.name} (packshot and product sheet of the same product).`;
  });
  const first = 2 + 2 * figures.length;
  const more = Array.from({ length: extra }, (_, i) => imageToken(token, first + i));
  return [
    `Create a new photo on the empty grey canvas ${imageToken(token, 1)}; no grey canvas remains.`,
    ...roles,
    'Keep every identity exactly: people keep the same face, hair, eye colour, skin details, accessories and clothing; '
      + (figures.some((f) => f.kind === 'creature') ? 'creatures keep the same anatomy, colours and markings; ' : '')
      + 'products keep the same shape, proportions, colours, materials and logo.',
    ...(more.length ? [`Further references: ${more.join(', ')}.`] : []),
    `Scene: ${scene}`,
  ].join(' ');
}
