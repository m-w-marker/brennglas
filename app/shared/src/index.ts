export type InputType = 'string' | 'int' | 'float' | 'bool' | 'enum' | 'image' | 'video';
export type ParamValue = string | number | boolean;
/** Anzeigetext: einfach oder je Sprache. */
export type Text = string | { de: string; en: string };

/** Ein Formularfeld; InputSpec setzt es zusätzlich in einen Node des Graphen. */
export interface FieldSpec {
  type: InputType;
  default?: ParamValue;
  random?: boolean;
  min?: number;
  max?: number;
  options?: string[];
  /** Anzeige je Option; ohne Eintrag steht der Wert selbst da. */
  optionLabels?: Record<string, Text>;
  /** Hinweis unter der Auswahl, solange diese Option gewählt ist. */
  optionHints?: Record<string, Text>;
  /** Anzeige im Formular; ohne Angabe der Schlüssel. */
  label?: Text;
  placeholder?: Text;
  /** Erklärung, die immer unter dem Feld steht (der Platzhalter verschwindet, sobald etwas drinsteht). */
  hint?: Text;
  /** Feste Stufen statt freier Zahl, z. B. Fast Draft / Balanced / High Quality. */
  presets?: { label: Text; value: number }[];
  /** Einheit hinter Zahlen und Stufen, z. B. MP. */
  unit?: string;
  /** Obergrenze zusätzlich als Vielfaches der langen Kante des Eingangsbilds (Hochskalieren). */
  maxFactor?: number;
  step?: number;
  /** Landet im einklappbaren Bereich „Erweitert“. */
  advanced?: boolean;
  /** Setzt nur das Backend, nicht im Formular. */
  hidden?: boolean;
  /** Bild darf fehlen (das Backend nimmt den Node samt Kanten heraus), Text darf leer sein. */
  optional?: boolean;
  /** Auswahl = LoRAs dieses Modells aus `models/loras.json`, füllt das Backend beim Laden (→ plan_loras). */
  loras?: string;
  /** Trigger-Wort je Option; das Backend hängt es an den Prompt, solange die LoRA an ist. */
  triggers?: Record<string, string>;
  /** Nur sichtbar, solange dieses Bool-Feld an ist. */
  showIf?: string;
  /** Wird beim Wechsel dieses Felds (einer LoRA-Auswahl) mit deren Trigger vorbelegt. */
  fillFrom?: string;
  /** Nur am Prompt: Vorlagen zum Vorbefüllen (→ plan_prompt_vorlagen). */
  templates?: PromptTemplate[];
  /** Nur an Video-Feldern: was das Video abdecken muss (Feldnamen der Map), geprüft vor dem Rechnen. */
  cover?: VideoCover;
  /** Zahl ist ein Frame dieses Video-Felds (ab 0, Bildrate der Quelle); die Oberfläche holt ihn ins Bildfeld `frameTo`. */
  frameOf?: string;
  frameTo?: string;
  /** Verborgen: Bildrate dieses Video-Felds, setzt das Backend vor dem Rechnen. */
  fpsOf?: string;
  /** Verborgen: Megapixel des Größen-Nodes, setzt das Backend (→ fit-size.ts). */
  fit?: SizeFit;
}

/** from: Bildfeld oder Format-Auswahl; area: höchstens so viele Pixel nach dem Runden; short: solange Bool-Feld `if` an ist, höchstens `max` an der kurzen Kante. */
export interface SizeFit {
  from: string;
  area: number;
  short?: { if: string; max: number };
}

/** startFrame: Feld mit dem Start-Frame, length: Feld in Sekunden, margin: Zugabe des Modells (H3 rundet die Länge auf); audioIf: Bool-Feld, das eine Tonspur verlangt. */
export interface VideoCover {
  startFrame?: string;
  length?: string;
  margin?: number;
  audioIf?: string;
}

/** Deckt das Video Start + Länge + Zugabe? need/have ab dem Start, latest = spätester passender Start-Frame (−1: Video zu kurz). */
export function coverFit(o: { frame: number; fps: number; duration: number; length: number; margin: number }): { ok: boolean; need: number; have: number; latest: number } {
  const start = o.frame / o.fps;
  const need = o.length + o.margin;
  return { ok: start + need <= o.duration + 0.01, need, have: o.duration - start, latest: Math.floor((o.duration + 0.01 - need) * o.fps) };
}

/** Text englisch, Stellen zum Ersetzen in [eckigen Klammern]; Name und Hinweis je Sprache. */
export interface PromptTemplate {
  label: { de: string; en: string };
  hint: { de: string; en: string };
  text: string;
  /** Nur H3: füllt das Feld „Ton“ mit, ohne Geräusche bleibt H3 stumm. */
  sound?: string;
}

export interface InputSpec extends FieldSpec {
  node: string;
  field: string;
}

export interface OutputSpec {
  node: string;
  optional?: boolean;
}

/** Weitere Bilder nach dem Hauptbild; das Backend hängt je Bild einen LoadImage-Node an. */
export interface RefSpec {
  max: number;
  /** Mindestzahl, z. B. 1 für das Endbild bei Start + Ende. */
  min?: number;
  /** Schreibweise im Prompt: {n} = Bildnummer ab 1 (<Picture {n}>, <image{n}>), {i} = ab 0 (<ref_image_{i}>); leer = nicht im Prompt. */
  token: string;
  /** Referenzen vor dem Hochladen auf höchstens so viele Pixel verkleinern (Qwen kodiert sie sonst in voller Größe). */
  maxPixels?: number;
  /** Alle Referenzen zusammen höchstens so viele Pixel; viele Referenzen werden je kleiner (KV-Cache wächst mit der Summe). */
  totalPixels?: number;
  /** Je Ziel-Node: Feld = prefix + (start + i), z. B. images.image_2 – oder ein festes Feld bei max 1. */
  targets: ({ node: string; prefix: string; start: number } | { node: string; field: string })[];
}

export interface WorkflowMap {
  name: string;
  label: Text;
  /** Beschriftung des Absende-Knopfs. */
  submit?: Text;
  inputs: Record<string, InputSpec>;
  refs?: RefSpec;
  outputs: Record<string, OutputSpec>;
  /** video: ein Job aus vielen Blöcken, Quelle und Ziel sind Ordner (→ plan_video_upscale). text: liefert nur Text, ohne Galerie. */
  kind?: 'video' | 'text';
  /** Felder des Jobs selbst, nicht des Graphen – z. B. Quell- und Zielordner. */
  job?: Record<string, FieldSpec>;
  /** kind video: Blockgröße = budget / (Quell-MP × Faktor), auf Vielfache von step; context = Vorlauf-Frames je Block (→ plan_upscaler_neu). */
  blocks?: { budget: number; context: number; step?: number };
  /** Bild-Hochskalieren: Ziel über `above` px läuft zweistufig in Kacheln (→ plan_upscaler_neu Phase 4). */
  tiles?: { above: number };
}

export type Mode = 't2i' | 'edit' | 'upscale' | 'video' | 't2v' | 'i2v' | 'flf2v' | 'l2v' | 'v2v' | 'prompt' | 'cutout' | 'interp';

export interface ModelLicense {
  name: string;
  url: string;
  /** yes = frei, limited = mit Bedingungen, no = nicht kommerziell. */
  commercial: 'yes' | 'limited' | 'no';
  summary: Text;
  /** Antragsformular für Gebiete, die die Lizenz ausschließt (H3); solche Modelle installiert nur ein eigener Schritt. */
  request?: string;
}

/** Inhalt einer app/models/<id>.model.json. */
export interface ModelSpec {
  id: string;
  /** Anzeigename; Produktnamen als Text, ein Gattungsname je Sprache. */
  name: Text;
  short: string;
  vendor: string;
  order: number;
  /** Nur im privaten Repo: der Export ins öffentliche lässt Modell, Workflows und nur hiervon genutzte Downloads weg. */
  private?: boolean;
  /** Im Installer als Empfehlung markiert, per „rec“ wählbar. */
  recommended?: boolean;
  modes: Partial<Record<Mode, string>>;
  /** In Klammern hinter dem Namen im Dropdown: was das Modell ist, ein bis zwei Wörter. */
  hint?: Text;
  /** Erkennung eigener LoRAs: ein Schlüssel passt auf key (RegExp), seine lora_A/down-Matrix ist width breit. */
  lora?: { key: string; width: number };
  license: ModelLicense;
  bench?: ModelBench;
}

/** Eigene Laufzeiten, Schlüssel aus statKey: Median in ms und Zahl der Läufe. */
export type DurationStats = Record<string, { ms: number; n: number }>;

/** Schlüssel der Laufzeit-Statistik: Workflow, Stufe aus benchStage, +pe mit Prompt-Erweiterung. */
export const statKey = (workflow: string, stage: string | undefined, enhanced: boolean): string =>
  `${workflow}${stage === undefined ? '' : `@${stage}`}${enhanced ? '+pe' : ''}`;

/** Stufe eines Laufs: Bild „2“ bzw. mit mehreren Eingangsbildern „2·3img“, Video „720p·5s“; sonst keine. → plan_modellhilfe Phase 2 */
export function benchStage(params: Record<string, ParamValue | undefined>, images = 0): string | undefined {
  const { megapixels: mp, size, duration } = params;
  if (typeof mp === 'number') return `${mp}${images > 1 ? `·${images}img` : ''}`;
  // H3 trägt in size einen Flächenfaktor ≤ 1, die Video-Upscaler haben keine Länge: beide ohne Stufe
  if (typeof size === 'number' && Number.isInteger(size) && size >= 128 && typeof duration === 'number') return `${size}p·${duration}s`;
  return undefined;
}

/** Umkehrung von benchStage für die Beschriftung. */
export function parseStage(stage: string): { mp?: number; images?: number; size?: number; duration?: number } | null {
  const img = /^([\d.]+)(?:·(\d+)img)?$/.exec(stage);
  if (img) return { mp: Number(img[1]), ...(img[2] ? { images: Number(img[2]) } : {}) };
  const vid = /^(\d+)p·([\d.]+)s$/.exec(stage);
  return vid ? { size: Number(vid[1]), duration: Number(vid[2]) } : null;
}

/** Gemessen auf RTX 3090 (plan_modellhilfe.md Phase 1): Tempo je Modus als Faktor, FLUX Text to Image 2 MP = 1. */
export interface ModelBench {
  speed: Partial<Record<Mode, number>>;
  /** Mit Prompt-Erweiterung, wo der Modus sie hat. */
  speedEnhanced?: Partial<Record<Mode, number>>;
  /** Andere Stufen, Schlüssel wie benchStage („1“, „4“, „2·3img“, „1080p·5s“ …). */
  speedAt?: Record<string, { speed: Partial<Record<Mode, number>>; speedEnhanced?: Partial<Record<Mode, number>> }>;
  /** Stufe von speed/speedEnhanced; fehlt sie, gilt 2 MP, ohne speedAt jede Stufe. */
  stage?: string;
  /** Woran der Faktor gemessen ist, wenn nicht 2 MP (Video: Auflösung, Länge). */
  basis?: Text;
  /** Empfohlener Arbeitsspeicher für 12–16-GB-Karten. */
  ramGB: number;
  /** Aus gemessener RAM-Belegung abgeleitet (plan_installer.md Phase 4); fehlt = Schätzung ohne Messung. */
  ramMeasured?: boolean;
}

/** Eintrag der Warteschlange: laufend zuerst, dann wartend in Ausführungsreihenfolge. */
export interface QueueItem {
  generation: Generation;
  state: 'running' | 'waiting';
  /** Wartet in ComfyUI und steht nicht schon vorn. */
  canFront: boolean;
}

/** Speicher laut ComfyUI /system_stats, in Bytes; vram null ohne GPU. */
/** Pfade für den MCP-Eintrag in Claude Desktop / Claude Code: das laufende Node und der MCP-Server. */
export interface ClaudeConfig {
  node: string;
  script: string;
}

export interface MemoryStats {
  vram: { used: number; total: number } | null;
  ram: { used: number; total: number };
  /** GPU-Last in %, null ohne nvidia-smi. */
  gpu?: number | null;
}

export interface ModelInfo extends ModelSpec {
  /** Fehlende Dateien als ordner/datei; null = ComfyUI nicht erreichbar, unbekannt. */
  missing: string[] | null;
  /** Download-Link je Datei (ordner/datei) aus models/downloads.json. */
  downloads: Record<string, string>;
  /** Lizenz im Backend bestätigt; Modelle mit license.request laufen nur damit, auch über Claude. */
  licenseAck: boolean;
}

export interface WorkflowInfo {
  name: string;
  label: Text;
  submit?: Text;
  kind?: 'video' | 'text';
  /** Sichtbare Felder: bei Video erst die des Jobs, dann die des Graphen. */
  inputs: Record<string, FieldSpec>;
  /** Höchstzahl der Referenzbilder zusätzlich zum Hauptbild. */
  refs: number;
  refToken?: string;
}

export type GenStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface Generation {
  id: string;
  workflow: string;
  status: GenStatus;
  prompt: string;
  expandedPrompt: string | null;
  params: Record<string, ParamValue>;
  parentId: string | null;
  hasInput: boolean;
  /** Ergebnis ist ein Video (/api/images/:id/video); preview und thumb zeigen einen Frame daraus. */
  video: boolean;
  /** Referenzbilder, abrufbar unter /api/images/:id/ref/1 … */
  refCount: number;
  width: number | null;
  height: number | null;
  error: string | null;
  favorite: boolean;
  durationMs: number | null;
  createdAt: string;
  /** Teil einer Serie (mehrere Varianten auf einen Klick), index ab 1. */
  series: SeriesRef | null;
}

export interface SeriesRef {
  id: string;
  index: number;
  size: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: number | null;
}

export interface GenerateRequest {
  workflow: string;
  /** Pflicht nur, wenn die Map ein Feld prompt hat. */
  prompt?: string;
  params?: Record<string, ParamValue>;
  /** Bild 1 wird bearbeitet, weitere sind Referenzen (im Prompt per RefSpec.token, z. B. <Picture n>). */
  images?: ImageSource[];
  series?: SeriesRef;
  /** Figuren-IDs: neue Szene auf leerer Fläche, je Figur Porträt + Blatt als Referenz; images kommen danach. → plan_referenz */
  figures?: string[];
  /** Seitenverhältnis der Szene (Breite/Höhe), nur mit figures; Standard 16:9. */
  aspect?: number;
}

/** upload: POST /api/upload · output: Ergebnis eines Jobs (Kette), bei einem Video Frame `frame` (Standard 0, gezählt wie Start bei Video zu Video) ·
 *  input: Eingabebild n eines Jobs, 0 = Hauptbild · blank: leere graue Fläche im Seitenverhältnis Breite/Höhe, als Bild 1 einer neuen Szene aus Referenzen ·
 *  video: Frame `frame` (Standard 0) eines Videos; source wie beim Video-Feld (Upload-ID aus /api/upload, auch Galerie-ID). */
export type ImageSource =
  | { kind: 'upload'; id: string }
  | { kind: 'output'; id: string; frame?: number }
  | { kind: 'video'; source: string; frame?: number }
  | { kind: 'input'; id: string; index: number }
  | { kind: 'blank'; aspect: number };

/** person = menschenähnliche Figur (auch Cartoon, humanoides Monster), creature = Wesen ohne Menschengestalt. */
export type FigureKind = 'person' | 'creature' | 'product';

export interface SheetPanel {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Galerie-Etikett der Blätter ohne Modell-Lauf (kein Modell, keine Lizenz); Prompt „Eigenes Blatt“ = selbst hochgeladen. */
export const SHEET_IMPORT = 'sheet';
export const SHEET_UPLOADED = 'Eigenes Blatt';

/** Selbst hochgeladenes Blatt: kann anders aufgebaut sein als das Raster, darum kein Feld neu rechnen. */
export const uploadedSheet = (g: { workflow: string; prompt: string } | null | undefined): boolean =>
  g?.workflow === SHEET_IMPORT && g.prompt === SHEET_UPLOADED;

/** Blatt-Raster: 2 MP in 16:9 im 32er-Raster, damit die Edit-Workflows die Vorlage nicht skalieren. → plan_figurenblatt */
export const SHEET_SIZE = { width: 1920, height: 1088 } as const;

/** Felder je Art in der Reihenfolge des Prompts; Vorlage, Zusammensetzen und Zurückkleben nutzen dieselben Maße. */
export const SHEET_PANELS: Record<FigureKind, readonly SheetPanel[]> = {
  // Ganzkörper vorn, Ganzkörper Rücken, halbnah 45°, Kopf nah leicht gedreht
  person: [{ x: 0, y: 0, w: 384, h: 1088 }, { x: 384, y: 0, w: 384, h: 1088 }, { x: 768, y: 0, w: 576, h: 1088 }, { x: 1344, y: 0, w: 576, h: 1088 }],
  // vorn, Seite, Rücken, Kopf nah
  creature: [{ x: 0, y: 0, w: 960, h: 544 }, { x: 960, y: 0, w: 960, h: 544 }, { x: 0, y: 544, w: 960, h: 544 }, { x: 960, y: 544, w: 960, h: 544 }],
  // vorn, 45°, Rücken, Detail
  product: [{ x: 0, y: 0, w: 448, h: 1088 }, { x: 448, y: 0, w: 448, h: 1088 }, { x: 896, y: 0, w: 448, h: 1088 }, { x: 1344, y: 0, w: 576, h: 1088 }],
};

/** Weitere Fotos derselben Figur als Referenzen neben dem Porträt. */
export const MAX_EXTRA_VIEWS = 4;

/** Blatt auf der Vorlage oder frei auf Weiß; FLUX übernahm Kopf- und Stoffformen der Vorlage (Benchmark 23.11.2026, plan_figurenblatt). */
export const sheetTemplateDefault = (workflow: string): boolean => workflow !== 'flux3-edit';

/** Gleichbleibende Figur oder gleichbleibendes Produkt: das Porträt ist Referenz 1 des Blatt-Jobs. → plan_referenz */
export interface Figure {
  id: string;
  name: string;
  kind: FigureKind;
  sheetId: string;
  /** Der Blatt-Job; fehlt, wenn er aus der Datenbank verschwunden ist. */
  sheet: Generation | null;
  createdAt: string;
}

/** Blatt rechnen (Vorschau), ohne schon eine Figur anzulegen. Vorrang: sheet, dann views, sonst rechnet das Modell. */
export interface FigureSheetRequest {
  kind: FigureKind;
  /** Porträt bzw. Packshot; bleibt Referenz 1 des Blatts und geht so in jede Szene. */
  portrait: ImageSource;
  /** Edit-Workflow, der das Blatt rechnet. */
  workflow: string;
  /** Person: Kleidung in allen Ansichten · Kreatur und Produkt: Details, die das Foto nicht zeigt (z. B. die Rückseite). */
  outfit?: string;
  /** Mit Vorlage (Raster aus Puppen) oder frei auf weißer Fläche; fehlt es, gilt sheetTemplateDefault. */
  template?: boolean;
  /** Weitere Fotos derselben Figur als Referenzen, höchstens MAX_EXTRA_VIEWS. */
  extra?: ImageSource[];
  /** Ein Foto je Feld in der Reihenfolge von SHEET_PANELS, null = leer: das Modell ergänzt leere Felder, die Fotos bleiben pixelgenau. */
  views?: (ImageSource | null)[];
  /** Ein Feld (ab 1) eines fertigen Blatts neu rechnen, die übrigen bleiben pixelgenau; Porträt und weitere Ansichten wie dort, wenn sie fehlen. */
  redo?: { sheetId: string; panel: number };
  /** Fertiges Blatt (eigene Collage), wird unverändert übernommen. */
  sheet?: ImageSource;
}

/** Figur speichern: aus einer fertigen Vorschau (sheetId) oder in einem Zug, dann wird das Blatt erst gerechnet. */
export type FigureRequest = { name: string } & ({ kind: FigureKind; sheetId: string } | FigureSheetRequest);

export interface GenerationFilter {
  q?: string;
  favorite?: boolean;
  /** Nur diese Workflows (Modell- oder Art-Filter der Galerie); leer = nichts. */
  workflows?: string[];
  /** Diese Workflows ausblenden (Art „Bilder“ = alles außer Video). */
  notWorkflows?: string[];
}

export interface UploadResult {
  inputId: string;
  width: number;
  height: number;
}

export interface Health {
  comfy: boolean;
  queueRunning: number;
  queuePending: number;
}

export type SseEvent =
  | { type: 'status'; id: string; status: GenStatus }
  | { type: 'progress'; id: string; value: number; max: number; stage: string | null; pass?: number; passes?: number }
  /** Zwischenbild des Samplers als data-URL, nur für den laufenden Job. */
  | { type: 'preview'; id: string; url: string }
  | { type: 'done'; generation: Generation }
  | { type: 'error'; id: string; error: string }
  | { type: 'comfy'; connected: boolean }
  | { type: 'queue'; remaining: number }
  | { type: 'favorite'; id: string; favorite: boolean }
  | { type: 'deleted'; id: string }
  /** Eine Figur wurde angelegt, geändert oder gelöscht (auch per MCP). */
  | { type: 'figures' };

/** Bildbearbeitung → plan_bildbearbeitung: Projekt = Ebenen mit Quellen, gespeichert in den params des Ergebnisses. */
export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'color-dodge'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];
/** Obergrenze je Ebene und Arbeitsfläche, etwa ein generiertes Bild (2048²); größere Fotos werden beim Laden verkleinert. */
export const EDIT_MAX_PIXELS = 2048 * 2048;
export const EDIT_MAX_LAYERS = 40;
/** project = Ebenen-Pixel im Ordner des Projekts (nur in Projektdateien, nie in Galerie-Einträgen). */
export type LayerSource = { kind: 'output' | 'input' | 'project'; id: string };
/** Einstellungsebene, wirkt auf alles darunter: Farbton −180 … 180°, Sättigung und Helligkeit −1 … 1; Tonwerte auf 0 … 255, Gamma 0,1 … 10. */
export type Adjust =
  | { type: 'hsl'; hue: number; saturation: number; lightness: number }
  | { type: 'levels'; black: number; white: number; gamma: number };
export const ADJUST_DEFAULT = {
  hsl: { type: 'hsl', hue: 0, saturation: 0, lightness: 0 },
  levels: { type: 'levels', black: 0, white: 255, gamma: 1 },
} as const satisfies Record<Adjust['type'], Adjust>;

/** Je Kanal auf 0 … 1: out = (slope · in + intercept) ^ exponent, danach auf 0 … 1 begrenzt (wie feComponentTransfer linear, dann gamma). */
export interface Transfer { slope: number; intercept: number; exponent: number }
/** Tonwerte: Schwarzpunkt → 0, Weißpunkt → 1, Gamma > 1 hellt die Mitteltöne auf. */
export function levelsTransfer(a: { black: number; white: number; gamma: number }): Transfer {
  const span = (a.white - a.black) / 255;
  return { slope: 1 / span, intercept: -a.black / 255 / span, exponent: 1 / a.gamma };
}
/** Helligkeit wie in Bildprogrammen: +1 = weiß, −1 = schwarz, dazwischen linear zum Ziel gemischt. */
export function lightnessTransfer(l: number): Transfer {
  return l >= 0 ? { slope: 1 - l, intercept: l, exponent: 1 } : { slope: 1 + l, intercept: 0, exponent: 1 };
}
export const applyTransfer = (f: Transfer, v: number): number => Math.min(1, Math.max(0, Math.min(1, Math.max(0, f.slope * v + f.intercept)) ** f.exponent));

function parseAdjust(raw: unknown): Adjust | null {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  if (o.type === 'hsl') return { type: 'hsl', hue: num(o.hue, 0, -180, 180), saturation: num(o.saturation, 0, -1, 1), lightness: num(o.lightness, 0, -1, 1) };
  if (o.type !== 'levels') return null;
  const black = Math.round(num(o.black, 0, 0, 253));
  return { type: 'levels', black, white: Math.round(num(o.white, 255, black + 2, 255)), gamma: num(o.gamma, 1, 0.1, 10) };
}
export interface EditLayer {
  kind: 'image' | 'fill' | 'adjust';
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  /** Lage der Ebene auf der Arbeitsfläche in Pixeln, gespiegelt wird in ihrem eigenen Rahmen. */
  x: number;
  y: number;
  scale: number;
  flip: boolean;
  /** Nur Farbfläche. */
  color?: string;
  /** Nur Bildebene. */
  src?: LayerSource;
  /** Nur Einstellungsebene. */
  adjust?: Adjust;
  /** Nur Einstellungsebene: wirkt allein auf die Bild- oder Farbebene direkt darunter (Schnittmaske). */
  clip?: boolean;
  /** Ebenenmaske als Upload (Deckkraft = sichtbar); bei Bildebenen in deren Pixeln, sonst in Größe der Arbeitsfläche. */
  mask?: LayerMask;
}
export type LayerMask = { kind: 'input' | 'project'; id: string };
export interface EditProject { width: number; height: number; layers: EditLayer[] }

/** Fremde Daten (Request, alter Galerie-Eintrag): unbrauchbare Ebenen fallen weg, Werte werden begrenzt; null = keine Arbeitsfläche.
 *  inProject: Quellen im Projektordner erlaubt (Projektdatei); ein Galerie-Eintrag darf nicht darauf zeigen. */
export function parseEditProject(raw: unknown, inProject = false): EditProject | null {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const size = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 8192 ? v : null);
  const width = size(o.width);
  const height = size(o.height);
  if (width === null || height === null || width * height > EDIT_MAX_PIXELS) return null;
  const num = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  const idOk = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f-]{36,64}$/.test(id);
  // Kaputte Maske fällt weg, die Ebene bleibt (sichtbar wie ohne Maske)
  const maskOf = (m: unknown): { mask: LayerMask } | null => {
    const r = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
    return (r.kind === 'input' || (inProject && r.kind === 'project')) && idOk(r.id) ? { mask: { kind: r.kind, id: r.id } } : null;
  };
  const layers = (Array.isArray(o.layers) ? o.layers : []).slice(0, EDIT_MAX_LAYERS).flatMap((x): EditLayer[] => {
    const l = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const base = {
      name: typeof l.name === 'string' ? l.name.slice(0, 80) : '',
      visible: l.visible !== false,
      opacity: num(l.opacity, 1, 0, 1),
      blend: BLEND_MODES.includes(l.blend as BlendMode) ? (l.blend as BlendMode) : 'normal',
      x: num(l.x, 0, -1e5, 1e5),
      y: num(l.y, 0, -1e5, 1e5),
      scale: num(l.scale, 1, 0.01, 20),
      flip: l.flip === true,
      ...(maskOf(l.mask) ?? {}),
    };
    if (l.kind === 'adjust') {
      const adjust = parseAdjust(l.adjust);
      return adjust ? [{ kind: 'adjust', ...base, adjust, ...(l.clip === true ? { clip: true } : {}) }] : [];
    }
    if (l.kind === 'fill') return [{ kind: 'fill', ...base, color: typeof l.color === 'string' && /^#[0-9a-f]{6}$/i.test(l.color) ? l.color : '#ffffff' }];
    const s = (l.src && typeof l.src === 'object' ? l.src : {}) as Record<string, unknown>;
    if (l.kind !== 'image' || (s.kind !== 'output' && s.kind !== 'input' && !(inProject && s.kind === 'project')) || !idOk(s.id)) return [];
    return [{ kind: 'image', ...base, src: { kind: s.kind, id: s.id } }];
  });
  return { width, height, layers };
}

/** Zeitstrahl im Schnitt: Shot k beginnt, wo das bisher Zusammengesetzte endet, minus seiner Blende (wie der xfade-Offset). */
export function cutTimeline(lengths: number[], blends: number[]): { starts: number[]; total: number } {
  const starts: number[] = [];
  let at = 0;
  lengths.forEach((l, k) => {
    if (k) at -= blends[k - 1] ?? 0;
    starts.push(at);
    at += l;
  });
  return { starts, total: at };
}
/** Derselbe Zeitstrahl in ganzen Bildern des Films: Anfang und Ende je Shot gerundet, nicht seine Länge – sonst wandert jeder
 *  harte Schnitt um ein Rundungsbild weiter (→ plan_abnahme_nacharbeit S-04). Ein Shot hat end − first Bilder. */
export function cutFrames(lengths: number[], blends: number[], fps: number): { first: number[]; end: number[] } {
  const { starts } = cutTimeline(lengths, blends);
  return { first: starts.map((s) => Math.round(s * fps)), end: starts.map((s, k) => Math.round((s + (lengths[k] ?? 0)) * fps)) };
}
/** Welcher Shot zur Zeit t läuft und wie weit er ist; in einer Blende der spätere, außerhalb an den Rand geklemmt. */
export function cutLocate(starts: number[], lengths: number[], t: number): { i: number; local: number } | null {
  if (!starts.length) return null;
  let i = 0;
  starts.forEach((s, k) => { if (t >= s) i = k; });
  return { i, local: Math.min(Math.max(0, t - (starts[i] as number)), lengths[i] as number) };
}

/** Live-Wiedergabe zur Filmzeit t: welche Clips ein Element brauchen (live = läuft, sonst in höchstens ahead Sekunden fällig, also
 *  vorladen) und wie weit eine Blende ist (p 0 → 1, a = der frühere Clip); local = Sekunde im Clip. */
export function cutPlayAt(starts: number[], lengths: number[], t: number, ahead = 1.5): {
  slots: { i: number; local: number; live: boolean }[];
  blend: { a: number; b: number; p: number } | null;
} {
  const slots: { i: number; local: number; live: boolean }[] = [];
  let blend: { a: number; b: number; p: number } | null = null;
  starts.forEach((s, i) => {
    const end = s + (lengths[i] ?? 0);
    const last = i === starts.length - 1;
    if (t >= s - ahead && (t < end || (last && t <= end))) slots.push({ i, local: Math.min(Math.max(0, t - s), lengths[i] ?? 0), live: t >= s });
    const next = starts[i + 1];
    if (next !== undefined && t >= next && t < end) blend = { a: i, b: i + 1, p: (t - next) / (end - next) };
  });
  return { slots, blend };
}

/** Musik für die Live-Wiedergabe: nur hochgeladene Dateien (Inhalts-Hash im Datenordner), nie ein beliebiger Pfad. */
export const AUDIO_NAME = /^[0-9a-f]{32}\.(mp3|wav|m4a|aac|flac|ogg)$/;
export function audioName(path: string): string | null {
  const name = path.split(/[\\/]/).pop() ?? '';
  return AUDIO_NAME.test(name) ? name : null;
}

/** Ausschnitt eines Shots im Schnitt: start/end in Sekunden der Quelle (end null = bis zum Ende), rückwärts von hinten gezählt. */
export interface CutRange { start: number; end: number | null; duration: number; speed: number; reverse: boolean }
/** Shot an Sekunde local seiner Filmzeit teilen: zwei Ausschnitte derselben Quelle in Filmreihenfolge; ein Teil unter 0,1 s → null. */
export function cutSplit(s: CutRange, local: number): [{ start: number; end: number | null }, { start: number; end: number | null }] | null {
  const end = s.end ?? s.duration;
  const src = Math.round((s.reverse ? end - local * s.speed : s.start + local * s.speed) * 1000) / 1000;
  if (!(src - s.start >= 0.1 && end - src >= 0.1)) return null;
  const head = { start: s.start, end: src };
  const tail = { start: src, end: s.end };
  return s.reverse ? [tail, head] : [head, tail];
}
/** Rand eines Shots im Zeitstrahl um dx Sekunden Filmzeit ziehen (rechts positiv); rückwärts ist der linke Rand das Ende der Quelle. */
export function cutTrim(s: CutRange, edge: 'l' | 'r', dx: number): { start: number; end: number | null } {
  const end = s.end ?? s.duration;
  const v = dx * s.speed;
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const newStart = (x: number) => ({ start: ms(Math.min(Math.max(0, x), end - 0.1)), end: s.end });
  const newEnd = (x: number) => {
    const e = ms(Math.min(Math.max(s.start + 0.1, x), s.duration));
    return { start: s.start, end: e >= s.duration - 0.02 ? null : e };
  };
  if (edge === 'l') return s.reverse ? newEnd(end - v) : newStart(s.start + v);
  return s.reverse ? newStart(s.start - v) : newEnd(end + v);
}

/** Kürzen ohne Nachrücken (→ plan_schnitt_ausbau Phase 1b); grow(d) ändert den Clip aus dem Ausgangsstand um d und gibt die wirkliche Änderung. */
export interface KeepOps<S, J> {
  gap(s: S | undefined): number | null;
  setGap(s: S, seconds: number): void;
  newGap(seconds: number): S;
  blend(j: J): number;
  /** null = harter Schnitt. */
  setBlend(j: J, seconds: number | null): void;
  newCut(): J;
  grow(d: number): number;
}
export const GAP_MIN = 0.02;
/** Hörbarer Teil des Clip-Tons (→ plan_schnitt_ausbau Phase 1b): von a bis b Sekunden im Shot, Blenden darin; Server und Live rechnen damit. */
export interface SoundCut { soundStart?: number; soundEnd?: number; fadeIn?: number; fadeOut?: number }
export function soundWindow(len: number, c: SoundCut): { a: number; b: number; fi: number; fo: number } {
  const a = Math.min(Math.max(0, c.soundStart ?? 0), Math.max(0, len - 0.1));
  const b = Math.max(a + 0.1, len - Math.max(0, c.soundEnd ?? 0));
  const room = Math.min(len, b) - a;
  return { a, b: Math.min(len, b), fi: Math.min(Math.max(0, c.fadeIn ?? 0), room), fo: Math.min(Math.max(0, c.fadeOut ?? 0), room) };
}
/** Lautstärke-Faktor des Clip-Tons an Sekunde x im Shot: 0 außerhalb des hörbaren Teils, lineare Blenden darin. */
export function soundGain(x: number, len: number, c: SoundCut): number {
  const { a, b, fi, fo } = soundWindow(len, c);
  if (x < a || x > b) return 0;
  return Math.max(0, Math.min(1, fi ? (x - a) / fi : 1, fo ? (b - x) / fo : 1));
}
/** Absenken des Clip-Tons nur unter hörbarer Musik (→ plan_abnahme_nacharbeit S-02): Rampe in Sekunden vor Beginn und nach Ende. */
export const DUCK_RAMP = 0.2;
/** Filmzeiten [a, b], in denen ein hörbarer Audioclip liegt: aufs Filmende gekürzt, sortiert; näher als zwei Rampen = eine Spanne. */
export function duckSpans(audio: readonly { at: number; len: number; volume: number }[], total: number): [number, number][] {
  const raw = audio.filter((x) => x.volume > 0)
    .map((x): [number, number] => [Math.max(0, x.at), Math.min(x.at + x.len, total)])
    .filter(([a, b]) => b - a > 0.01)
    .sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  for (const [a, b] of raw) {
    const last = out[out.length - 1];
    if (last && a - last[1] < 2 * DUCK_RAMP) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
/** Faktor des Clip-Tons zur Filmzeit t: 1 ohne Musik, shotVolume darunter, linear über DUCK_RAMP davor und danach. */
export function duckGain(t: number, spans: readonly [number, number][], shotVolume: number): number {
  let w = 0;
  for (const [a, b] of spans) w = Math.max(w, Math.min(1, Math.max(0, Math.min((t - a + DUCK_RAMP) / DUCK_RAMP, (b + DUCK_RAMP - t) / DUCK_RAMP))));
  return 1 + (shotVolume - 1) * w;
}
/** Clip i am Rand edge um want länger (negativ = kürzer), alle anderen Clips bleiben in der Zeit stehen. Kürzer: erst wird die Blende
 *  zum Nachbarn kürzer, dann bleibt sie am Clip und blendet in eine Lücke; länger nur in eine Lücke (aufgefüllt wird die Blende wieder
 *  die zum Nachbarn) oder am Filmende. Gibt den neuen Index des Clips. */
export function cutTrimKeep<S, J>(shots: S[], joins: J[], i: number, edge: 'l' | 'r', want: number, o: KeepOps<S, J>): number {
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const nb = edge === 'r' ? i + 1 : i - 1;
  const ji = edge === 'r' ? i : i - 1;
  const n = shots[nb];
  let d = o.grow(want);
  if (n === undefined && edge === 'r') return i;
  const g = o.gap(n);
  if (n !== undefined && g !== null) {
    // Lücke daneben: sie gleicht aus; eine Lücke mit Blenden muss länger als beide sein
    const oj = edge === 'r' ? nb : nb - 1;
    const bj = joins[ji] === undefined ? 0 : o.blend(joins[ji] as J);
    const b2 = joins[oj] === undefined ? 0 : o.blend(joins[oj] as J);
    const need = bj + b2 > 0 ? bj + b2 + 0.05 : GAP_MIN;
    if (g - d >= need) {
      o.setGap(n, ms(g - d));
      return i;
    }
    // aufgefüllt: die Lücke verschwindet, eine der Blenden bleibt zwischen Clip und Nachbar
    // Lücke am Filmanfang: kein Nachbar dahinter, der Clip beginnt bei 0 ohne Blende
    const keepOwn = bj > 0 && joins[oj] !== undefined;
    const full = g - bj - b2 + (keepOwn ? bj : b2);
    d = o.grow(full);
    if (Math.abs(d - full) > 0.001) {
      d = o.grow(g - need);
      o.setGap(n, ms(g - d));
      return i;
    }
    shots.splice(nb, 1);
    joins.splice(keepOwn ? oj : ji, 1);
    return edge === 'l' ? i - 1 : i;
  }
  // am Nachbarn ist kein Platz zum Verlängern
  if (d > 0) d = o.grow(0);
  let gap = -d;
  if (gap <= 0) return i;
  const j = n === undefined ? undefined : joins[ji];
  const b = j === undefined ? 0 : o.blend(j);
  if (j !== undefined && b > 0 && gap <= b + 0.05) {
    // die Blende wird kürzer, mindestens 0,1 s; bis die Lücke länger als die Blende sein kann, bleibt der Clip dort stehen
    gap = -o.grow(-Math.min(gap, b - 0.1));
    o.setBlend(j, ms(b - gap));
    return i;
  }
  if (gap < GAP_MIN) return i;
  // die Blende bleibt am Clip und blendet in die Lücke, zum Nachbarn ein harter Schnitt
  shots.splice(edge === 'r' ? i + 1 : i, 0, o.newGap(ms(gap)));
  joins.splice(edge === 'r' ? i + 1 : Math.max(0, i - 1), 0, o.newCut());
  return edge === 'l' ? i + 1 : i;
}

/** Standbild im Schnitt (Bild aus der Galerie oder eingefrorener Frame): Länge frei, Bewegung nach Ken Burns. */
export const STILL_MOTIONS = ['none', 'in', 'out', 'left', 'right'] as const;
export type StillMotion = (typeof STILL_MOTIONS)[number];
export const STILL_ZOOM = 1.15;
export const STILL_MIN = 0.5;
export const STILL_MAX = 30;
/** Ausschnitt zur Stelle p (0 → 1): z = Zoom, x = Lage von 0 (linker Rand) bis 1 (rechter Rand); Server (zoompan) und Live rechnen danach. */
export function stillView(m: StillMotion, p: number): { z: number; x: number } {
  const q = Math.min(1, Math.max(0, p));
  if (m === 'in') return { z: 1 + (STILL_ZOOM - 1) * q, x: 0.5 };
  if (m === 'out') return { z: STILL_ZOOM - (STILL_ZOOM - 1) * q, x: 0.5 };
  if (m === 'left') return { z: STILL_ZOOM, x: 1 - q };
  if (m === 'right') return { z: STILL_ZOOM, x: q };
  return { z: 1, x: 0.5 };
}

/** Seitenverhältnis des Schnitts (→ plan_schnitt_ausbau Phase 5); auto = Format des ersten Videos. */
export const CUT_ASPECTS = ['auto', '16:9', '9:16', '1:1'] as const;
export type CutAspect = (typeof CUT_ASPECTS)[number];
/** Filmgröße: kurze Seite wie das erste Video, gerade Kanten (yuv420p). */
export function cutSize(w: number, h: number, aspect: CutAspect): { w: number; h: number } {
  if (aspect === 'auto') return { w, h };
  const [a, b] = aspect.split(':').map(Number) as [number, number];
  const short = Math.min(w, h);
  const even = (x: number) => Math.round(x / 2) * 2;
  return a >= b ? { w: even((short * a) / b), h: even(short) } : { w: even(short), h: even((short * b) / a) };
}
/** Ausschnitt eines Clips: füllt das Bild (cover), dazu zoom ≥ 1; x/y = Lage von 0 (linker/oberer Rand) bis 1. */
export interface CutFrame { zoom: number; x: number; y: number }
export const FRAME_CENTER: CutFrame = { zoom: 1, x: 0.5, y: 0.5 };
export const FRAME_ZOOM_MAX = 4;
/** Unter 1 wird der Clip kleiner als die Fläche (Rand), wie Skalieren unter 100 % in Premiere; „Einpassen“ liegt je nach Format dazwischen. */
export const FRAME_ZOOM_MIN = 0.25;
export function parseFrame(raw: unknown): CutFrame | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  const n = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  return o ? { zoom: n(o.zoom, 1, FRAME_ZOOM_MIN, FRAME_ZOOM_MAX), x: n(o.x, 0.5, 0, 1), y: n(o.y, 0.5, 0, 1) } : null;
}
/** Quelle sw×sh auf ow×oh (ffmpeg scale, dann crop was übersteht, pad wo Rand bleibt): Größe nach dem Skalieren, Ausschnitt x/y,
 *  Rand px/py. Lage x/y von 0 bis 1 gilt in beide Richtungen: 0 = linke/obere Kante bündig. */
export function frameWindow(sw: number, sh: number, ow: number, oh: number, f: CutFrame): { w: number; h: number; x: number; y: number; px: number; py: number } {
  const s = Math.max(ow / sw, oh / sh) * f.zoom;
  // größer als die Fläche aufrunden (das Fenster muss hineinpassen), kleiner gerade runden
  const even = (v: number, o: number) => (v >= o - 1 ? Math.max(o, Math.ceil(v / 2) * 2) : Math.max(2, Math.round(v / 2) * 2));
  const w = even(sw * s, ow);
  const h = even(sh * s, oh);
  return { w, h, x: Math.round(Math.max(0, w - ow) * f.x), y: Math.round(Math.max(0, h - oh) * f.y), px: Math.round(Math.max(0, ow - w) * f.x), py: Math.round(Math.max(0, oh - h) * f.y) };
}
/** Derselbe Ausschnitt live auf einem Element in Flächengröße W×H mit object-fit contain: transform (Ursprung Mitte). */
export function frameTransform(sw: number, sh: number, W: number, H: number, f: CutFrame): string {
  const contain = Math.min(W / sw, H / sh);
  const s = Math.max(W / sw, H / sh) * f.zoom;
  // Mitte des Clips wie im Server: Lage (Fläche − Clip) · x, dazu die halbe Clipgröße
  const tx = ((W - sw * s) * f.x + (sw * s) / 2 - W / 2) / W;
  const ty = ((H - sh * s) * f.y + (sh * s) / 2 - H / 2) / H;
  return `translate(${tx * 100}%, ${ty * 100}%) scale(${s / contain})`;
}
/** Zoom, bei dem der ganze Clip in die Fläche passt (Einpassen); 1 = Füllen. */
export function frameFitZoom(sw: number, sh: number, W: number, H: number): number {
  return Math.min(W / sw, H / sh) / Math.max(W / sw, H / sh);
}

/** Audioclip im Schnitt (→ plan_schnitt_ausbau Phase 2): at = Start im Film, start/end = Ausschnitt der Datei (end null = bis zum Ende). */
export interface CutAudio { path: string; name: string; at: number; start: number; end: number | null; volume: number; fadeIn: number; fadeOut: number }
const num = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
export function parseAudio(raw: unknown): CutAudio | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!o || typeof o.path !== 'string' || !o.path) return null;
  const start = num(o.start, 0, 0, 1e5);
  const end = typeof o.end === 'number' && Number.isFinite(o.end) && o.end > start + 0.05 ? o.end : null;
  return {
    path: o.path, name: typeof o.name === 'string' && o.name ? o.name : o.path.split(/[\\/]/).pop() ?? o.path,
    at: num(o.at, 0, 0, 1e5), start, end, volume: num(o.volume, 1, 0, 2), fadeIn: num(o.fadeIn, 0, 0, 10), fadeOut: num(o.fadeOut, 0, 0, 10),
  };
}

/** Text im Schnitt (→ Phase 3): title = Titel (mit bg als Titelkarte), lower = Bauchbinde, sub = Untertitel; size relativ zur kurzen Bildseite, y zur Höhe. */
export const TEXT_STYLES = ['title', 'lower', 'sub'] as const;
export type TextStyle = (typeof TEXT_STYLES)[number];
/** Nur Schriften, die Windows mitbringt: der Browser und sharp (librsvg) setzen sie gleich, eine fehlende fiele verschieden zurück. */
export const TEXT_FONTS = ['Arial', 'Segoe UI', 'Bahnschrift', 'Impact', 'Georgia', 'Consolas'] as const;
export type TextFont = (typeof TEXT_FONTS)[number];
export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];
export interface CutText {
  text: string; style: TextStyle; at: number; len: number; font: TextFont; size: number; color: string;
  /** Titel: Farbe der Karte, Bauchbinde und Untertitel: Farbe des Balkens; null = ohne. */
  bg: string | null; align: TextAlign; y: number; fadeIn: number; fadeOut: number;
}
export const TEXT_DEFAULTS: Record<TextStyle, Omit<CutText, 'text' | 'at' | 'style'>> = {
  title: { len: 3, font: 'Bahnschrift', size: 0.1, color: '#ffffff', bg: null, align: 'center', y: 0.5, fadeIn: 0.5, fadeOut: 0.5 },
  lower: { len: 4, font: 'Segoe UI', size: 0.05, color: '#ffffff', bg: '#000000', align: 'left', y: 0.82, fadeIn: 0.3, fadeOut: 0.3 },
  sub: { len: 3, font: 'Arial', size: 0.045, color: '#ffffff', bg: null, align: 'center', y: 0.9, fadeIn: 0, fadeOut: 0 },
};
const COLOR = /^#[0-9a-f]{6}$/i;
export function parseText(raw: unknown): CutText | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!o || typeof o.text !== 'string') return null;
  const style = TEXT_STYLES.includes(o.style as TextStyle) ? (o.style as TextStyle) : 'title';
  const d = TEXT_DEFAULTS[style];
  return {
    text: o.text.slice(0, 500), style, at: num(o.at, 0, 0, 1e5), len: num(o.len, d.len, 0.2, 600),
    font: TEXT_FONTS.includes(o.font as TextFont) ? (o.font as TextFont) : d.font, size: num(o.size, d.size, 0.02, 0.3),
    color: typeof o.color === 'string' && COLOR.test(o.color) ? o.color : d.color,
    bg: o.bg === null ? null : typeof o.bg === 'string' && COLOR.test(o.bg) ? o.bg : d.bg,
    align: TEXT_ALIGNS.includes(o.align as TextAlign) ? (o.align as TextAlign) : d.align, y: num(o.y, d.y, 0, 1),
    fadeIn: num(o.fadeIn, d.fadeIn, 0, 5), fadeOut: num(o.fadeOut, d.fadeOut, 0, 5),
  };
}
/** Mittlere Zeichenbreite je Schrift (fett, Anteil der Schriftgröße) für den Balken der Bauchbinde; SVG kann Text nicht messen. */
const FONT_WIDTH: Record<TextFont, number> = { Arial: 0.6, 'Segoe UI': 0.58, Bahnschrift: 0.52, Impact: 0.48, Georgia: 0.62, Consolas: 0.55 };
/** Der Text als SVG in Filmgröße: der Browser zeigt es live, der Server rendert es per sharp zu PNG und legt es darüber. */
export function textSvg(c: CutText, w: number, h: number): string {
  // Steuerzeichen (etwa \v aus Word) sind in XML verboten: librsvg und der Browser verwürfen sonst das ganze SVG
  const esc = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const lines = c.text.split('\n');
  // an der kurzen Seite: im Hochformat liefe der Text sonst aus dem Bild (→ plan_abnahme_nacharbeit S-03)
  const fs = c.size * Math.min(w, h);
  const lh = fs * 1.2;
  const top = c.y * h - (lines.length * lh) / 2;
  const margin = w * 0.06;
  const x = c.align === 'left' ? margin : c.align === 'right' ? w - margin : w / 2;
  const anchor = c.align === 'left' ? 'start' : c.align === 'right' ? 'end' : 'middle';
  const parts: string[] = [];
  if (c.style === 'title' && c.bg) parts.push(`<rect width="${w}" height="${h}" fill="${c.bg}"/>`);
  if (c.style !== 'title' && c.bg) {
    const bw = Math.max(...lines.map((l) => l.length)) * fs * FONT_WIDTH[c.font] + fs;
    const bx = c.align === 'left' ? x - fs / 2 : c.align === 'right' ? x - bw + fs / 2 : x - bw / 2;
    parts.push(`<rect x="${r1(bx)}" y="${r1(top - fs * 0.25)}" width="${r1(bw)}" height="${r1(lines.length * lh + fs * 0.3)}" fill="${c.bg}" fill-opacity="0.65"/>`);
  }
  // ohne Fläche dahinter ein dunkler Rand, damit der Text auf jedem Bild lesbar bleibt
  const outline = !c.bg;
  const stroke = outline ? ` stroke="#000000" stroke-opacity="0.75" stroke-width="${r1(fs * 0.08)}" stroke-linejoin="round" paint-order="stroke"` : '';
  parts.push(`<text font-family="${esc(c.font)}" font-size="${r1(fs)}" font-weight="700" fill="${c.color}" text-anchor="${anchor}"${stroke}>`
    + lines.map((l, i) => `<tspan x="${r1(x)}" y="${r1(top + i * lh + fs * 0.95)}">${esc(l) || ' '}</tspan>`).join('') + '</text>');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join('')}</svg>`;
}
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Projekte (→ plan_projekte): Schnitt oder Bildbearbeitung mit Namen, auf dem Server gespeichert. */
export const PROJECT_KINDS = ['cut', 'image'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];
/** Formatstand der Projektdatei; ältere werden beim Laden hochgerechnet (Schnitt: sane, Bildbearbeitung: parseEditProject). */
export const PROJECT_VERSION = 1;
export interface ProjectInfo { id: string; kind: ProjectKind; name: string; updated: number; thumb: boolean; broken?: boolean }

/** Rückgängig/Wiederholen über Schnappschüsse (Text, damit nichts nachträglich mitverändert wird); group = selber Vorgang, kein neuer Schritt. */
export function cutHistory(initial: string, limit = 200) {
  const past: string[] = [];
  const future: string[] = [];
  let now = initial;
  return {
    commit(next: string, group = false): boolean {
      if (next === now) return false;
      if (!group || !past.length) {
        past.push(now);
        if (past.length > limit) past.shift();
      }
      future.length = 0;
      now = next;
      return true;
    },
    undo(): string | null {
      const p = past.pop();
      if (p === undefined) return null;
      future.push(now);
      return (now = p);
    },
    redo(): string | null {
      const f = future.pop();
      if (f === undefined) return null;
      past.push(now);
      return (now = f);
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
  };
}

/** Einrasten auf einer Achse: nächste Zielkante zu Anfang oder Ende der Ebene innerhalb thr → [neue Lage, Kante | null]. */
export function snapAxis(pos: number, size: number, targets: number[], thr: number): [number, number | null] {
  let best: [number, number | null] = [Math.round(pos), null];
  let dist = thr;
  for (const at of targets) {
    for (const edge of [pos, pos + size]) {
      if (Math.abs(at - edge) <= dist) {
        dist = Math.abs(at - edge);
        best = [pos + at - edge, at];
      }
    }
  }
  return best;
}

/** Zoomstufen der Bildbearbeitung, 1 = ein Bildpixel auf ein Bildschirmpixel. */
export const ZOOM_LEVELS = [0.05, 0.1, 1 / 8, 1 / 6, 0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
/** Nächste Stufe vom aktuellen Zoom aus, auch wenn er (eingepasst) zwischen zwei Stufen liegt; Rundungsreste zählen als die Stufe. */
export function zoomStep(s: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_LEVELS.find((z) => z > s * 1.001) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1] ?? s;
  return [...ZOOM_LEVELS].reverse().find((z) => z < s / 1.001) ?? ZOOM_LEVELS[0] ?? s;
}

/** Eine Qualität für jede fertige MP4: Modelle (SaveVideo in den Workflows), Upscaler/RIFE, Schnitt. → Harness mp4-qualitaet */
export const MP4_CRF = 14;

/** Grading im Schnitt, je Regler 0 = unverändert: Helligkeit, Kontrast, Sättigung, Wärme −1 … 1, Vignette und Korn 0 … 1. */
export interface Grade { brightness: number; contrast: number; saturation: number; warmth: number; vignette: number; grain: number }
export const GRADE_KEYS = ['brightness', 'contrast', 'saturation', 'warmth', 'vignette', 'grain'] as const;
export const gradeMin = (k: keyof Grade): number => (k === 'vignette' || k === 'grain' ? 0 : -1);
export const NEUTRAL_GRADE: Grade = { brightness: 0, contrast: 0, saturation: 0, warmth: 0, vignette: 0, grain: 0 };

/** Fertige Looks belegen nur die Regler vor. */
export const GRADE_LOOKS = {
  warm: { ...NEUTRAL_GRADE, contrast: 0.1, saturation: 0.1, warmth: 0.35 },
  cool: { ...NEUTRAL_GRADE, contrast: 0.1, saturation: -0.1, warmth: -0.35 },
  film: { ...NEUTRAL_GRADE, contrast: 0.2, saturation: -0.15, warmth: 0.1, vignette: 0.4, grain: 0.35 },
  muted: { ...NEUTRAL_GRADE, brightness: 0.05, contrast: -0.1, saturation: -0.5 },
} as const satisfies Record<string, Grade>;
export type GradeLook = keyof typeof GRADE_LOOKS;

/** Fremde Daten (Request, gespeicherte Parameter): fehlende Regler 0, alles in den Bereich; kein Objekt → null. */
export function parseGrade(raw: unknown): Grade | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const g = { ...NEUTRAL_GRADE };
  for (const k of GRADE_KEYS) {
    const v = o[k];
    if (typeof v === 'number' && Number.isFinite(v)) g[k] = Math.round(Math.min(1, Math.max(gradeMin(k), v)) * 1000) / 1000;
  }
  return g;
}

export const gradeActive = (g: Grade): boolean => GRADE_KEYS.some((k) => g[k] !== 0);

/** Korrektur je Clip (Shots aneinander angleichen): nur Helligkeit, Kontrast, Sättigung, Wärme; neutral oder kein Objekt → null. */
export const CLIP_GRADE_KEYS = ['brightness', 'contrast', 'saturation', 'warmth'] as const;
export function parseClipGrade(raw: unknown): Grade | null {
  const g = parseGrade(raw);
  if (!g) return null;
  g.vignette = 0;
  g.grain = 0;
  return gradeActive(g) ? g : null;
}

/** Zahlen hinter den Reglern, eine Quelle für ffmpeg und die Live-Ansicht. Vignette: Maske 1 − depth·smoothstep(from, 1, r), r = 1 in den Ecken. */
export function gradeNumbers(g: Grade) {
  return {
    gamma: 2 ** g.brightness,
    contrast: 1 + g.contrast * 0.5,
    saturation: 1 + g.saturation,
    // weniger Kelvin = wärmer, 6500 K = neutral
    kelvin: Math.round(6500 - g.warmth * 3000),
    vignetteFrom: 0.55 - 0.25 * g.vignette,
    vignetteDepth: 0.8 * g.vignette,
    /** Stärke des ffmpeg-Filters noise: gleichverteilt ± diese Zahl auf 0 … 255. */
    grain: Math.round(g.grain * 30),
  };
}
