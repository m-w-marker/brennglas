export type InputType = 'string' | 'int' | 'float' | 'bool' | 'enum' | 'image' | 'video' | 'audio';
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
  /** Text mit Zeilenumbrüchen (Liedtext). */
  multiline?: boolean;
  /** Bild darf fehlen (das Backend nimmt den Node samt Kanten heraus), Text darf leer sein. */
  optional?: boolean;
  /** Auswahl = LoRAs dieses Modells aus `models/loras.json`, füllt das Backend beim Laden (→ plan_loras). */
  loras?: string;
  /** Trigger-Wort je Option; das Backend hängt es an den Prompt, solange die LoRA an ist. */
  triggers?: Record<string, string>;
  /** Nur sichtbar, solange dieses Bool-Feld an ist bzw. dieses Video-Feld ein Video hat. */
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
  /** Nur an Video-Feldern: in den Graphen geht nur das Ende, so viele Bilder in 24 fps samt Ton (Weiterführen). */
  tail?: number;
  /** Nur an Video-Feldern: in den Graphen geht der Anfang, so lang wie dieses Feld (Sekunden) samt Reserve, in 24 fps (Referenz). */
  head?: string;
  /** Verborgen: hat dieses Video-Feld Ton? Setzt das Backend vor dem Rechnen. */
  soundOf?: string;
  /** Länge dieses Audio-Felds in Sekunden (Cover): ohne Angabe bis zum Ende, weniger nimmt nur diesen Teil. */
  lengthOf?: string;
  /** Beginn des Teils in diesem Audio-Feld, Sekunden. */
  startOf?: string;
  /** Tempo, Tonart oder Länge dieses Audio-Felds: die Oberfläche trägt sie ein, fehlt der Wert im Auftrag, setzt ihn das Backend. */
  detect?: { of: string; what: 'bpm' | 'key' | 'duration' };
  /** Verborgen: ist dieses optionale Video-Feld belegt? Setzt das Backend. */
  givenOf?: string;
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
  /** Textzeile je Bild ({n} ab 1, das Hauptbild zählt mit), das Backend schreibt sie in diese Nodes. */
  lines?: { node: string; text: string }[];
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
  /** Nur Hochskalierer: Vergrößerung, die das Modell selbst leistet; macht den Workflow unter „Danach“ wählbar (→ plan_video_workflows Phase 1). */
  scale?: number;
}

/** chain (Bilderkette) steht in keiner Modell-Datei: sie ergibt sich aus flf2v, je Bildpaar ein Auftrag. */
export type Mode = 't2i' | 'edit' | 'upscale' | 'video' | 't2v' | 'i2v' | 'flf2v' | 'chain' | 'extend' | 'l2v' | 'v2v' | 'r2v' | 'prompt' | 'cutout' | 'interp' | 'music' | 'cover';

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
  /** Steckbrief auf der Karte im Menü: was es kann, in wenigen Worten; fehlt er, stehen dort hint und note. */
  brief?: Text;
  /** Ein Satz unter der Auswahl des Hochskalierers: worauf man achten muss. */
  note?: Text;
  /** Nur Videomodelle: Bildrate und Fläche (MP) der Clips, wo das Formular sie nicht nennt; sonst 24 fps und die gewählte Größe. */
  clip?: { fps?: number; mp?: number };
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
  /** Video-Jobs: Frames und Quellfläche (MP), für die speed gilt; die Zeit wächst mit beiden. */
  clip?: { frames: number; mp: number };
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
  /** Nur Hochskalierer, s. WorkflowMap.scale. */
  scale?: number;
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
  /** Ergebnis ist Musik (/api/images/:id/audio); preview und thumb zeigen die Wellenform. */
  audio: boolean;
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
  /** Projekte, in denen der Eintrag liegt (IDs, → 016-plan_projekte). */
  collections: string[];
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
  after?: After;
  /** Projekt fürs Ergebnis; ohne Angabe das aktive. */
  collection?: string;
}

/** „Danach“: Workflows, die der Server am fertigen Ergebnis rechnet – erst hochskalieren, dann Zwischenbilder (nur Video).
 *  Ein eigener Galerie-Eintrag, das Original bleibt; dessen params nennen ihn als afterId. → plan_video_workflows Phase 1 */
export interface After {
  upscale?: string;
  interp?: string;
}

/** Bilderkette: je Bildpaar ein Stück mit Start- und Endbild, am Ende fügt der Server sie zu einem Film. → plan_video_workflows Phase 3 */
export interface ChainRequest {
  /** Workflow mit Start- und Endbild. */
  workflow: string;
  images: ImageSource[];
  /** Ein Eintrag je Bildpaar, in der Reihenfolge der Bilder. */
  clips: { prompt: string; duration?: number }[];
  /** Für alle Stücke gleich. */
  params?: Record<string, ParamValue>;
  /** Gilt für den Film, nicht für jedes Stück. */
  after?: After;
  collection?: string;
}

export const CHAIN_MAX = 12;

/** Prompt eines Stücks: erst, was dort passiert, dann was für alle gilt (Ort, Licht, Stil). */
export function chainPrompt(own: string, common: string): string {
  const [a, b] = [own.trim(), common.trim()];
  return a && b ? `${/[.!?…]$/.test(a) ? a : `${a}.`} ${b}` : a || b;
}

/** Bildrate, auf die „Danach“ kommt, und längste Kante eines so hochskalierten Videos. */
export const AFTER_FPS = 48;
export const AFTER_EDGE = 3840;

/** Faktor der Bildrate (24 → 2, 16 → 3); 1 = schon flüssig genug. */
export const afterFactor = (fps: number): number => Math.min(8, Math.max(1, Math.round(AFTER_FPS / fps)));

/** Lange Kante der Fassung, nie über das hinaus, was das Modell selbst vergrößert. image: Vorgabe und Grenze des Bild-Hochskalierers, große Bilder 2×. */
export function afterSize(edge: number, scale: number, image?: { default: number; max: number }): number {
  const most = Math.round(edge * scale);
  return image ? Math.min(most, image.max, Math.max(image.default, 2 * edge)) : Math.max(edge, Math.min(most, AFTER_EDGE));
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
  /** Nur Einträge dieses Projekts. */
  collection?: string;
}

/** Projekt = Sammlung aus Galerie-Einträgen und Werken (Schnitte, Bildbearbeitungen), → 016-plan_projekte.
 *  Im Code „collection“, weil „project“ schon die Datei eines Schnitts oder einer Bildbearbeitung meint. */
export interface CollectionInfo {
  id: string;
  name: string;
  /** Neues landet hier; höchstens ein Projekt ist aktiv. */
  active: boolean;
  updated: string;
  counts: { image: number; video: number; music: number; cut: number; edit: number };
  /** Bis zu drei Titelbilder, neueste zuerst. */
  covers: { kind: 'gen' | 'work'; id: string; updated?: number }[];
}
export type CollectionKind = 'gen' | 'work';
export interface CollectionRef { kind: CollectionKind; id: string }
export const COLLECTION_NAME_MAX = 80;

/** Ergebnis von „Alles in einen Ordner kopieren“. */
export interface CopyResult {
  folder: string;
  copied: number;
  /** Lag schon vom letzten Mal dort. */
  kept: number;
  /** Quellen, die fehlen oder sich nicht lesen ließen. */
  missing: string[];
}

/** Antwort von /api/audio-info: gemessen, bei eigenen Stücken aus dem Auftrag; null = nicht erkennbar. */
export interface AudioInfo {
  duration: number;
  bpm: number | null;
  /** Schreibweise wie im Feld „Tonart“, z. B. „A minor“. */
  key: string | null;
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
  | { type: 'figures' }
  /** Projekte geändert; members = neue Zugehörigkeit der betroffenen Galerie-Einträge. */
  | { type: 'collections'; members?: Record<string, string[]> }
  | { type: 'copy'; id: string; done: number; total: number };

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
/** Hörbarer Teil des Clip-Tons (→ plan_schnitt_ausbau Phase 1b): von a bis b Sekunden im Shot, Blenden darin; Server und Live rechnen damit.
 *  soundStart/soundEnd negativ = J/L-Schnitt (Phase 7): Ton beginnt vor dem Bild bzw. endet nach ihm, so weit reach Quelle hat. */
export interface SoundCut { soundStart?: number; soundEnd?: number; fadeIn?: number; fadeOut?: number }
/** Quelle vor dem Ausschnitt-Anfang und hinter seinem Ende, in Filmsekunden (→ plan_schnitt_ausbau Phase 7). */
export interface SoundReach { before: number; after: number }
const NO_REACH: SoundReach = { before: Infinity, after: Infinity };
/** Wie weit der Ton eines Shots über sein Bild hinaus reichen kann: Quelle mit Tempo; rückwärts, Standbild und Lücke haben keinen Ton. */
export function soundReach(s: { start?: number; end?: number | null; speed?: number; reverse?: boolean; still?: unknown; gap?: unknown }, duration: number): SoundReach {
  if (s.reverse || s.still || s.gap) return { before: 0, after: 0 };
  const v = s.speed ?? 1;
  return { before: Math.max(0, s.start ?? 0) / v, after: Math.max(0, duration - (s.end ?? duration)) / v };
}
/** a/b dürfen vor 0 bzw. hinter len liegen (J/L), höchstens um reach; ohne reach unbegrenzt. Werte ≥ 0 rechnen wie vor Phase 7. */
export function soundWindow(len: number, c: SoundCut, reach: SoundReach = NO_REACH): { a: number; b: number; fi: number; fo: number } {
  const a = Math.min(Math.max(-reach.before, c.soundStart ?? 0), Math.max(0, len - 0.1));
  const top = len + Math.max(0, Math.min(reach.after, -(c.soundEnd ?? 0)));
  const b = Math.min(top, Math.max(a + 0.1, len - Math.max(-reach.after, c.soundEnd ?? 0)));
  const room = b - a;
  return { a, b, fi: Math.min(Math.max(0, c.fadeIn ?? 0), room), fo: Math.min(Math.max(0, c.fadeOut ?? 0), room) };
}
/** Lautstärke-Faktor des Clip-Tons an Sekunde x im Shot (x < 0 oder > len bei J/L): 0 außerhalb des hörbaren Teils, lineare Blenden darin. */
export function soundGain(x: number, len: number, c: SoundCut, reach?: SoundReach): number {
  const { a, b, fi, fo } = soundWindow(len, c, reach);
  if (x < a || x > b) return 0;
  return fadeRamps(x, a, b, fi, fo);
}
/** Ein- und Ausblende multipliziert wie zwei afade hintereinander im Server; überlappen sie, wäre min() in der Mitte 6 dB lauter. */
function fadeRamps(x: number, a: number, b: number, fi: number, fo: number): number {
  const ramp = (v: number) => Math.min(1, Math.max(0, v));
  return (fi ? ramp((x - a) / fi) : 1) * (fo ? ramp((b - x) / fo) : 1);
}
/** Tonblende mit konstanter Leistung: Einblende-Faktor bei p (0 → 1), die Ausblende ist powerFade(1 − p); Quadratsumme stets 1 (ffmpeg curve=qsin). */
export function powerFade(p: number): number {
  return Math.sin(Math.min(1, Math.max(0, p)) * Math.PI / 2);
}
/** Ein Shot in der Tonrechnung, alles in Filmsekunden: at/len = Lage des Bilds (Endkarte mitzählen), cut null = ohne Ton (Lücke, Standbild,
 *  rückwärts, stumm, Endkarte), muted = nur stumm geschaltet; reach aus soundReach, fehlt er, nur bis Filmanfang und -ende. Videos ohne
 *  Tonspur zählen als Shot mit Ton. Gebaut wird er in soundShot. */
export interface SoundShot { at: number; len: number; cut: SoundCut | null; muted?: true; reach?: SoundReach }
interface SoundSource extends SoundCut { start?: number; end?: number | null; speed?: number; reverse?: boolean; still?: unknown; gap?: unknown; mute?: boolean; volume?: number }
/** Klingt der Shot? none = hat keinen Ton (Lücke, Standbild, rückwärts), muted = stumm oder Pegel 0. Eine Regel für Server, Live und Zeitstrahl. */
export function clipSound(s: SoundSource): 'on' | 'muted' | 'none' {
  if (s.gap || s.still || s.reverse) return 'none';
  return s.mute || s.volume === 0 ? 'muted' : 'on';
}
/** Shot für die Tonrechnung; null = Endkarte, ohne duration (Quelle noch unbekannt) kein reach. */
export function soundShot(s: SoundSource | null | undefined, at: number, len: number, duration?: number | null): SoundShot {
  const kind = s ? clipSound(s) : 'none';
  return { at, len, cut: s && kind === 'on' ? s : null, ...(kind === 'muted' ? { muted: true } : {}), ...(s && duration ? { reach: soundReach(s, duration) } : {}) };
}
/** Tonblende an einem Schnitt: at = Tonschnitt-Stelle (Mitte), len = Länge (0 = harter Tonschnitt). */
export interface SoundJoin { at: number; len: number }
/** Tonblende an einer verschobenen Tonschnitt-Stelle bei hartem Bildschnitt, gegen Knacken. */
export const SOUND_JOIN_MIN = 0.1;
function filmWindow(s: SoundShot, cut: SoundCut, total: number): { a: number; b: number; fi: number; fo: number } {
  const r = s.reach ?? NO_REACH;
  return soundWindow(s.len, cut, { before: Math.min(r.before, s.at), after: Math.max(0, Math.min(r.after, total - s.at - s.len)) });
}
/** Je Schnitt k (zwischen Shot k und k+1) die Tonblende auf der Filmzeit (→ plan_schnitt_ausbau Phase 7); null = Stille dazwischen oder
 *  kein Ton daneben. Tonblende = Überlappung der beiden Töne (gerollt: so lang wie die Bildblende), verschoben und hart mindestens 0,1 s.
 *  Treffen sich L und J über Shots ohne Ton hinweg, steht dieselbe Tonblende am Schnitt hinter A und an dem vor B; eine Bildblende dort
 *  behält ihre Länge. Neben einem stummen Clip blendet die verschobene Tonkante so, als klänge er. */
export function soundJoins(shots: readonly SoundShot[], total: number): (SoundJoin | null)[] {
  /** gap = so viel Stille zwischen beiden Tönen zählt noch als Treffen. */
  const meet = (A: SoundShot, a: SoundCut, B: SoundShot, b: SoundCut, gap: number): (SoundJoin & { moved: boolean }) | null => {
    const end = A.at + filmWindow(A, a, total).b;
    const start = B.at + filmWindow(B, b, total).a;
    if (end - start < -gap) return null;
    const at = (end + start) / 2;
    const moved = Math.abs(end - A.at - A.len) > 0.001 || Math.abs(start - B.at) > 0.001;
    const len = Math.max(0, end - start, moved ? SOUND_JOIN_MIN : 0);
    return { at, len: Math.min(len, 2 * at, 2 * (total - at)), moved };
  };
  const joins = shots.slice(1).map((B, k): SoundJoin | null => {
    const A = shots[k] as SoundShot;
    if (A.cut && B.cut) {
      const m = meet(A, A.cut, B, B.cut, 0.001);
      return m && { at: m.at, len: m.len };
    }
    const d = Math.max(0, A.at + A.len - B.at);
    // daneben kein Ton: nur eine Kante am Bildrand blendet über die Bildblende aus bzw. ein; J/L in eine Lücke läuft voll hinein
    const edge = A.cut ? filmWindow(A, A.cut, total).b === A.len : B.cut ? filmWindow(B, B.cut, total).a === 0 : false;
    return d > 0 && edge ? { at: B.at + d / 2, len: d } : null;
  });
  const on = shots.flatMap((s, k) => (s.cut ? [k] : []));
  on.forEach((k, n) => {
    const q = on[n + 1];
    if (q === undefined || q === k + 1) return;
    const [A, B] = [shots[k], shots[q]] as [SoundShot, SoundShot];
    // der Server rundet beide Clips für sich aufs Bildraster: was live aufeinandertrifft, liegt dort bis zu ein Bild auseinander
    const m = meet(A, A.cut as SoundCut, B, B.cut as SoundCut, joins[k] || joins[q - 1] ? 0.001 : SOUND_JOIN_MIN);
    if (!m?.moved) return;
    // die längere Bildblende bliebe sonst nur bis zur Berührung stehen und spränge dann auf 0,1 s
    const keep = (j: SoundJoin | null | undefined): SoundJoin => (j && j.len >= m.len ? j : { at: m.at, len: m.len });
    [joins[k], joins[q - 1]] = [keep(joins[k]), keep(joins[q - 1])];
  });
  // erst nach den Treffen: eine Blende hier senkte sonst deren Toleranz
  joins.forEach((j, k) => {
    const [A, B] = [shots[k], shots[k + 1]] as [SoundShot, SoundShot];
    if (j || !(A.cut ? B.muted : B.cut && A.muted)) return;
    const d = Math.max(0, A.at + A.len - B.at);
    const x = A.cut ? filmWindow(A, A.cut, total).b - A.len : filmWindow(B, B.cut as SoundCut, total).a;
    if (Math.abs(x) <= 0.001) return;
    const at = A.cut ? A.at + A.len + x - d / 2 : B.at + x + d / 2;
    joins[k] = { at, len: Math.max(0, Math.min(Math.max(d, SOUND_JOIN_MIN), 2 * at, 2 * (total - at))) };
  });
  return joins;
}
/** Clip-Ton eines Shots auf der Filmzeit: läuft von from bis to (samt Überstand in Tonblenden), Clip-Blenden linear ab a über fi und bis b
 *  über fo, Tonblenden head/tail mit konstanter Leistung. Server (afade) und Live (soundLevel) rechnen daraus. */
export interface ShotSound { from: number; to: number; a: number; b: number; fi: number; fo: number; head: SoundJoin | null; tail: SoundJoin | null }
export function soundPlan(shots: readonly SoundShot[], total: number): (ShotSound | null)[] {
  const joins = soundJoins(shots, total);
  return shots.map((s, k) => {
    if (!s.cut) return null;
    const w = filmWindow(s, s.cut, total);
    const hj = joins[k - 1];
    const tj = joins[k];
    const head = hj && hj.len > 0 ? hj : null;
    const tail = tj && tj.len > 0 ? tj : null;
    const a = s.at + w.a;
    const b = s.at + w.b;
    return { from: head ? Math.min(a, head.at - head.len / 2) : a, to: tail ? Math.max(b, tail.at + tail.len / 2) : b, a, b, fi: w.fi, fo: w.fo, head, tail };
  });
}
/** Faktor des Clip-Tons eines Shots zur Filmzeit t (ohne Lautstärke, Stumm und Absenken unter Musik). */
export function soundLevel(t: number, s: ShotSound | null): number {
  if (!s || t < s.from || t > s.to) return 0;
  let g = fadeRamps(t, s.a, s.b, s.fi, s.fo);
  if (s.head) g *= powerFade((t - s.head.at + s.head.len / 2) / s.head.len);
  if (s.tail) g *= powerFade((s.tail.at + s.tail.len / 2 - t) / s.tail.len);
  return g;
}
/** Rollen am Schnitt zwischen A und B: Tonschnitt-Stelle x Sekunden gegen den Bildschnitt (negativ = J, positiv = L), am Anschlag gekappt
 *  (Quelle, Filmrand, 0,1 s Ton je Seite). Danach gilt A.soundEnd = −x, B.soundStart = x; ohne Ton auf einer Seite 0. */
export function soundRoll(A: SoundShot, B: SoundShot, x: number, total: number): number {
  if (!A.cut || !B.cut) return 0;
  const ra = A.reach ?? NO_REACH;
  const rb = B.reach ?? NO_REACH;
  const lo = Math.max(-Math.min(rb.before, B.at), filmWindow(A, A.cut, total).a + 0.1 - A.len);
  const hi = Math.min(Math.max(0, Math.min(ra.after, total - A.at - A.len)), filmWindow(B, B.cut, total).b - 0.1);
  return Math.min(hi, Math.max(lo, x));
}
/** J/L so, wie der Schnitt sie zulässt (→ plan_schnitt_ausbau Phase 7), Oberfläche (beim Sichern) und Server (vor soundPlan) gleich:
 *  gerollte Schnitte bleiben gerollt, ein einseitiges J bzw. L am Nachbarn mit Ton wird zum Rollen ergänzt, alles am Anschlag gekappt;
 *  zwei Töne, die sich dann noch überlappen, treffen sich an der Bildkante (Verlängerungen weichen zuerst). null = Shot ohne Ton. */
export function fitSoundCuts(shots: readonly SoundShot[], total: number): ({ soundStart: number; soundEnd: number } | null)[] {
  const cuts = shots.map((s) => (s.cut ? { soundStart: s.cut.soundStart ?? 0, soundEnd: s.cut.soundEnd ?? 0 } : null));
  const shot = (k: number) => shots[k] as SoundShot;
  // Bildkanten in der Mitte der Blende zum Nachbarn: gerollt treffen sich dort die Tonkanten (−soundEnd = soundStart)
  const half = (k: number) => (k + 1 < shots.length ? Math.max(0, shot(k).at + shot(k).len - shot(k + 1).at) / 2 : 0);
  const edgeL = (k: number) => shot(k).at + (k > 0 ? half(k - 1) : 0);
  const edgeR = (k: number) => shot(k).at + shot(k).len - half(k);
  const c = (k: number) => cuts[k] as { soundStart: number; soundEnd: number };
  const sndL = (k: number) => edgeL(k) + c(k).soundStart;
  const sndR = (k: number) => edgeR(k) - c(k).soundEnd;
  const zero = (v: number) => Math.abs(v) < 0.001;
  const rolls = shots.slice(1).map((_, k) => {
    if (!cuts[k] || !cuts[k + 1]) return null;
    if (Math.abs(sndR(k) - sndL(k + 1)) < 0.005) return zero(c(k + 1).soundStart) ? null : c(k + 1).soundStart;
    if (c(k + 1).soundStart < 0 && zero(c(k).soundEnd)) return c(k + 1).soundStart;
    return c(k).soundEnd < 0 && zero(c(k + 1).soundStart) ? -c(k).soundEnd : null;
  });
  for (const [k, x] of rolls.entries()) {
    if (x === null) continue;
    const v = soundRoll({ ...shot(k), cut: { ...c(k), soundEnd: 0 } }, { ...shot(k + 1), cut: { ...c(k + 1), soundStart: 0 } }, x, total);
    c(k).soundEnd = v ? -v : 0;
    c(k + 1).soundStart = v;
  }
  for (const [k, s] of shots.entries()) {
    const cut = cuts[k];
    if (!cut) continue;
    const w = filmWindow(s, cut, total);
    if (cut.soundStart < 0 && w.a > cut.soundStart + 1e-6) cut.soundStart = w.a;
    if (cut.soundEnd < 0 && s.len - w.b > cut.soundEnd + 1e-6) cut.soundEnd = s.len - w.b;
  }
  const on = shots.flatMap((_, k) => (cuts[k] ? [k] : []));
  on.forEach((k, n) => {
    const q = on[n + 1];
    if (q === undefined || sndR(k) <= sndL(q) + 0.001) return;
    const m = Math.min(Math.max((edgeR(k) + edgeL(q)) / 2, sndL(q)), sndR(k));
    c(k).soundEnd = Math.max(c(k).soundEnd, edgeR(k) - m);
    c(q).soundStart = Math.max(c(q).soundStart, m - edgeL(q));
  });
  return cuts;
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

/** Effekt-Clip auf einer FX-Spur (→ plan_schnitt_ausbau Phase 6): wirkt auf das Filmbild darunter, nicht auf Text und Logo. */
export const FX_KINDS = ['glitch', 'rgb', 'flicker', 'scanlines', 'shake', 'flash', 'punch', 'blur', 'flare', 'leak'] as const;
export type FxKind = (typeof FX_KINDS)[number];
export interface CutEffect {
  kind: FxKind;
  /** 0 = FX 1 (wirkt zuerst), 1 = FX 2. */
  track: 0 | 1;
  at: number; len: number;
  /** Sekunden in den Effekt hinein, an denen der Clip beginnt (nach Teilen oder Kürzen links): Zufall und Verlauf laufen weiter wie ungeteilt. */
  start: number;
  /** Stärke 0–1; Ein-/Ausblende fahren sie über fadeIn/fadeOut von 0 hoch bzw. auf 0. */
  strength: number; fadeIn: number; fadeOut: number;
  /** Zufall (Glitch, Flackern, Wackeln; Flare und Leak Lage und Weg): gleicher Seed = gleiches Bild, live wie im Ergebnis. */
  seed: number;
  /** Eigener Regler je Art, 0–1: Glitch Blockgröße, RGB Richtung, Flackern/Wackeln Tempo, Scanlines Dichte, Zoom-Punch Zoom, Unschärfe 0 waagrecht/1 senkrecht, Flare/Leak Farbe (0 warm, 0,5 neutral, 1 kühl). */
  amount: number;
  /** Blitz: Farbe (#ffffff oder #000000); sonst ungenutzt. */
  color: string;
}
export const FX_DEFAULTS: Record<FxKind, Omit<CutEffect, 'kind' | 'track' | 'at' | 'seed'>> = {
  glitch: { start: 0, len: 0.5, strength: 0.6, fadeIn: 0, fadeOut: 0, amount: 0.5, color: '#ffffff' },
  rgb: { start: 0, len: 1, strength: 0.5, fadeIn: 0.1, fadeOut: 0.1, amount: 0, color: '#ffffff' },
  flicker: { start: 0, len: 1, strength: 0.5, fadeIn: 0, fadeOut: 0, amount: 0.5, color: '#ffffff' },
  scanlines: { start: 0, len: 2, strength: 0.4, fadeIn: 0.2, fadeOut: 0.2, amount: 0.5, color: '#ffffff' },
  shake: { start: 0, len: 1, strength: 0.5, fadeIn: 0.1, fadeOut: 0.2, amount: 0.5, color: '#ffffff' },
  flash: { start: 0, len: 0.25, strength: 1, fadeIn: 0, fadeOut: 0.2, amount: 0, color: '#ffffff' },
  punch: { start: 0, len: 0.4, strength: 0.6, fadeIn: 0, fadeOut: 0, amount: 0.5, color: '#ffffff' },
  blur: { start: 0, len: 0.5, strength: 0.6, fadeIn: 0.1, fadeOut: 0.1, amount: 0, color: '#ffffff' },
  flare: { start: 0, len: 3, strength: 0.6, fadeIn: 0.6, fadeOut: 0.8, amount: 0, color: '#ffffff' },
  leak: { start: 0, len: 3, strength: 0.6, fadeIn: 0.8, fadeOut: 1, amount: 0, color: '#ffffff' },
};
export function parseEffect(raw: unknown): CutEffect | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!o || !FX_KINDS.includes(o.kind as FxKind)) return null;
  const kind = o.kind as FxKind;
  const d = FX_DEFAULTS[kind];
  return {
    kind, track: o.track === 1 ? 1 : 0, at: num(o.at, 0, 0, 1e5), start: num(o.start, 0, 0, 1e5), len: num(o.len, d.len, 0.04, 600),
    strength: num(o.strength, d.strength, 0, 1), fadeIn: num(o.fadeIn, d.fadeIn, 0, 10), fadeOut: num(o.fadeOut, d.fadeOut, 0, 10),
    seed: Math.round(num(o.seed, 1, 0, 1e6)), amount: num(o.amount, d.amount, 0, 1),
    color: o.color === '#000000' ? '#000000' : '#ffffff',
  };
}
/** Werte eines Effekts für ein Filmbild, alle Längen als Anteil der Filmbreite/-höhe: live und Server rechnen daraus (fxFrame). */
export interface FxFrame {
  /** Verschiebung und Zoom um die Mitte (Wackeln, Zoom-Punch). */
  dx: number; dy: number; zoom: number;
  /** RGB-Versatz: Rot nach (rx, ry), Blau nach (−rx, −ry). */
  rx: number; ry: number;
  /** Verrutschte Bänder/Blöcke: Rechteck und sein Versatz. */
  blocks: { x: number; y: number; w: number; h: number; dx: number; dy: number }[];
  /** Fläche über dem Bild (Blitz, Flackern). */
  fill: { color: string; alpha: number } | null;
  /** Unschärfe in einer Richtung, sigma als Anteil der Breite ('x') bzw. Höhe ('y'). */
  blur: { sigma: number; dir: 'x' | 'y' } | null;
  /** Scanlines: Abstand als Anteil der Höhe, Deckkraft der dunklen Linie. */
  scan: { gap: number; alpha: number } | null;
  /** Lens Flare und Light Leak: Lichtflecken, mit screen über das Bild gelegt (lightSvg). */
  light: LightSpot[] | null;
}
/** Verlauf eines Lichtflecks von der Mitte zum Rand (Deckkraft): weicher Fleck, heller Kern, Geisterbild mit hellerem Rand, Ring. */
const LIGHT_SHAPES = {
  soft: Array.from({ length: 13 }, (_, i) => (Math.exp(-4 * (i / 12) ** 2) - Math.exp(-4)) / (1 - Math.exp(-4))),
  core: Array.from({ length: 17 }, (_, i) => Math.min(1, 1.25 * (1 - i / 16) ** 2 / (1 + 14 * (i / 16) ** 2))),
  ghost: [0.45, 0.45, 0.46, 0.48, 0.52, 0.58, 0.66, 0.78, 0.92, 1, 0.72, 0.25, 0],
  ring: Array.from({ length: 25 }, (_, i) => (i > 14 && i < 24 ? Math.sin(Math.PI * (i - 14) / 10) ** 2 : 0)),
} as const;
/** Lichtfleck: Mitte als Anteil von Filmbreite/-höhe, Halbachsen als Anteil der kurzen Filmseite, rot in Grad. */
export interface LightSpot { x: number; y: number; rx: number; ry: number; rot: number; shape: keyof typeof LIGHT_SHAPES; color: string; alpha: number }
/** Lichtflecken als SVG für Browser und sharp; id je Ebene eindeutig, Verlaufs-IDs gelten im ganzen Dokument. */
export function lightSvg(spots: readonly LightSpot[], w: number, h: number, id = 'l'): string {
  const u = Math.min(w, h);
  const f = (x: number) => x.toFixed(3);
  const defs = new Map<string, string>();
  const body = spots.map((s) => {
    const key = `${id}-${s.shape}-${s.color.slice(1)}`;
    const stops = LIGHT_SHAPES[s.shape];
    if (!defs.has(key)) defs.set(key, `<radialGradient id="${key}">${stops.map((a, i) => `<stop offset="${f(i / (stops.length - 1))}" stop-color="${s.color}" stop-opacity="${a.toFixed(4)}"/>`).join('')}</radialGradient>`);
    const [x, y] = [f(s.x * w), f(s.y * h)];
    return `<ellipse cx="${x}" cy="${y}" rx="${f(s.rx * u)}" ry="${f(s.ry * u)}"${s.rot ? ` transform="rotate(${f(s.rot)} ${x} ${y})"` : ''} fill="url(#${key})" fill-opacity="${s.alpha.toFixed(4)}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>${[...defs.values()].join('')}</defs><rect width="${w}" height="${h}" fill="#000"/>${body}</svg>`;
}
/** Farbe zwischen warm (0), neutral (0,5) und kühl (1). */
function lightTone(tones: readonly [string, string, string], a: number): string {
  const [p, q, k] = a < 0.5 ? [tones[0], tones[1], a * 2] : [tones[1], tones[2], a * 2 - 1];
  return `#${[1, 3, 5].map((i) => {
    const [x, y] = [parseInt(p.slice(i, i + 2), 16), parseInt(q.slice(i, i + 2), 16)];
    return Math.round(x + (y - x) * k).toString(16).padStart(2, '0');
  }).join('')}`;
}
/** Lens Flare zur Sekunde t: die Quelle wandert auf einer langsamen Schleife, die Geisterbilder liegen auf der Achse durch die Bildmitte; r = fester Zufall je Kanal. */
function flareSpots(t: number, s: number, tone: number, r: (k: number) => number): LightSpot[] {
  const wave = (k: number, period: number) => Math.sin(2 * Math.PI * ((t / period) * (r(k) < 0.5 ? -1 : 1) + r(k + 1)));
  // nie mittig: die Achse der Geisterbilder läuft sonst senkrecht durchs Bild
  const x = (r(107) < 0.5 ? 0.24 : 0.76) + 0.15 * wave(100, 16 + 6 * r(102));
  const y = 0.27 + 0.13 * wave(103, 22 + 8 * r(105));
  const tint = lightTone(['#ffb27a', '#ffeedd', '#9cc4ff'], tone);
  const pale = lightTone(['#ffe9cf', '#fffaf2', '#e2efff'], tone);
  const glow = s * (1 + 0.05 * wave(106, 3.7));
  const spot = (shape: LightSpot['shape'], rx: number, alpha: number, color: string, more: Partial<LightSpot> = {}): LightSpot => ({ x, y, rx, ry: rx, rot: 0, shape, color, alpha: Math.min(1, alpha), ...more });
  const out = [spot('soft', 1.25, 0.34 * glow, tint), spot('soft', 0.5, 0.36 * glow, tint), spot('ring', 0.52, 0.05 * glow, lightTone(['#ffc49a', '#ffe6d6', '#b4d2ff'], tone))];
  // Geisterbilder: Größe, Lage und Ton je Platz aus dem Seed; dort = 1 ist die Bildmitte
  const ghosts = ['#ffd2a4', '#c6e6c8', '#bcd4ff', '#ffc2b4', '#cfe4f2', '#f2d6ff'];
  ghosts.forEach((c, i) => {
    const d = 0.45 + i * 0.36 + 0.2 * r(110 + i);
    const size = 0.025 + 0.1 * r(120 + i) * (i % 2 ? 1 : 0.55);
    out.push(spot('ghost', size, (0.06 + 0.08 * r(130 + i)) * glow, c, { x: x + (0.5 - x) * d, y: y + (0.5 - y) * d }));
  });
  // Strahlen: sehr flache Ellipsen, drehen sich kaum merklich mit der Lage; einer waagrecht und lang wie bei anamorphen Linsen
  out.push(spot('soft', 1.2, 0.3 * glow, tint, { ry: 0.014 }));
  for (let i = 0; i < 7; i++) {
    out.push(spot('soft', 0.1 + 0.3 * r(140 + i) ** 2, (0.16 + 0.2 * r(150 + i)) * glow, pale, { ry: 0.013, rot: i * (180 / 7) + 16 * r(160 + i) + 14 * (x - 0.5) }));
  }
  out.push(spot('soft', 0.2, 0.4 * glow, pale), spot('core', 0.42, 1.1 * glow, pale));
  return out;
}
/** Light Leak zur Sekunde t: ein Saum am Rand und fünf große Flecken, die nacheinander von dort durchs Bild ziehen; am Umbruch ist ihre Deckkraft 0. */
function leakSpots(t: number, s: number, tone: number, r: (k: number) => number): LightSpot[] {
  const right = r(200) < 0.5;
  const side = (x: number) => (right ? 1 - x : x);
  const tones = [['#f0562e', '#e8a491', '#4678c8'], ['#ff8f4a', '#f2cdb0', '#62a6d8'], ['#e2485a', '#d9a6b6', '#6f68c4'], ['#ffb877', '#fbe6cf', '#a4d6ea'], ['#f5703a', '#ecb8a0', '#5290d0']] as const;
  const breath = Math.sin(2 * Math.PI * (t / 5.3 + r(201)));
  const out: LightSpot[] = [{ x: side(-0.06), y: 0.3 + 0.4 * r(202), rx: 0.62, ry: 1.25, rot: 10 * (r(203) - 0.5), shape: 'soft', color: lightTone(tones[0], tone), alpha: s * (0.62 + 0.14 * breath) }];
  tones.forEach((c, i) => {
    const p0 = t / 11 + (i + 0.7 * r(210 + i)) / tones.length;
    const p = p0 - Math.floor(p0);
    const swell = Math.sin(Math.PI * Math.pow(p, 0.7)) ** 2;
    out.push({
      x: side(-0.35 + 1.6 * p), y: 0.1 + 0.8 * r(220 + i) + 0.08 * Math.sin(2 * Math.PI * (t / 13 + r(230 + i))),
      rx: 0.45 + 0.35 * r(240 + i), ry: 0.6 + 0.5 * r(250 + i), rot: 50 * (r(260 + i) - 0.5), shape: 'soft', color: lightTone(c, tone), alpha: s * swell * (0.5 + 0.3 * r(270 + i)),
    });
  });
  // heller Kern am Saum, wo der Film am stärksten belichtet wäre
  out.push({ x: side(-0.03), y: 0.25 + 0.5 * r(204), rx: 0.26, ry: 0.7, rot: 0, shape: 'soft', color: lightTone(['#ffd9a8', '#fff3e6', '#d4ecff'], tone), alpha: s * (0.6 + 0.12 * breath) });
  return out;
}
const FX_P = 67108859;
/** Zufall in [0, 1) aus Bild N, Seed und Kanal k: nur ganze Zahlen unter 2^53 und mod wie ffmpeg, darum dort bitgleich nachrechenbar. */
export function fxRand(N: number, seed: number, k: number): number {
  const mod = (a: number) => a - Math.floor(a / FX_P) * FX_P;
  let x = mod(N * 1103 + seed * 7919 + k * 104729 + 12345);
  x = mod(x * x + 1013);
  x = mod(x * x + 7);
  return x / FX_P;
}
/** fxRand als ffmpeg-Ausdruck über Register 0; q ist ein Ausdruck für die ganze Zahl N. */
export function fxRandExpr(q: string, seed: number, k: number): string {
  const m = `st(0,ld(0)-floor(ld(0)/${FX_P})*${FX_P})`;
  return `(st(0,(${q})*1103+${seed * 7919 + k * 104729 + 12345});${m};st(0,ld(0)*ld(0)+1013);${m};st(0,ld(0)*ld(0)+7);${m};ld(0)/${FX_P})`;
}
/** Tempo (Flackern, Wackeln): ein Zufallswert alle so viele Bilder, amount 0 ≈ 0,25 s, 1 = jedes Bild. */
export function fxStep(e: CutEffect, fps: number): number {
  return Math.max(1, Math.round(fps * (0.25 - 0.21 * e.amount)));
}
/** Effekte, die wirken: eine ausgeblendete Spur wirkt weder live noch im Ergebnis, gespeichert bleibt sie. */
export function fxActive(effects: readonly CutEffect[], mute: { fx1?: boolean; fx2?: boolean }): CutEffect[] {
  return effects.filter((e) => !(e.track === 0 ? mute.fx1 : mute.fx2));
}
/** Scanlines in Filmpixeln: Periode ein Vielfaches von 4, dunkel ist die untere Hälfte (y mod p ≥ p/2) – so liegt jedes 2×2-Farbfeld
 *  von yuv420p ganz in einer Linie, sonst verschmiert die Farbe zwischen hell und dunkel (gemessen 22.12.2026). */
export function fxScanPeriod(gap: number, filmH: number): number {
  return Math.max(4, 4 * Math.round((gap * filmH) / 4));
}
/** Zoom-Punch: so lange klingt der Zoom ab. */
export const FX_PUNCH_S = 0.4;
/** Bänder und Blöcke des Glitch: so viele Plätze, jeder behält seine Größe über den ganzen Effekt (Server: ein crop je Platz). */
export const FX_BLOCKS = 8;
/** Filmbilder eines Effekts: first ≤ N < end; origin = Bild, an dem der ungeteilte Effekt begann (at − start). */
export function fxSpan(e: CutEffect, fps: number): { first: number; end: number; origin: number } {
  return { first: Math.ceil(e.at * fps - 1e-6), end: Math.ceil((e.at + e.len) * fps - 1e-6), origin: Math.ceil((e.at - e.start) * fps - 1e-6) };
}
/** Stärke zur Sekunde u im Effekt mit Ein- und Ausblende; Server-Ausdrücke rechnen dieselbe Folge (→ plan_schnitt_ausbau Phase 6). */
export function fxLevel(e: CutEffect, u: number): number {
  return e.strength * Math.max(0, Math.min(1, e.fadeIn > 0 ? u / e.fadeIn : 1, e.fadeOut > 0 ? (e.len - u) / e.fadeOut : 1));
}
/** Werte des Effekts im Filmbild N, null außerhalb; Reihenfolge beim Anwenden: Zoom/Verschieben, Blöcke, RGB, Unschärfe, Fläche, Scanlines, Licht. */
export function fxFrame(e: CutEffect, N: number, fps: number): FxFrame | null {
  const { first, end, origin } = fxSpan(e, fps);
  if (N < first || N >= end) return null;
  // Zufall und Verlauf zählen ab dem Anfang des ungeteilten Effekts (at − start), die Blenden am sichtbaren Clip
  const m = N - origin;
  const uv = N / fps - (e.at - e.start);
  const s = fxLevel(e, N / fps - e.at);
  const r = (q: number, k: number) => fxRand(q, e.seed, k);
  const n = fxStep(e, fps);
  const f: FxFrame = { dx: 0, dy: 0, zoom: 1, rx: 0, ry: 0, blocks: [], fill: null, blur: null, scan: null, light: null };
  if (e.kind === 'glitch') {
    // je Bild neu: Plätze 0–3 volle Bänder, 4–7 Blöcke; Höhe aus amount, ruhende Plätze mit Versatz 0
    const base = 0.02 + 0.1 * e.amount;
    for (let i = 0; i < FX_BLOCKS; i++) {
      const band = i < 4;
      const h = base * (0.4 + 0.6 * r(0, 60 + i));
      const w = band ? 1 : Math.min(1, 3 * h);
      const on = r(m, 10 + i) < 0.25 + 0.5 * s;
      f.blocks.push({
        x: band ? 0 : r(m, 20 + i) * (1 - w), y: r(m, 30 + i) * (1 - h), w, h,
        dx: on ? (r(m, 40 + i) * 2 - 1) * 0.1 * s : 0, dy: on && !band ? (r(m, 50 + i) * 2 - 1) * 0.03 * s : 0,
      });
    }
    f.rx = (r(m, 1) * 2 - 1) * 0.012 * s;
  } else if (e.kind === 'rgb') {
    // Richtung als Winkel: amount 0 = Rot nach rechts, 0,5 = nach unten, 1 = nach links
    const d = 0.01 * s;
    f.rx = d * Math.cos(e.amount * Math.PI);
    f.ry = d * Math.sin(e.amount * Math.PI);
  } else if (e.kind === 'flicker') {
    f.fill = { color: '#000000', alpha: s * r(Math.floor(m / n), 2) };
  } else if (e.kind === 'scanlines') {
    // amount 0 = grob (16 px bei 1080p), 1 = fein (4 px); gezeichnet wird mit fxScanPeriod
    f.scan = { gap: (4 + 12 * (1 - e.amount)) / 1080, alpha: s };
  } else if (e.kind === 'shake') {
    // weich zwischen Zufallswerten alle n Bilder; Zoom 1 + 2,5·A deckt den größten Versatz, es wird nie ein Rand sichtbar
    const q = Math.floor(m / n);
    const t = (m - q * n) / n;
    const sm = t * t * (3 - 2 * t);
    const noise = (k: number) => (r(q, k) * (1 - sm) + r(q + 1, k) * sm) * 2 - 1;
    const a = 0.03 * s;
    f.dx = a * noise(3);
    f.dy = a * noise(4);
    f.zoom = 1 + 2.5 * a;
  } else if (e.kind === 'flash') {
    f.fill = { color: e.color, alpha: s };
  } else if (e.kind === 'punch') {
    // voll im ersten Bild, klingt quadratisch in FX_PUNCH_S ab, unabhängig von der Cliplänge (sonst änderte Teilen den Verlauf); amount = Zoom 5–50 %
    const p = Math.max(0, 1 - uv / FX_PUNCH_S);
    f.zoom = 1 + (0.05 + 0.45 * e.amount) * s * p * p;
  } else if (e.kind === 'flare' || e.kind === 'leak') {
    // Zufall fest je Effekt, die Bewegung kommt nur aus der Zeit: stetig und unabhängig von der Cliplänge
    f.light = (e.kind === 'flare' ? flareSpots : leakSpots)(uv, s, e.amount, (k) => r(0, k));
  } else {
    f.blur = { sigma: 0.015 * s, dir: e.amount < 0.5 ? 'x' : 'y' };
  }
  return f;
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
export interface ProjectInfo { id: string; kind: ProjectKind; name: string; updated: number; thumb: boolean; broken?: boolean; collections?: string[] }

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
