import { AUDIO_NAME, audioName, benchStage, CHAIN_MAX, coverFit, parseStage, type ChainRequest, type DurationStats, type FieldSpec, type Figure, type Text, type GenerateRequest, type Generation, type ImageSource, type Mode, type ModelInfo, type ParamValue, type PromptTemplate, type WorkflowInfo } from '@brennglas/shared';
import { api, audioUrl, GEN_DRAG, imageUrl, refUrl, videoUrl } from '../api.ts';
import { fillRange, copyText, h } from '../dom.ts';
import { lang, t, tx } from '../i18n.ts';
import { commercialLabel, ensureLicense } from './license.ts';
import { BENCH_UNIT_MS, MIN_RUNS, afterMs, benchTimes, refFactor, shortDuration } from '../bench.ts';
import { ASSIST_NO_CAMERA, ASSIST_TARGET, chooseMode, chooseModel, installed, kindOf, MODES, readMemory, withChain, type MenuMemory } from '../menu.ts';
import { clock } from '../progress.ts';
import { afterPanel } from './after.ts';
import { chainEditor, type ChainEditor, type Piece } from './chain.ts';
import { modelMenu } from './model-menu.ts';

/** Ein Bild der Leiste; file wird erst beim Absenden hochgeladen. */
interface Item {
  src: { kind: 'file'; file: Blob } | ImageSource;
  url: string;
  name: string;
  /** Video (Galerie oder Platte): Bildrate und Frame-Zahl für den Frame-Zähler der Kachel, Maße für den Upscale-Faktor. */
  clip?: { fps: number; frames: number; width?: number; height?: number };
  /** Bilderkette: das Stück bis zum nächsten Bild. */
  next?: Piece;
}

/** Ein Video, das noch hochlädt; zieht beim Modellwechsel mit in die neue Leiste um (drain → follow). */
interface Upload {
  file: File;
  pct: number;
  redraw: () => void;
  done: Promise<{ source: string; clip: NonNullable<Item['clip']> }>;
}

interface Field {
  el: HTMLElement;
  get(): ParamValue | undefined;
  set(v: ParamValue | undefined): void;
  /** Video lädt noch hoch: abgesendet ginge der Auftrag still ohne es los. */
  busy?(): boolean;
  /** Video- und Audiofelder: Datei übernehmen (Einfügen). */
  take?(f: File): void;
  /** Nur Auswahlfelder: Optionen austauschen, der Wert bleibt wenn möglich. */
  setOptions?(options: string[], labels: Record<string, Text>): void;
  /** Nur Regler: engere Obergrenze (Länge der Vorlage), null = die des Felds. */
  limitTo?(max: number | null): void;
}

interface ImageField {
  el: HTMLElement;
  max: number;
  get(): Item[];
  set(items: Item[]): void;
  add(it: Item): void;
  take(f: Blob | null | undefined, name?: string): void;
  busy(): boolean;
  /** Leert die Leiste und gibt Bilder und laufende Uploads heraus, für den Umzug in ein anderes Formular. */
  drain(): { items: Item[]; uploads: Upload[] };
  /** Laufenden Upload übernehmen: Fortschritt hier zeigen, fertig hier ablegen. */
  follow(u: Upload): void;
  /** Höchstzahl ändern, ohne Bilder zu verwerfen (Szene: Figuren belegen Referenzplätze). */
  limit(n: number): void;
}

/** Figuren für eine neue Szene: leere Fläche im Format, je Figur Porträt + Blatt als Referenz. → plan_referenz */
interface FigurePicker {
  el: HTMLElement;
  /** Format der leeren Fläche, eigenes Feld unter dem Figuren-Block, nur mit gewählten Figuren sichtbar. */
  format: HTMLElement;
  get(): string[];
  aspect(): number;
  set(ids: string[], aspect?: number): void;
  update(list: Figure[]): void;
}

interface WorkflowForm {
  wf: WorkflowInfo;
  section: HTMLElement;
  prompt: HTMLTextAreaElement | null;
  fields: Map<string, Field>;
  image: { key: string; field: ImageField } | null;
  figures: FigurePicker | null;
  /** Beim Zeigen des Formulars: veränderliche Auswahl (eigene LoRAs) neu holen. */
  refresh?: () => void;
  chain?: ChainEditor;
  /** Weiterführen: das Video-Feld und, sobald bekannt, Länge und Maße des Videos darin. */
  tail?: { field: Field; info: ClipInfo | null };
  /** Cover: Tempo und Tonart der Vorlage. */
  detect?: Detect;
}

interface Detect {
  /** Diese Felder behalten ihren Wert, bis die Vorlage wechselt (Remix). */
  keep(keys: Iterable<string>): void;
  /** Noch nicht gemessen: weglassen, dann setzt sie das Backend. */
  pending(): string[];
}

type ClipInfo = Awaited<ReturnType<typeof api.videoFrame>>;

export interface InputPanel {
  el: HTMLElement;
  /** Ergebnis als Eingangsbild in den Modus übernehmen, mit dem dort gewählten Modell. */
  continueFrom(g: Generation, mode: Mode): void;
  /** Video weiterführen: ins Formular „Weiterführen“ legen. */
  extendFrom(g: Generation): void;
  /** Musikstück neu einspielen: als Vorlage ins Formular „Cover“, Stil und Tempo gehen mit. */
  coverFrom(g: Generation): void;
  hasMode(mode: Mode): boolean;
  remix(g: Generation): void;
  /** Ergebnis als weiteres Bild in die Leiste, im Bearbeiten-Modus. */
  addReference(g: Generation): void;
  /** Kurzname des Zielmodells; g = null wie bei addReference (ohne Herkunft). */
  targetName(g: Generation | null, mode: Mode): string | null;
  /** Figurenliste hat sich geändert (angelegt, Blatt fertig, gelöscht). */
  setFigures(list: Figure[]): void;
  /** Fehlende Dateien neu übernehmen (z. B. sobald ComfyUI antwortet). */
  setModels(list: ModelInfo[]): void;
  /** In den Bearbeiten-Modus und diese Figur für die nächste Szene wählen. */
  useFigure(id: string): void;
  /** Ein Job ist fertig: eigene Laufzeiten neu holen. */
  refreshTimes(): void;
  /** Ein Werkzeug (Schnitt, Bildbearbeitung) statt der Modell-Einstellungen zeigen. */
  openTool(tool: Tool): void;
  /** Zurück zum zuletzt gewählten Modell. */
  closeTool(): void;
  /** Meldung unter dem Absende-Knopf räumen, etwa wenn ein Werkzeug neu beginnt (Neu, Öffnen). */
  clearError(): void;
}

/** Werkzeug (Reiter in der Kopfleiste): eigene Einstellungen links, der Absende-Knopf ruft submit. */
export interface Tool {
  section: HTMLElement;
  submitLabel: string;
  busyLabel: string;
  enter(): void;
  leave(): void;
  submit(): Promise<void>;
  /** Steht links neben dem Absende-Knopf, solange das Werkzeug offen ist (Schnitt: Vorschau). */
  beside?: HTMLElement;
}

const lbl = (spec: FieldSpec, key: string) => h('span', { class: 'lbl' }, tx(spec.label) ?? key);

/** Vorlage füllt den Prompt vor; eigener Text wird nur nach Rückfrage ersetzt, die erste [Stelle] ist danach markiert. */
function templateField(list: PromptTemplate[], prompt: HTMLTextAreaElement, sound: () => Field | undefined): HTMLElement {
  const sel = h('select', {}, h('option', { value: '' }, t('tpl.none')), ...list.map((x, i) => h('option', { value: String(i) }, x.label[lang])));
  const hint = h('small', { class: 'opt-hint hidden' });
  let prev = '';
  // Pfeiltasten im geschlossenen select lösen change aus: dann bleibt der Fokus hier (WCAG 3.2.2)
  let byKey = false;
  const showHint = () => {
    const tpl = list[Number(sel.value)];
    hint.textContent = sel.value && tpl ? `${tpl.hint[lang]} ${t('tpl.fill')}` : '';
    hint.classList.toggle('hidden', !hint.textContent);
  };
  // Prompt inzwischen ausgefüllt oder von außen gesetzt (Weiter bearbeiten, Remix): sonst löst dieselbe Vorlage kein change aus
  const sync = () => {
    if (sel.value && list[Number(sel.value)]?.text !== prompt.value) {
      sel.value = prev = '';
      showHint();
    }
  };
  sel.addEventListener('keydown', () => { byKey = true; });
  sel.addEventListener('pointerdown', () => { byKey = false; sync(); });
  sel.addEventListener('focus', sync);
  sel.addEventListener('change', () => {
    const tpl = sel.value ? list[Number(sel.value)] : undefined;
    const own = prompt.value.trim() !== '' && !list.some((x) => x.text === prompt.value);
    if (tpl && own && !window.confirm(t('tpl.replace'))) sel.value = prev;
    else if (tpl) {
      prompt.value = tpl.text;
      if (tpl.sound !== undefined) sound()?.set(tpl.sound);
      const m =/\[[^\]]*\]/.exec(tpl.text);
      if (!byKey) {
        prompt.focus();
        if (m) prompt.setSelectionRange(m.index, m.index + m[0].length);
      }
    }
    prev = sel.value;
    showHint();
  });
  return h('label', {}, h('span', { class: 'lbl' }, t('tpl.label')), sel, hint);
}

function selectField(key: string, spec: FieldSpec): Field {
  const sel = h('select', {}, ...(spec.options ?? []).map((o) => h('option', { value: o, selected: o === spec.default }, tx(spec.optionLabels?.[o]) ?? o)));
  const hint = h('small', { class: 'opt-hint' });
  const showHint = () => {
    hint.textContent = tx(spec.optionHints?.[sel.value]) ?? '';
    hint.classList.toggle('hidden', !hint.textContent);
  };
  sel.addEventListener('change', showHint);
  showHint();
  return {
    el: h('label', {}, lbl(spec, key), sel, hint),
    get: () => sel.value,
    set: (v) => { if (typeof v === 'string') sel.value = v; showHint(); },
    setOptions: (options, labels) => {
      const v = sel.value;
      sel.replaceChildren(...options.map((o) => h('option', { value: o }, tx(labels[o]) ?? o)));
      if (options.includes(v)) sel.value = v;
      showHint();
    },
  };
}

/** Bei MP zusätzlich die Kante eines gleich großen Quadrats in K: 4 MP ≈ 2K, 16 MP ≈ 4K. */
function unitText(v: number, unit: string): string {
  if (unit !== 'MP') return `${v} ${unit}`;
  const k = Math.round(Math.sqrt(v) * 10) / 10;
  return `${v} MP · ${k.toLocaleString(lang)}K`;
}

function presetField(key: string, spec: FieldSpec): Field {
  const presets = spec.presets ?? [];
  let value = Number(spec.default ?? presets[0]?.value);
  const buttons = presets.map((p) =>
    h('button', { type: 'button', class: 'seg', onclick: () => pick(p.value) }, tx(p.label) ?? '', spec.unit ? h('small', {}, unitText(p.value, spec.unit)) : null));
  function pick(v: number) {
    value = v;
    buttons.forEach((b, i) => b.classList.toggle('on', presets[i]?.value === v));
  }
  pick(value);
  return {
    el: h('div', { class: 'field' }, lbl(spec, key), h('div', { class: 'segs', style: `--n:${presets.length}` }, ...buttons)),
    get: () => value,
    set: (v) => { if (typeof v === 'number') pick(v); },
  };
}

function seedField(key: string, spec: FieldSpec): Field {
  const input = h('input', { type: 'text', inputmode: 'numeric', placeholder: t('form.random') });
  const dice = h('button', { type: 'button', class: 'icon', title: t('form.randomTitle'), onclick: () => { input.value = ''; } }, '↻');
  return {
    el: h('label', {}, lbl(spec, key), h('div', { class: 'row' }, input, dice)),
    // Keine Zahl: als Text schicken, damit der Server sie mit Meldung ablehnt statt NaN → null → 0
    get: () => {
      const s = input.value.trim();
      return s === '' ? undefined : Number.isFinite(Number(s)) ? Number(s) : s;
    },
    set: (v) => { input.value = v === undefined ? '' : String(v); },
  };
}

function sliderField(key: string, spec: FieldSpec): Field {
  const input = h('input', { type: 'range', min: spec.min, max: spec.max, step: spec.step, value: String(spec.default ?? spec.min) });
  const out = h('span', { class: 'slider-val' });
  const show = () => { out.textContent = spec.max === 1 ? `${Math.round(Number(input.value) * 100)} %` : input.value; };
  input.addEventListener('input', show);
  show();
  return {
    el: h('label', {}, lbl(spec, key), h('div', { class: 'row' }, input, out), spec.hint ? h('small', { class: 'opt-hint' }, tx(spec.hint) ?? '') : null),
    get: () => Number(input.value),
    set: (v) => { if (typeof v === 'number') { input.value = String(v); fillRange(input); show(); } },
    limitTo: (max) => { input.max = String(Math.min(max ?? Infinity, spec.max ?? Infinity)); fillRange(input); show(); },
  };
}

/** Maße eines Bilds der Leiste; Galerie-Einträge zeigen nur ein Vorschaubild, die Größe steht am Eintrag. */
async function itemSize(it: Item): Promise<{ w: number; h: number } | null> {
  try {
    if (it.src.kind === 'output') {
      const g = await api.generation(it.src.id);
      return g.width && g.height ? { w: g.width, h: g.height } : null;
    }
    if (it.src.kind === 'video') return it.clip?.width && it.clip.height ? { w: it.clip.width, h: it.clip.height } : null;
    if (it.src.kind === 'input' && it.src.index === 0) {
      const s = await api.inputSize(it.src.id);
      return s.width && s.height ? { w: s.width, h: s.height } : null;
    }
    const img = new Image();
    img.src = it.url;
    await img.decode();
    return { w: img.naturalWidth, h: img.naturalHeight };
  } catch {
    return null;
  }
}

const FACTORS = [2, 2.5, 3, 3.5, 4];

/** Zielgröße als Faktor des Hauptbilds (×2 … maxFactor), gesendet wird die lange Kante in px (→ plan_upscaler_neu Phase 4). */
function factorField(key: string, spec: FieldSpec): Field & { source(it: Item | undefined): void } {
  const input = h('input', { type: 'range', min: 0, step: 1 });
  const out = h('span', { class: 'factor-val' });
  const note = h('small', { class: 'factor-note' });
  let size: { w: number; h: number } | null = null;
  let stops: number[] = [];
  let wanted = Number(spec.default);
  let ticket = 0;
  const longEdge = () => (size ? Math.max(size.w, size.h) : 0);
  const target = () => Math.min(spec.max ?? Infinity, Math.round(longEdge() * (stops[Number(input.value)] ?? 1)));
  function show() {
    if (!size) { out.textContent = '–'; note.textContent = t('form.factorNoImage'); return; }
    const f = stops[Number(input.value)] ?? 1;
    const s = target() / longEdge();
    out.textContent = `×${f.toLocaleString(lang, { maximumFractionDigits: 2 })} → ${Math.round(size.w * s)} × ${Math.round(size.h * s)} px`;
    note.textContent = target() > 8192 ? t('form.factorTiles') : '';
    fillRange(input);
  }
  /** Nächste Stufe zur gewünschten Pixelzahl, damit Remix und Vorgabe wieder treffen. */
  function place() {
    if (!size) return show();
    const f = wanted / longEdge();
    let best = 0;
    stops.forEach((x, i) => { if (Math.abs(x - f) < Math.abs((stops[best] ?? 0) - f)) best = i; });
    input.value = String(best);
    show();
  }
  input.addEventListener('input', () => { wanted = target(); show(); });
  show();
  return {
    // Text unter dem Regler: daneben änderte er beim Schieben dessen Breite, der Regler flackerte
    el: h('label', {}, lbl(spec, key), input, h('div', { class: 'factor-out' }, out, note)),
    get: () => (size ? target() : undefined),
    set: (v) => { if (typeof v === 'number') { wanted = v; place(); } },
    source(it) {
      const mine = ++ticket;
      size = null; // bis die neue Größe da ist, gälte sonst die des vorigen Bilds
      show();
      if (!it) return;
      void itemSize(it).then((sz) => {
        if (mine !== ticket) return;
        const maxF = sz ? Math.min(spec.maxFactor ?? 4, (spec.max ?? Infinity) / Math.max(sz.w, sz.h)) : 1;
        size = sz && maxF > 1 ? sz : null;
        if (sz && maxF <= 1) { note.textContent = t('form.factorAtMax'); return; }
        stops = FACTORS.filter((x) => x < maxF - 0.01);
        stops.push(maxF);
        input.max = String(stops.length - 1);
        input.disabled = stops.length < 2;
        place();
      });
    },
  };
}

function textField(key: string, spec: FieldSpec): Field {
  const start = { spellcheck: false, placeholder: tx(spec.placeholder) ?? '', value: typeof spec.default === 'string' ? spec.default : '' };
  const input = spec.multiline ? h('textarea', { rows: 6, ...start }) : h('input', { type: 'text', ...start });
  return {
    el: h('label', {}, lbl(spec, key), input, spec.hint ? h('small', { class: 'opt-hint' }, tx(spec.hint) ?? '') : null),
    // Optional: leer heißt bewusst leer (kein Trigger), nicht „Server, nimm den Standard“
    get: () => (input.value.trim() === '' && !spec.optional ? undefined : input.value.trim()),
    set: (v) => { input.value = v === undefined ? '' : String(v); },
  };
}

function numberField(key: string, spec: FieldSpec): Field {
  const input = h('input', {
    type: 'number', min: spec.min, max: spec.max, step: spec.type === 'int' ? 1 : 'any',
    value: spec.default === undefined ? undefined : String(spec.default),
  });
  return {
    el: h('label', {}, lbl(spec, key), input),
    get: () => (input.value === '' ? undefined : Number(input.value)),
    set: (v) => { input.value = v === undefined ? '' : String(v); },
  };
}

function boolField(key: string, spec: FieldSpec): Field {
  const input = h('input', { type: 'checkbox', checked: spec.default !== false });
  return {
    el: h('label', { class: 'check' }, tx(spec.label) ?? key, input),
    get: () => input.checked,
    set: (v) => { if (typeof v === 'boolean') input.checked = v; },
  };
}

const refToken = (token: string, n: number) => token.replace('{n}', String(n)).replace('{i}', String(n - 1));

// Beschriftung wie das Format-Feld bei Text zu Bild
export const ASPECTS: [string, number][] = [['16:9 (Widescreen)', 16 / 9], ['9:16 (Portrait Widescreen)', 9 / 16], ['1:1 (Square)', 1],
  ['4:3 (Standard)', 4 / 3], ['3:4 (Portrait Standard)', 3 / 4], ['3:2 (Photo)', 3 / 2], ['2:3 (Portrait Photo)', 2 / 3], ['21:9 (Ultrawide)', 21 / 9]];

function figurePicker(token: string, onChange: (n: number) => void): FigurePicker {
  let list: Figure[] = [];
  let chosen: string[] = [];
  // Nur die gewählten als Chips, der Rest im Dropdown – bleibt kurz, auch bei vielen Figuren
  const chips = h('div', { class: 'fig-chips' });
  const add = h('select', { class: 'fig-add-select' });
  add.addEventListener('change', () => {
    if (add.value) chosen = [...chosen, add.value];
    render();
  });
  const aspect = h('select', {}, ...ASPECTS.map(([l, v]) => h('option', { value: String(v) }, l)));
  const hint = h('small', { class: 'opt-hint' });
  const format = h('label', { class: 'hidden' }, h('span', { class: 'lbl' }, t('scene.format')), aspect);
  const el = h('div', { class: 'field hidden' }, h('span', { class: 'lbl' }, t('scene.figures')), h('div', { class: 'fig-pick' }, chips, add), hint);

  function render() {
    const ready = list.filter((f) => f.sheet?.status === 'done');
    chosen = chosen.filter((id) => ready.some((f) => f.id === id)).slice(0, 3);
    chips.replaceChildren(...chosen.map((id) => {
      const f = ready.find((x) => x.id === id);
      return h('span', { class: 'fig-chip' }, f?.name ?? id,
        h('button', { type: 'button', title: t('drop.remove'), onclick: () => { chosen = chosen.filter((x) => x !== id); render(); } }, '×'));
    }));
    const rest = ready.filter((f) => !chosen.includes(f.id));
    add.replaceChildren(h('option', { value: '' }, t(chosen.length ? 'scene.addMore' : 'scene.add')), ...rest.map((f) => h('option', { value: f.id }, f.name)));
    add.value = '';
    add.classList.toggle('hidden', chosen.length >= 3 || rest.length === 0);
    el.classList.toggle('hidden', ready.length === 0);
    format.classList.toggle('hidden', chosen.length === 0);
    const names = chosen.map((id) => list.find((f) => f.id === id)?.name).join(', ');
    hint.textContent = chosen.length ? t('scene.hint', { names, next: refToken(token, 2 + 2 * chosen.length) }) : t('scene.pick');
    onChange(chosen.length);
  }
  render();
  return {
    el,
    format,
    get: () => [...chosen],
    aspect: () => Number(aspect.value),
    set: (ids, a) => {
      chosen = ids;
      if (a !== undefined) {
        const near = ASPECTS.reduce((b, x) => (Math.abs(x[1] - a) < Math.abs(b[1] - a) ? x : b));
        aspect.value = String(near[1]);
      }
      render();
    },
    update: (l) => { list = l; render(); },
  };
}

/** Bildleiste: Bild 1 wird bearbeitet, weitere sind Referenzen; bei max 1 ein einzelnes Feld. */
function imageBar(key: string, spec: FieldSpec, max: number, token: string, onError: (msg: string) => void): ImageField {
  let list: Item[] = [];
  let cap = max;
  let dragFrom: number | null = null;
  const fileInput = h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm,video/quicktime,.mkv', multiple: max > 1, class: 'hidden' });
  const box = h('div', { class: 'imgbar' });
  // Laufende Video-Uploads; epoch verwirft die, deren Leiste inzwischen neu gesetzt wurde
  const uploads = new Map<number, Upload>();
  let uploadSeq = 0;
  let epoch = 0;
  const status = h('small', { class: 'opt-hint' });
  const drawStatus = () => { status.textContent = [...uploads.values()].map((u) => t('srcv.uploading', { name: u.file.name, pct: u.pct })).join(' · '); };
  // Neuer Stand der Leiste: laufende Uploads verfallen und fallen sofort aus Anzeige, Zählung und Umzug (drain)
  const bump = () => { epoch++; uploads.clear(); drawStatus(); };
  const hint = max > 1 && token ? h('p', { class: 'bar-hint' }, tx(spec.hint) ?? t('bar.hint', { n: max, a: refToken(token, 2), b: refToken(token, 3) })) : null;

  // Nach dem Hochladen ist src kein 'file' mehr, die Vorschau-URL bleibt aber ein Blob
  const release = (it: Item) => { if (it.url.startsWith('blob:')) URL.revokeObjectURL(it.url); };

  function render() {
    draw();
    box.dispatchEvent(new CustomEvent('bar-change', { bubbles: true }));
  }

  function draw() {
    if (list.length === 0) {
      const empty = h('div', { class: 'drop', tabindex: 0 }, h('div', { class: 'drop-text' }, h('strong', {}, t('drop.title')), t('drop.sub')));
      empty.addEventListener('click', () => fileInput.click());
      empty.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
      return box.replaceChildren(empty);
    }
    const tiles = list.map((it, i) => {
      const rm = h('button', { type: 'button', class: 'drop-clear', title: t('drop.remove') }, '×');
      rm.addEventListener('click', (e) => { e.stopPropagation(); release(it); list.splice(i, 1); render(); });
      const video = it.src.kind === 'video' || it.url.endsWith('/video') ? h('video', { src: it.url, muted: true, preload: 'auto' }) : null;
      const tile = h('div', { class: i === 0 ? 'bar-tile main' : 'bar-tile', draggable: max > 1, title: it.name },
        video ?? h('img', { src: it.url, alt: '' }),
        max > 1 ? h('span', { class: 'bar-n' }, String(i + 1)) : null,
        max === 1 ? h('span', { class: 'drop-name' }, it.name) : null,
        video && (it.src.kind === 'output' || it.src.kind === 'video') ? frameCounter(it.src, it.clip, video) : null, rm);
      tile.addEventListener('dragstart', (e) => { dragFrom = i; e.dataTransfer?.setData('text/plain', String(i)); });
      tile.addEventListener('dragend', () => { dragFrom = null; });
      tile.dataset.i = String(i);
      return tile;
    });
    const plus = list.length < cap ? h('button', { type: 'button', class: 'bar-add', title: t('bar.add') }, '+') : null;
    plus?.addEventListener('click', () => fileInput.click());
    box.replaceChildren(...tiles, ...(plus ? [plus] : []));
  }

  function add(it: Item) {
    if (max === 1) {
      // Das zuletzt Hineingelegte gilt: ein noch laufender Upload überschreibt es später nicht
      bump();
      list.forEach(release);
      list = [];
    }
    if (list.length >= cap) { release(it); return onError(t('bar.full', { n: cap })); }
    onError('');
    list.push(it);
    render();
  }

  function take(f: Blob | null | undefined, fallback = t('drop.pasted')) {
    if (!f) return;
    if (f instanceof File && VIDEO_NAME.test(f.name)) return takeVideo(f);
    if (!f.type.startsWith('image/')) return onError(t('drop.notImage'));
    add({ src: { kind: 'file', file: f }, url: URL.createObjectURL(f), name: f instanceof File ? f.name : fallback });
  }

  /** Video von der Platte: sofort hochladen wie im Video-Feld (gleiche ID), dann Kachel mit Frame-Zähler; der Server zieht den Frame. */
  function takeVideo(f: File) {
    if (max > 1 && list.length + uploads.size >= cap) return onError(t('bar.full', { n: cap }));
    const u: Upload = {
      file: f, pct: 0, redraw: () => {},
      done: api.uploadVideo(f, (share) => { u.pct = Math.round(share * 100); u.redraw(); })
        .then(async (r) => ({ source: r.inputId, clip: await api.videoFrame(r.inputId, 0, false) })),
    };
    follow(u);
  }

  function follow(u: Upload) {
    // Einzelfeld: der neue Upload ersetzt, was vorher lief oder lag
    if (max === 1) bump();
    onError('');
    const key = ++uploadSeq;
    const mine = epoch;
    uploads.set(key, u);
    u.redraw = drawStatus;
    drawStatus();
    u.done
      .then((r) => { if (mine === epoch) add({ src: { kind: 'video', source: r.source }, url: URL.createObjectURL(u.file), name: u.file.name, clip: r.clip }); })
      .catch((e: Error) => { if (mine === epoch) onError(t('bar.videoFailed', { name: u.file.name, error: e.message })); })
      .finally(() => { uploads.delete(key); drawStatus(); });
  }

  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
  box.addEventListener('dragleave', () => box.classList.remove('over'));
  box.addEventListener('drop', (e) => {
    e.preventDefault();
    box.classList.remove('over');
    const gen = e.dataTransfer?.getData(GEN_DRAG);
    const target = (e.target as HTMLElement).closest<HTMLElement>('.bar-tile')?.dataset.i;
    if (dragFrom !== null) {
      const to = target === undefined ? list.length - 1 : Number(target);
      const [moved] = list.splice(dragFrom, 1);
      if (moved) list.splice(to, 0, moved);
      dragFrom = null;
      return render();
    }
    // Video: das Backend nimmt den gewählten Frame, das Vorschaubild wäre der mittlere – die Kachel zeigt darum das Video auf diesem Frame
    if (gen) return void api.generation(gen).catch(() => null).then(async (g) => {
      if (g?.audio) return onError(t('snd.notHere'));
      const clip = g?.video ? await api.videoFrame(gen, 0, false).catch(() => undefined) : undefined;
      add({ src: { kind: 'output', id: gen }, url: g?.video ? videoUrl(gen) : imageUrl(gen, 'thumb'), name: t('src.gallery'), ...(clip ? { clip } : {}) });
    });
    for (const file of [...(e.dataTransfer?.files ?? [])]) take(file);
  });
  fileInput.addEventListener('change', () => { for (const file of [...(fileInput.files ?? [])]) take(file); fileInput.value = ''; });

  render();
  return {
    el: h('div', { class: 'field' }, lbl(spec, key), box, status, hint, fileInput),
    max,
    get: () => list,
    set: (items) => { bump(); list.forEach(release); items.slice(max).forEach(release); list = items.slice(0, max); render(); },
    add,
    take,
    follow,
    busy: () => uploads.size > 0,
    drain: () => {
      const out = { items: list, uploads: [...uploads.values()] };
      bump();
      list = [];
      render();
      return out;
    },
    // Zu viele bleiben stehen und der Server meldet es – stilles Wegwerfen verlöre Bilder
    limit: (n) => { cap = Math.min(max, Math.max(0, n)); render(); },
  };
}

/** Zeit eines Frames in der Bildrate der Quelle, dieselbe Zeile wie beim Start-Frame von Video zu Video. */
const frameText = (frame: number, r: { fps: number; frames: number }) => t('frame.at', {
  s: (frame / r.fps).toLocaleString(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  fps: r.fps.toLocaleString(lang, { maximumFractionDigits: 2 }), n: r.frames,
});

/** Frame-Zähler einer Video-Kachel: der Frame geht als src.frame an den Server (gezählt wie Start bei Video zu Video), die Kachel springt mit. */
function frameCounter(src: { frame?: number }, clip: Item['clip'], video: HTMLVideoElement): HTMLElement {
  const last = clip ? clip.frames - 1 : undefined;
  const input = h('input', { type: 'number', min: 0, max: last, step: 1, value: String(src.frame ?? 0) });
  const note = h('small', { class: 'opt-hint' });
  const show = () => {
    const n = Math.min(Math.max(0, Math.floor(Number(input.value) || 0)), last ?? Infinity);
    src.frame = n;
    if (!clip) return;
    note.textContent = frameText(n, clip);
    // grenze: Kachel zeigt Frame n; bei Quellen außer 24/25 fps greift der Loader mitunter den nächsten, Server und Video zu Video gleich
    video.currentTime = (n + 0.5) / clip.fps;
  };
  input.addEventListener('input', show);
  input.addEventListener('change', () => { input.value = String(src.frame ?? 0); });
  show();
  return h('label', { class: 'bar-frame' }, h('span', { class: 'lbl' }, t('bar.frame')), input, note);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** In ein Videofeld gezogener Galerie-Eintrag: ein Bild fiele erst beim Absenden auf. */
function galleryVideo(id: string, use: () => void, onError: (msg: string) => void): void {
  void api.generation(id).then((g) => { if (!g.video) return onError(t('vid.notVideo')); onError(''); use(); }).catch((e: Error) => onError(e.message));
}

/** Layout-Video: Datei oder Galerie-Video, wird sofort hochgeladen; der Wert ist die ID. → plan_layout_render */
function videoField(key: string, spec: FieldSpec, onError: (msg: string) => void): Field {
  let value: string | undefined;
  let url = '';
  const plain = Boolean(spec.tail || spec.head); // jedes Video, kein Layout
  // Zählt jede Änderung: eine Upload-Antwort zu einem inzwischen ersetzten Video wird verworfen
  let ticket = 0;
  let loading = false;
  const fileInput = h('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime,.mkv', class: 'hidden' });
  const box = h('div', { class: 'imgbar' });
  const release = () => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); url = ''; };

  function render(name = '') {
    loading = false;
    // Wert hat sich geändert (Upload fertig, Galerie, entfernt): frameWiring holt den Start-Frame
    box.dispatchEvent(new Event('video-change', { bubbles: true }));
    if (value === undefined) {
      const empty = h('div', { class: 'drop', tabindex: 0 }, h('div', { class: 'drop-text' }, h('strong', {}, t(plain ? 'srcv.title' : 'vid.title')), t(plain ? 'srcv.sub' : 'vid.sub')));
      empty.addEventListener('click', () => fileInput.click());
      empty.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
      return box.replaceChildren(empty);
    }
    const rm = h('button', { type: 'button', class: 'drop-clear', title: t('drop.remove') }, '×');
    rm.addEventListener('click', () => { ticket++; release(); value = undefined; render(); });
    const preview = url ? h('video', { src: url, muted: true, loop: true, autoplay: true, playsinline: true }) : null;
    box.replaceChildren(h('div', { class: 'bar-tile main' }, preview, h('span', { class: 'drop-name' }, name), rm));
  }

  function take(f: File | undefined) {
    if (!f) return;
    // Endung wie im Bildfeld: .mkv kommt unter Windows oft ohne Typ
    if (!VIDEO_NAME.test(f.name) && !f.type.startsWith('video/')) return onError(t('vid.notVideo'));
    onError('');
    release();
    value = undefined;
    const mine = ++ticket;
    loading = true;
    box.replaceChildren(h('div', { class: 'drop' }, h('div', { class: 'drop-text' }, t('vid.uploading'))));
    void api.uploadVideo(f, () => {}).then((u) => {
      if (mine !== ticket) return;
      value = u.inputId;
      url = URL.createObjectURL(f);
      render(f.name);
    }).catch((e: Error) => { if (mine === ticket) { onError(e.message); render(); } });
  }

  function set(v: ParamValue | undefined) {
    ticket++;
    release();
    value = typeof v === 'string' && v ? v : undefined;
    // Galerie-Video hat eine URL; ein alter Upload nur seine ID
    if (value && UUID.test(value)) url = videoUrl(value);
    render(value ? t(UUID.test(value) ? 'src.gallery' : 'vid.uploaded') : '');
  }

  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
  box.addEventListener('dragleave', () => box.classList.remove('over'));
  box.addEventListener('drop', (e) => {
    e.preventDefault();
    box.classList.remove('over');
    const gen = e.dataTransfer?.getData(GEN_DRAG);
    if (gen) return galleryVideo(gen, () => set(gen), onError);
    take(e.dataTransfer?.files[0]);
  });
  fileInput.addEventListener('change', () => { take(fileInput.files?.[0]); fileInput.value = ''; });

  render();
  return { el: h('div', { class: 'field' }, lbl(spec, key), box, fileInput, spec.hint ? h('small', { class: plain ? 'bar-hint' : 'opt-hint' }, tx(spec.hint) ?? '') : null), get: () => value, set, busy: () => loading, take };
}

const SOUND_NAME = /\.(mp3|wav|m4a|aac|flac|ogg)$/i;

/** Musikstück als Vorlage: Datei (wird sofort hochgeladen, Wert = Dateiname) oder Eintrag der Galerie (Wert = ID). → 014-plan_musik */
function audioField(key: string, spec: FieldSpec, onError: (msg: string) => void): Field {
  let value: string | undefined;
  // Zählt jede Änderung: eine Antwort zu einem inzwischen ersetzten Stück wird verworfen
  let ticket = 0;
  let loading = false;
  const fileInput = h('input', { type: 'file', accept: 'audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg', class: 'hidden' });
  const box = h('div', { class: 'imgbar' });

  const changed = () => box.dispatchEvent(new Event('audio-change', { bubbles: true }));

  function render(name = '') {
    loading = false;
    changed();
    if (value === undefined) {
      const empty = h('div', { class: 'drop', tabindex: 0 }, h('div', { class: 'drop-text' }, h('strong', {}, t('snd.title')), t('snd.sub')));
      empty.addEventListener('click', () => fileInput.click());
      empty.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
      return box.replaceChildren(empty);
    }
    const url = UUID.test(value) ? audioUrl(value) : `/api/audio/${value}`;
    box.replaceChildren(h('div', { class: 'bar-tile main snd-tile' }, h('span', { class: 'drop-name', title: name }, `♪ ${name}`),
      h('button', { type: 'button', class: 'drop-clear', title: t('snd.remove'), onclick: () => set(undefined) }, '×'),
      h('audio', { controls: true, preload: 'metadata', src: url })));
  }

  function take(f: File | undefined) {
    if (!f) return;
    if (!SOUND_NAME.test(f.name)) return onError(t('snd.notAudio'));
    onError('');
    value = undefined;
    const mine = ++ticket;
    loading = true;
    changed();
    box.replaceChildren(h('div', { class: 'drop' }, h('div', { class: 'drop-text' }, t('snd.uploading'))));
    void api.uploadAudio(f).then(({ path }) => {
      if (mine !== ticket) return;
      value = audioName(path) ?? undefined;
      render(f.name);
    }).catch((e: Error) => { if (mine === ticket) { onError(e.message); render(); } });
  }

  function set(v: ParamValue | undefined) {
    ticket++;
    value = typeof v === 'string' && (UUID.test(v) || AUDIO_NAME.test(v)) ? v : undefined;
    render(value ? t(UUID.test(value) ? 'src.gallery' : 'snd.uploaded') : '');
  }

  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
  box.addEventListener('dragleave', () => box.classList.remove('over'));
  box.addEventListener('drop', (e) => {
    e.preventDefault();
    box.classList.remove('over');
    const gen = e.dataTransfer?.getData(GEN_DRAG);
    if (!gen) return take(e.dataTransfer?.files[0]);
    void api.generation(gen).then((g) => { if (!g.audio) return onError(t('snd.notAudio')); onError(''); set(gen); }).catch((err: Error) => onError(err.message));
  });
  fileInput.addEventListener('change', () => { take(fileInput.files?.[0]); fileInput.value = ''; });

  render();
  return { el: h('div', { class: 'field' }, lbl(spec, key), box, fileInput, spec.hint ? h('small', { class: 'bar-hint' }, tx(spec.hint) ?? '') : null), get: () => value, set, busy: () => loading, take };
}

/** Sekunden; kürzere Vorlagen lehnt das Backend ab. */
const SOURCE_MIN = 10;

/** Vorlage gewechselt: Tempo und Tonart messen lassen und eintragen; mit falschen Werten löst sich das Cover von ihr. → 014-plan_musik */
function detectWiring(wf: WorkflowInfo, fields: Map<string, Field>): Detect | undefined {
  const goals = Object.entries(wf.inputs).flatMap(([key, spec]) => {
    const field = fields.get(key);
    return spec.detect && field ? [{ key, spec, field, ...spec.detect }] : [];
  });
  const source = fields.get(goals[0]?.of ?? '');
  if (!source) return undefined;
  const tempo = goals.find((x) => x.what === 'bpm');
  const length = goals.find((x) => x.what === 'duration');
  const start = fields.get(Object.entries(wf.inputs).find(([, x]) => x.startOf === goals[0]?.of)?.[0] ?? '');
  // Bereich der Vorlage: Beginn und Länge teilen sich ihr Stück, was am Ende anliegt, bleibt am Ende
  let whole = 0;
  let toEnd = true;
  const at = () => Number(start?.get() ?? 0);
  const span = () => [at(), Math.min(whole, at() + Number(length?.field.get()))] as const;
  const player = () => source.el.querySelector('audio');
  const listen = h('button', { type: 'button', class: 'button ghost', onclick: () => {
    const a = player();
    if (!a) return;
    if (a === playing) return a.pause();
    a.currentTime = span()[0];
    playing = a;
    name();
    void a.play().catch(() => { playing = null; name(); });
  } }, t('snd.playPart'));
  let playing: HTMLAudioElement | null = null;
  const name = () => { listen.textContent = t(playing ? 'snd.stopPart' : 'snd.playPart'); };
  const partText = h('span', {});
  const part = h('div', { class: 'snd-part hidden' }, partText, listen);
  length?.field.el.after(part);
  // Medien-Ereignisse steigen nicht auf, darum in der Fangphase
  source.el.addEventListener('timeupdate', () => { const a = player(); if (a && a === playing && a.currentTime >= span()[1]) a.pause(); }, true);
  for (const ev of ['play', 'pause']) source.el.addEventListener(ev, () => {
    const a = player();
    if (a?.paused !== false) playing = null;
    name();
  }, true);
  function fitPart(set?: number) {
    if (!length || !whole) return;
    start?.limitTo?.(Math.max(0, Math.floor(whole) - SOURCE_MIN));
    const max = Math.min(length.spec.max ?? Infinity, Math.max(SOURCE_MIN, Math.ceil(whole - at())));
    const now = set ?? (toEnd ? max : Number(length.field.get()));
    length.field.limitTo?.(max);
    length.field.set(Math.min(now, max));
    const [a, b] = span();
    partText.textContent = a === 0 && b >= Math.floor(whole) ? t('snd.whole') : t('snd.part', { a: clock(a * 1000), b: clock(b * 1000) });
    part.classList.remove('hidden');
  }
  start?.el.addEventListener('input', () => fitPart());
  length?.field.el.addEventListener('input', () => { toEnd = at() + Number(length.field.get()) >= Math.floor(whole); fitPart(); });
  const note = h('small', { class: 'bar-hint snd-note hidden' });
  source.el.append(note);
  // Zählt jeden Wechsel der Vorlage: die Antwort zu einer früheren wird verworfen
  let ticket = 0;
  let waiting = false;
  /** Selbst eingestellt oder aus einem Remix: bleibt bis zum nächsten Wechsel der Vorlage. */
  let own = new Set<string>();
  let exact = 0;
  let uploading = false;
  const button = (text: string, title: string, by: number) => ({ by, el: h('button', { type: 'button', class: 'button ghost', title, onclick: () => {
    if (!tempo) return;
    // ungerundet merken: ½ und danach ×2 führt sonst von 95 zu 96
    const now = Number(tempo.field.get());
    exact = (Math.round(exact) === now ? exact : now) * by;
    tempo.field.set(Math.round(exact));
    own.add(tempo.key);
    limit();
  } }, text) });
  const buttons = [button('½', t('snd.half'), 0.5), button('×2', t('snd.double'), 2)];
  const limit = () => {
    const v = Number(tempo?.field.get());
    for (const b of buttons) b.el.disabled = !(v * b.by >= (tempo?.spec.min ?? 0) && v * b.by <= (tempo?.spec.max ?? Infinity));
  };
  for (const x of goals) for (const ev of ['input', 'change']) x.field.el.addEventListener(ev, () => { own.add(x.key); limit(); });

  const show = (...parts: (Node | string | null)[]) => {
    note.replaceChildren(...parts.filter((x) => x !== null));
    note.classList.toggle('hidden', !note.childNodes.length);
  };
  source.el.addEventListener('audio-change', () => {
    const mine = ++ticket;
    const value = source.get();
    // Das Ende des Hochladens ist kein neuer Wechsel: was dabei eingestellt wurde, bleibt
    if (!uploading || typeof value !== 'string') {
      own = new Set();
      start?.set(0);
    }
    uploading = source.busy?.() === true;
    waiting = typeof value === 'string';
    note.classList.remove('err');
    whole = 0;
    part.classList.add('hidden');
    playing = null; // das alte Stück ist aus der Seite, sein „pause“ kommt nicht mehr an
    name();
    start?.limitTo?.(null);
    length?.field.limitTo?.(null);
    if (typeof value !== 'string') return show();
    show(t('snd.measuring'));
    void api.audioInfo(value).then((info) => {
      if (mine !== ticket) return;
      waiting = false;
      const found: string[] = [];
      const unknown: string[] = [];
      let byTempo = false;
      if (length) {
        whole = info.duration;
        toEnd = !own.has(length.key) || at() + Number(length.field.get()) >= Math.floor(whole);
        fitPart();
      }
      for (const x of goals) {
        if (x === length) continue;
        const v = x.what === 'bpm' ? info.bpm && Math.round(info.bpm) : info.key;
        const fits = typeof v === 'number' ? v >= (x.spec.min ?? 0) && v <= (x.spec.max ?? Infinity) : v !== null && !!x.spec.options?.includes(v);
        if (!v || !fits) { unknown.push(tx(x.spec.label) ?? x.key); continue; }
        found.push(typeof v === 'number' ? `${v} BPM` : tx(x.spec.optionLabels?.[v]) ?? v);
        if (x.what === 'bpm') byTempo = true;
        if (!own.has(x.key)) x.field.set(v);
      }
      const outside = info.duration < SOURCE_MIN;
      // Bei Stücken der Galerie stehen Tempo und Tonart im Auftrag, da gibt es nichts zu prüfen
      const guessed = !UUID.test(value) && found.length > 0;
      limit();
      note.classList.toggle('err', outside);
      show([t('res.length', { s: clock(info.duration * 1000) }), outside ? t('snd.range', { min: SOURCE_MIN }) : null].filter(Boolean).join('. '),
        guessed ? h('span', {}, t(byTempo ? 'snd.foundTempo' : 'snd.found', { what: found.join(', ') })) : null,
        guessed && byTempo ? h('span', { class: 'snd-tempo' }, ...buttons.map((b) => b.el)) : null,
        unknown.length ? h('span', {}, t('snd.unknown', { what: unknown.join(', ') })) : null);
    }).catch((e: Error) => {
      if (mine !== ticket) return;
      // waiting bleibt: ungemessene Werte gehen nicht mit, das Backend bestimmt sie selbst
      note.classList.add('err');
      show(e.message);
    });
  });
  return {
    keep: (keys) => { for (const k of keys) own.add(k); limit(); },
    pending: () => (waiting ? goals.filter((x) => !own.has(x.key)).map((x) => x.key) : []),
  };
}

/** Start-Frame (frameOf): Zeit in der Bildrate der Quelle daneben; den Frame legt das Backend als Galerie-Bild ins Bildfeld, solange dort kein eigenes liegt. */
function frameWiring(start: Field, video: Field, bar: ImageField | undefined, onError: (msg: string) => void, cover?: { length: Field; margin: number }) {
  const note = h('small', { class: 'opt-hint' });
  const short = h('small', { class: 'opt-hint frame-short' });
  start.el.append(note, short);
  let auto: string | null = null;
  let timer = 0;
  let ticket = 0;
  // Ersetzt wird nur ein leeres Bildfeld oder der zuletzt selbst geholte Frame, nie ein eigenes (bearbeitetes) Bild
  const ours = () => {
    const items = bar?.get() ?? [];
    const first = items[0]?.src;
    return !!bar && (items.length === 0 || (items.length === 1 && first?.kind === 'output' && first.id === auto));
  };
  const run = () => {
    const source = video.get();
    const frame = Number(start.get() ?? 0);
    const mine = ++ticket;
    note.textContent = '';
    short.textContent = '';
    if (typeof source !== 'string' || !Number.isInteger(frame) || frame < 0) return;
    api.videoFrame(source, frame, ours()).then((r) => {
      if (mine !== ticket) return;
      note.textContent = frameText(frame, r);
      // Gleiche Rechnung wie der Server vor dem Rechnen (videoFitError), nur schon beim Einstellen sichtbar
      if (cover) {
        const length = Number(cover.length.get());
        const fit = coverFit({ frame, fps: r.fps, duration: r.duration, length, margin: cover.margin });
        const n1 = (x: number) => x.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
        const vars = { have: n1(Math.max(0, fit.have)), len: length, need: n1(fit.need), margin: n1(cover.margin), max: fit.latest };
        if (!fit.ok) short.textContent = t(fit.latest >= 0 ? 'frame.shortStart' : 'frame.shortVideo', vars);
      }
      if (r.id && bar && ours()) {
        auto = r.id;
        bar.set([{ src: { kind: 'output', id: r.id }, url: imageUrl(r.id, 'thumb'), name: t('frame.name', { n: frame }) }]);
      }
    }).catch((e: Error) => { if (mine === ticket) onError(e.message); });
  };
  const later = () => { clearTimeout(timer); timer = window.setTimeout(run, 600); };
  video.el.addEventListener('video-change', later);
  start.el.addEventListener('input', later);
  cover?.length.el.addEventListener('click', later);
  const set = start.set;
  start.set = (v) => { set(v); later(); };
}

const VIDEO_NAME = /\.(mp4|mov|mkv|webm)$/i;

/** Quelle eines Video-Jobs: Datei hineinziehen (wird hochgeladen, der Pfad landet im Feld) oder Pfad zu Datei/Frame-Ordner eintippen. */
function sourceField(key: string, spec: FieldSpec, onError: (msg: string) => void): Field {
  const path = h('input', { type: 'text', spellcheck: false, placeholder: t('srcv.path') });
  const fileInput = h('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime,.mkv', class: 'hidden' });
  const drop = h('div', { class: 'drop', tabindex: 0 });
  // Zählt jede Änderung: die Antwort eines inzwischen ersetzten Uploads wird verworfen
  let ticket = 0;
  let loading = 0;
  const show = (text: string) => drop.replaceChildren(h('div', { class: 'drop-text' }, text));
  const empty = () => drop.replaceChildren(h('div', { class: 'drop-text' }, h('strong', {}, t('srcv.title')), t('srcv.sub')));

  function take(f: File | undefined) {
    if (!f) return;
    if (!VIDEO_NAME.test(f.name)) return onError(t('vid.notVideo'));
    onError('');
    const mine = loading = ++ticket;
    path.value = '';
    show(t('srcv.uploading', { name: f.name, pct: 0 }));
    api.uploadVideoSource(f, (share) => { if (mine === ticket) show(t('srcv.uploading', { name: f.name, pct: Math.round(share * 100) })); })
      .then((r) => { if (mine !== ticket) return; path.value = r.path; show(t('srcv.ready', { name: f.name })); })
      .catch((e: Error) => { if (mine === ticket) { onError(e.message); empty(); } })
      .finally(() => { if (loading === mine) loading = 0; });
  }

  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const gen = e.dataTransfer?.getData(GEN_DRAG);
    if (gen) return galleryVideo(gen, () => { ticket++; path.value = gen; show(t('src.gallery')); }, onError);
    take(e.dataTransfer?.files[0]);
  });
  fileInput.addEventListener('change', () => { take(fileInput.files?.[0]); fileInput.value = ''; });
  // Eigener Pfad ersetzt einen laufenden oder fertigen Upload
  path.addEventListener('input', () => { ticket++; empty(); });
  empty();
  return {
    el: h('div', { class: 'field' }, lbl(spec, key), drop, fileInput, h('label', {}, t('srcv.or'), path)),
    get: () => path.value.trim() || undefined,
    busy: () => loading === ticket && loading > 0,
    take,
    set: (v) => {
      ticket++;
      path.value = typeof v === 'string' ? v : '';
      if (path.value && UUID.test(path.value)) show(t('src.gallery'));
      else empty();
    },
  };
}

const MENU = 'brennglas.menu';
/** Bis 0.72: ein Modell für alles; gilt nur noch, bis das neue Menü einen eigenen Eintrag hat. */
const OLD_PICK = 'brennglas.model';

/** Text ↔ Cover: Stil, Tempo, Tonart und Gesang ziehen mit; Eigenes der Art (Länge, Vorlage) bleibt stehen. */
function moveMusic(from: WorkflowForm, to: WorkflowForm): void {
  if (from.prompt?.value.trim() && to.prompt) to.prompt.value = from.prompt.value;
  const open = from.detect?.pending() ?? [];
  for (const [key, field] of from.fields) {
    // noch nicht gemessen: im Feld steht die Vorgabe oder der Wert der vorigen Vorlage
    if (open.includes(key) || [from, to].some((f) => f.wf.inputs[key]?.detect?.what === 'duration')) continue;
    // Liegt dort schon eine Vorlage, gelten ihr Tempo und ihre Tonart
    const of = to.wf.inputs[key]?.detect?.of;
    if (of && !from.fields.has(of) && to.fields.get(of)?.get() !== undefined) continue;
    to.fields.get(key)?.set(field.get());
  }
  if (from.detect) to.detect?.keep(from.fields.keys());
}

/** Verfahren gewechselt: Quelle (als Feld, ein laufender Upload hängt daran) und Einstellungen ziehen mit. */
function moveShot(from: WorkflowForm, to: WorkflowForm): void {
  for (const [key, field] of [...from.fields]) {
    const other = to.fields.get(key);
    // Die Zielgröße gehört zum Verfahren: 8K von RelayVSR 4× wäre bei einem 2×-Modell nur aufgeblasen
    if (!other || (key === 'size' && from.wf.scale !== to.wf.scale)) continue;
    if (key !== 'src') { other.set(field.get()); continue; }
    const mark = document.createComment('');
    field.el.replaceWith(mark);
    other.el.replaceWith(field.el);
    mark.replaceWith(other.el);
    from.fields.set(key, other);
    to.fields.set(key, field);
  }
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Eigene Kopie für ein zweites Formular: eine Blob-Adresse gibt jede Leiste beim Leeren selbst frei. */
async function copyItem(it: Item): Promise<Item> {
  const url = it.url.startsWith('blob:') ? URL.createObjectURL(await (await fetch(it.url)).blob()) : it.url;
  return { src: { ...it.src }, url, name: it.name, ...(it.clip ? { clip: it.clip } : {}) };
}

function buildForm(wf: WorkflowInfo, send: () => void, setError: (msg: string) => void, { sceneable = false, chained = false, assist }: { sceneable?: boolean; chained?: boolean; assist?: () => void } = {}): WorkflowForm | null {
  const fields = new Map<string, Field>();
  let image: WorkflowForm['image'] = null;
  // Szene: Fläche + je Figur zwei Referenzen, die Leiste trägt nur den Rest
  const figures = sceneable && wf.refToken && wf.refs >= 2
    ? figurePicker(wf.refToken, (n) => {
      image?.field.limit(n ? wf.refs - 2 * n : 1 + wf.refs);
      fields.get('denoise')?.el.classList.toggle('hidden', n > 0); // Szene hat kein Original, der Server nimmt dann 100 %
    }) : null;
  let prompt: HTMLTextAreaElement | null = null;
  const section = h('div', { class: 'section hidden' });
  const advanced = h('div', { class: 'adv-body' });
  let factor: ReturnType<typeof factorField> | null = null;
  let tail: WorkflowForm['tail'];
  const changed = () => section.dispatchEvent(new Event('bar-change'));
  const chain = chained ? chainEditor(wf.inputs.duration, changed, send) : undefined;

  for (const [key, spec] of Object.entries(wf.inputs)) {
    // Die Länge steht in der Kette an jedem Stück
    if (chain && key === 'duration') continue;
    if (key === 'prompt') {
      const hint = chain ? t('chain.commonHint') : `${tx(spec.placeholder) ?? ''}  (${t('form.submitHint')})`.trim();
      prompt = h('textarea', { rows: chain ? 3 : 7, class: chain ? 'chain-prompt' : undefined, placeholder: hint });
      prompt.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
      });
      if (spec.templates?.length && !chain) section.append(templateField(spec.templates, prompt, () => fields.get('sound')));
      const label = h('label', {}, chain ? h('span', { class: 'lbl' }, t('chain.common')) : lbl(spec, key), prompt);
      // Neben, nicht in der Beschriftung: ein Klick auf das Wort soll ins Feld führen
      section.append(assist && !chain ? h('div', { class: 'assist-wrap' }, label, h('button', { type: 'button', class: 'assist-open', title: t('pg.openTitle'), onclick: assist }, t('pg.open'))) : label);
      continue;
    }
    if (spec.type === 'image') {
      const field = chain ? imageBar(key, { ...spec, label: t('chain.images') }, CHAIN_MAX, '', setError) : imageBar(key, spec, 1 + wf.refs, wf.refToken ?? '', setError);
      image = { key, field };
      if (figures) section.append(figures.el, figures.format);
      section.append(field.el);
      if (chain) {
        field.el.append(h('p', { class: 'bar-hint' }, t('chain.similar')));
        section.append(chain.el);
        field.el.addEventListener('bar-change', () => chain.show(field.get()));
      }
      continue;
    }
    if (spec.type === 'video') {
      const field = videoField(key, spec, setError);
      fields.set(key, field);
      section.append(field.el);
      if (spec.tail) {
        const mine: NonNullable<WorkflowForm['tail']> = tail = { field, info: null };
        field.el.addEventListener('video-change', () => {
          const source = field.get();
          mine.info = null;
          if (typeof source === 'string') void api.videoFrame(source, 0, false).then((r) => { if (field.get() === source) { mine.info = r; changed(); } }).catch((e: Error) => { if (field.get() === source) setError(e.message); });
        });
      }
      continue;
    }
    if (spec.type === 'audio') {
      const field = audioField(key, spec, setError);
      fields.set(key, field);
      section.append(field.el);
      continue;
    }
    if (wf.kind === 'video' && key === 'src') {
      const field = sourceField(key, spec, setError);
      fields.set(key, field);
      section.append(field.el);
      continue;
    }
    if (spec.maxFactor) {
      factor = factorField(key, spec);
      fields.set(key, factor);
      section.append(factor.el);
      continue;
    }
    const field = spec.type === 'enum' ? selectField(key, spec)
      : spec.presets ? presetField(key, spec)
      : spec.random ? seedField(key, spec)
      : spec.type === 'bool' ? boolField(key, spec)
      : spec.type === 'string' ? textField(key, spec)
      : spec.step !== undefined && spec.min !== undefined && spec.max !== undefined ? sliderField(key, spec)
      : numberField(key, spec);
    fields.set(key, field);
    (spec.advanced ? advanced : section).append(field.el);
  }
  // Felder mit showIf folgen ihrem Schalter, auch wenn Remix ihn setzt
  for (const [key, spec] of Object.entries(wf.inputs)) {
    const sw = spec.showIf ? fields.get(spec.showIf) : undefined;
    const field = fields.get(key);
    if (!sw || !field) continue;
    const video = wf.inputs[spec.showIf as string]?.type === 'video';
    const sync = () => field.el.classList.toggle('hidden', (video ? sw.get() === undefined : sw.get() !== true) || sw.el.classList.contains('hidden'));
    const set = sw.set;
    sw.set = (v) => { set(v); sync(); };
    sw.el.addEventListener(video ? 'video-change' : 'change', sync);
    sync();
  }
  for (const [key, spec] of Object.entries(wf.inputs)) {
    const start = fields.get(key), video = spec.frameOf ? fields.get(spec.frameOf) : undefined;
    const cover = spec.frameOf ? wf.inputs[spec.frameOf]?.cover : undefined;
    const length = cover?.length ? fields.get(cover.length) : undefined;
    if (start && video) frameWiring(start, video, image && image.key === spec.frameTo ? image.field : undefined, setError, length ? { length, margin: cover?.margin ?? 0 } : undefined);
  }
  if (factor && image) {
    const f = factor, bar = image.field;
    bar.el.addEventListener('bar-change', () => f.source(bar.get()[0]));
  }
  const refresh = loraWiring(wf, fields);
  const detect = detectWiring(wf, fields);
  if (advanced.childElementCount > 0) {
    // Offen: dort stehen meist nur wenige Felder, zugeklappt übersieht man Wesentliches (Nutzer 01.12.2026)
    section.append(h('details', { class: 'adv', open: true }, h('summary', {}, t('form.advanced')), advanced));
  }
  return prompt || image || wf.kind === 'video' ? { wf, section, prompt, fields, image, figures, refresh, chain, tail, detect } : null;
}

const TRIGGERS = 'brennglas.loraTriggers';
function storedTriggers(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(TRIGGERS) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** LoRA: Trigger folgt der Auswahl (eigene Änderung je Datei gemerkt), ohne passende LoRA kein Schalter. */
function loraWiring(wf: WorkflowInfo, fields: Map<string, Field>): (() => void) | undefined {
  const key = Object.keys(wf.inputs).find((k) => wf.inputs[k]?.loras);
  const spec = key ? wf.inputs[key] : undefined;
  const sel = key ? fields.get(key) : undefined;
  if (!key || !spec || !sel) return undefined;
  const trigKey = Object.keys(wf.inputs).find((k) => wf.inputs[k]?.fillFrom === key);
  const trig = trigKey ? fields.get(trigKey) : undefined;
  const sw = spec.showIf ? fields.get(spec.showIf) : undefined;
  const file = () => String(sel.get() ?? '');
  const fill = () => trig?.set(storedTriggers()[file()] ?? spec.triggers?.[file()] ?? '');
  sel.el.addEventListener('change', fill);
  trig?.el.addEventListener('input', () => {
    try {
      localStorage.setItem(TRIGGERS, JSON.stringify({ ...storedTriggers(), [file()]: String(trig.get() ?? '') }));
    } catch {
      // nur Bequemlichkeit
    }
  });
  const apply = () => {
    sel.setOptions?.(spec.options ?? [], spec.optionLabels ?? {});
    sw?.el.classList.toggle('hidden', !spec.options?.length);
    // Versteckter Schalter darf nicht an bleiben, sonst stünden die LoRA-Felder mit leerer Auswahl da
    if (!spec.options?.length) sw?.set(false);
  };
  apply();
  fill();
  return () => void api.loras(wf.name).then((r) => {
    const before = file();
    Object.assign(spec, { options: r.options, optionLabels: r.optionLabels, triggers: r.triggers });
    apply();
    if (file() !== before) fill();
  }, () => {});
}

/** Oben was und welche Art, darunter das Modell (→ plan_video_workflows Phase 2); das Formular entsteht aus der *.map.json. */
export function inputPanel(
  workflows: WorkflowInfo[], known: ModelInfo[], onSubmit: (req: GenerateRequest, follow: boolean) => Promise<void>, onChain: (req: ChainRequest) => Promise<void>,
  onModelChange: () => void = () => {}, tools: Tool[] = [],
): InputPanel {
  const models = known.map(withChain);
  const error = h('p', { class: 'form-error' });
  const setError = (msg: string) => { error.textContent = msg; };
  const submit = h('button', { type: 'submit', class: 'primary' });
  const count = h('select', { class: 'count', title: t('form.countTitle') }, ...[1, 2, 4, 8].map((n) => h('option', { value: n }, `${n}×`)));
  const sections = h('div', { class: 'sections' });
  const submitRow = h('div', { class: 'submit-row' }, submit, count);
  // Prompt-Assistent: Ergebnis zum Kopieren oder zurück ins Formular, aus dem man kam
  const pgOut = h('textarea', { rows: 9, class: 'pg-out' });
  const pgCopy = h('button', { type: 'button', class: 'button ghost' }, t('res.copy'));
  const pgUse = h('button', { type: 'button', class: 'button ghost' }, t('pg.use'));
  const pgBox = h('div', { class: 'pg-box hidden' }, h('label', {}, h('span', { class: 'lbl' }, t('pg.result')), pgOut),
    h('div', { class: 'pg-actions' }, pgCopy, pgUse));
  let lastWork: { modelId: string; mode: Mode } | null = null;
  /** Woher das Ergebnis stammt (Modell, Art, Text, Bild) und welcher Lauf gilt: ein Ergebnis zu einem alten Text verfällt. */
  let pgFrom = '';
  let pgRun = 0;
  let pgBusy = false;
  pgCopy.addEventListener('click', () => void copyText(pgOut.value).then((ok) => {
    pgCopy.textContent = ok ? t('res.copied') : t('res.copyFail');
    setTimeout(() => { pgCopy.textContent = t('res.copy'); }, 1500);
  }));
  pgUse.addEventListener('click', () => {
    const text = pgOut.value.trim();
    if (!text || !lastWork) return;
    select(lastWork.modelId, lastWork.mode);
    if (active?.prompt) {
      active.prompt.value = text;
      active.prompt.focus();
    }
  });
  // Bilderkette und Start + Ende teilen sich den Workflow, nicht das Formular
  const forms = new Map<string, WorkflowForm>();
  const formKey = (m: ModelInfo, md: Mode) => (md === 'chain' ? `${m.modes[md] ?? ''}#chain` : m.modes[md] ?? '');
  const editFlows = new Set(models.map((m) => m.modes.edit));
  const chainFlows = new Set(models.map((m) => m.modes.chain));
  const helper = models.find((m) => m.modes.prompt);
  // Der Prompt-Assistent schreibt nur für Bild und Video
  const musicFlows = new Set(models.flatMap((m) => [m.modes.music, m.modes.cover]));
  const variants = workflows.flatMap((wf) => [{ wf, chained: false }, ...(chainFlows.has(wf.name) ? [{ wf, chained: true }] : [])]);
  for (const { wf, chained } of variants) {
    const f = buildForm(wf, () => void send(), setError, { sceneable: editFlows.has(wf.name), chained, assist: helper && wf.kind !== 'text' && !musicFlows.has(wf.name) ? () => void openAssist() : undefined });
    if (!f) continue;
    forms.set(chained ? `${wf.name}#chain` : wf.name, f);
    sections.append(f.section);
    // Stufe, Größe, Länge oder Zahl der Bilder gewechselt: Zeitzeilen folgen
    for (const ev of ['click', 'change', 'bar-change']) f.section.addEventListener(ev, () => { if (f === active && model) showBench(model, mode, true); });
  }

  // Modelle nur mit Modi, die hier keinen Reiter haben, bleiben draußen
  const usable = models.filter((m) => Object.values(m.modes).every((w) => w !== undefined && forms.has(w)) && MODES.some((md) => m.modes[md]));
  const modes = MODES.filter((md) => usable.some((m) => m.modes[md]));
  const memory: MenuMemory = readMemory(stored(MENU), stored(OLD_PICK), usable);
  const pick = (id: string | undefined, md?: Mode) => {
    const before = model;
    select(id, md);
    // Einzelfreigabe gleich bei der Wahl binden: so steht es auch in der Absage des Backends an Claude
    if ((id || model !== before) && model?.license.request && !model.licenseAck) void ensureLicense(model);
  };
  // Bereich oder Art noch einmal angeklickt: das Modell bleibt, auch wenn ihm Dateien fehlen
  const menu = modelMenu(usable, (kind) => { if (kind !== kindOf(mode)) pick(undefined, chooseMode(usable, kind, memory)); },
    (md) => { if (md !== mode) pick(undefined, md); }, (id) => pick(id, mode), timeText);
  const upNote = h('p', { class: 'bar-hint hidden' }, t('after.perHd', { s: 5 }));
  const assistRow = h('div', { class: 'assist-head hidden' }, h('strong', {}, t('mode.prompt')),
    h('button', { type: 'button', class: 'button ghost', onclick: () => { if (lastWork) select(lastWork.modelId, lastWork.mode); } }, t('pg.back')));
  const after = afterPanel(models, workflows);
  const afterSlot = h('div', {}, after.el);
  const licence = h('div', { class: 'lic-line' });
  const benchLine = h('div', { class: 'lic-line bench-line' });
  const ramLine = h('div', { class: 'lic-line bench-line' });
  const ownLine = h('div', { class: 'lic-line bench-line' });
  const bench = h('details', { class: 'bench' }, h('summary', {}, t('menu.details')), licence, benchLine, ramLine, ownLine);
  let stats: DurationStats = {};
  let statsAt = 0;
  const missing = h('p', { class: 'model-missing hidden' });
  const modelRow = h('div', { class: 'model-row' }, menu.card, upNote, bench, missing);
  let toolOn = false;
  let tool: Tool | null = null;

  /** Tonleisten ausgeblendeter Formulare verstummen, sonst läuft der Ton unsichtbar weiter. */
  const hush = (keep?: WorkflowForm) => sections.querySelectorAll('audio').forEach((x) => { if (!keep?.section.contains(x)) x.pause(); });

  function openTool(next: Tool) {
    if (tool === next) return;
    hush();
    closeTool();
    tool = next;
    toolOn = true;
    for (const x of [modelRow, menu.head, assistRow, afterSlot, count, pgBox, ...[...forms.values()].map((o) => o.section)]) x.classList.add('hidden');
    tool.section.classList.remove('hidden');
    if (tool.beside) submitRow.prepend(tool.beside);
    submit.textContent = busy ? tool.busyLabel : tool.submitLabel;
    submit.disabled = busy;
    setError('');
    tool.enter();
  }

  function closeTool() {
    if (!tool || !toolOn) return;
    toolOn = false;
    tool.section.classList.add('hidden');
    tool.beside?.remove();
    modelRow.classList.remove('hidden');
    menu.head.classList.remove('hidden');
    afterSlot.classList.remove('hidden');
    tool.leave();
    tool = null;
  }

  let mode: Mode = modes[0] ?? 't2i';
  let model: ModelInfo | null = null;
  let active: WorkflowForm | null = null;
  let busy = false;

  function showMissing(m: ModelInfo) {
    const links = (m.missing ?? []).flatMap((file, i) => {
      const url = m.downloads[file];
      return [i ? ', ' : ' ', url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, file) : file];
    });
    if (m.missing === null) missing.replaceChildren(t('model.unknown'));
    else missing.replaceChildren(...(m.missing.length ? [t('model.missing'), ...links] : []));
    missing.classList.toggle('hidden', m.missing !== null && !m.missing.length);
    if (!toolOn) submit.disabled = busy || !!m.missing?.length;
  }

  function setModels(list: ModelInfo[]) {
    for (const x of list) {
      const m = usable.find((u) => u.id === x.id);
      if (m) m.missing = x.missing;
    }
    if (!model) return;
    showMissing(model);
    showBench(model, mode, true);
  }

  /** Ohne Modell gilt das für die Art gemerkte, sonst das gewählte (chooseModel). */
  function select(modelId?: string, md: Mode = mode) {
    const m = usable.find((x) => x.id === modelId && x.modes[md]) ?? chooseModel(usable, md, model?.id, memory);
    const f = m && forms.get(formKey(m, md));
    if (!m || !f) return;
    closeTool();
    const same = md === mode && f !== active;
    // Beim Modellwechsel im selben Modus Prompt und Bildleiste mitnehmen
    if (same && active?.prompt && f.prompt && !f.prompt.value.trim()) f.prompt.value = active.prompt.value;
    if (same && active?.figures && f.figures) f.figures.set(active.figures.get(), active.figures.aspect());
    let cut = 0;
    if (same && active?.image && f.image) {
      const moving = active.image.field.drain();
      if (moving.items.length) f.image.field.set(moving.items);
      for (const u of moving.uploads) f.image.field.follow(u);
      cut = Math.max(0, moving.items.length + moving.uploads.length - f.image.field.max);
    }
    if (same && active?.wf.kind === 'video' && f.wf.kind === 'video') moveShot(active, f);
    if (active && f !== active && kindOf(mode) === 'music' && kindOf(md) === 'music') moveMusic(active, f);
    const changed = m !== model;
    mode = md;
    model = m;
    active = f;
    const text = f.wf.kind === 'text';
    if (!text) {
      lastWork = { modelId: m.id, mode: md };
      const kind = kindOf(md);
      memory.mode = md;
      memory.models[md] = m.id;
      if (kind) memory.kinds[kind] = md;
      try {
        localStorage.setItem(MENU, JSON.stringify(memory));
      } catch {
        // nur Bequemlichkeit
      }
    }
    menu.show(md, m, lastWork?.mode);
    assistRow.classList.toggle('hidden', !text);
    upNote.classList.toggle('hidden', f.wf.kind !== 'video');
    for (const o of forms.values()) o.section.classList.toggle('hidden', o !== f);
    hush(f);
    f.refresh?.();
    f.chain?.show(f.image?.field.get() ?? []);
    licence.replaceChildren(t('lic.label'), ' ',
      h('a', { href: m.license.url, target: '_blank', rel: 'noopener noreferrer' }, m.license.name), ` · ${commercialLabel(m)}`);
    licence.title = tx(m.license.summary) ?? '';
    showBench(m, md);
    showMissing(m);
    submit.textContent = f.chain ? t('chain.submit') : tx(f.wf.submit) ?? t(f.image ? 'form.edit' : 'form.generate');
    count.classList.toggle('hidden', f.wf.kind === 'video' || text || !!f.chain);
    pgBox.classList.toggle('hidden', !text || !(pgOut.value || pgBusy));
    pgUse.disabled = !lastWork;
    setError(cut ? t('bar.cut', { n: cut, max: f.image?.field.max ?? 0 }) : '');
    if (changed) onModelChange();
  }

  /** Prompt-Assistent zum gerade offenen Formular: Text, Startbild und das passende Ziel gehen mit. */
  async function openAssist() {
    const [from, m, md] = [active, model, mode];
    if (!helper || !from || !m) return;
    const target = m.id === ASSIST_NO_CAMERA.model ? ASSIST_NO_CAMERA.target : ASSIST_TARGET[md];
    const text = from.prompt?.value.trim() ?? '';
    const first = from.image?.field.get()[0];
    const key = JSON.stringify([m.id, md, text, first?.url]);
    const same = key === pgFrom;
    if (!same) { pgFrom = key; pgRun++; pgBusy = false; pgOut.value = ''; }
    select(helper.id, 'prompt');
    const f = active;
    if (!f || f === from) return;
    if (same) return void f.prompt?.focus(); // unverändert zurückgekehrt: eigene Stichworte und Ergebnis bleiben
    if (f.prompt) f.prompt.value = text;
    const wish = target === undefined ? undefined : f.wf.inputs.target?.options?.[target];
    if (wish) f.fields.get('target')?.set(wish);
    f.image?.field.set(first ? [await copyItem(first)] : []);
    f.prompt?.focus();
  }

  window.addEventListener('paste', (e) => {
    // Eine im Explorer kopierte Videodatei kommt als Datei mit Namen, ein Bild auch als Bildinhalt
    const video = [...(e.clipboardData?.files ?? [])].find((f) => VIDEO_NAME.test(f.name));
    const sound = [...(e.clipboardData?.files ?? [])].find((f) => SOUND_NAME.test(f.name));
    const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
    if ((!video && !sound && !item) || toolOn) return;
    // Text aus Office bringt ein Bild mit; im Textfeld gewinnt der Text
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea') && e.clipboardData?.types.includes('text/plain')) return;
    // Ein Video gehört ins Videofeld des Formulars; ohne eines wird ein Frame daraus
    const form = active;
    const taker = (audio: boolean) => form && [...form.fields].find(([k, x]) => x.take && (form.wf.inputs[k]?.type === 'audio') === audio)?.[1];
    const field = video ? taker(false) : undefined;
    if (video && field) { e.preventDefault(); return field.take?.(video); }
    if (sound) {
      const into = taker(true);
      if (into) { e.preventDefault(); into.take?.(sound); }
      return;
    }
    if (!active?.image) switchTo('edit');
    if (!active?.image) return;
    e.preventDefault();
    active.image.field.take(video ?? item?.getAsFile());
  });

  async function send(e?: Event) {
    e?.preventDefault();
    if (toolOn && tool) {
      if (busy) return;
      setError('');
      busy = true;
      submit.disabled = true;
      submit.textContent = tool.busyLabel;
      try {
        await tool.submit();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        busy = false;
        // Während des Renderns kann ein Modell gewählt worden sein, dessen Dateien fehlen
        submit.disabled = toolOn ? false : !!model?.missing?.length;
        if (toolOn) submit.textContent = tool.submitLabel;
      }
      return;
    }
    const f = active;
    const m = model;
    if (!f || !m || busy || submit.disabled) return;
    setError('');
    if (f.image?.field.busy() || [...f.fields.values()].some((x) => x.busy?.())) return setError(t('form.uploading'));
    if ([...f.fields].some(([k, x]) => f.wf.inputs[k]?.type === 'audio' && !f.wf.inputs[k]?.optional && x.get() === undefined)) return setError(t('snd.need'));
    const text = f.prompt?.value.trim() ?? '';
    if (f.chain) {
      if ((f.image?.field.get().length ?? 0) < 2) return setError(t('chain.need'));
      const open = f.chain.empty(text);
      if (open) { setError(t('chain.needPrompt')); return open.focus(); }
    } else if (f.prompt && !text) return void f.prompt.focus();
    // Nur wörtliche Stellen der Vorlagen zählen, eigene eckige Klammern bleiben erlaubt
    const soundField = f.fields.get('sound');
    const sound = String(soundField?.get() ?? '');
    const open = f.wf.inputs.prompt?.templates?.flatMap((x) => `${x.text} ${x.sound ?? ''}`.match(/\[[^\]]*\]/g) ?? [])
      .find((p) => text.includes(p) || sound.includes(p));
    if (open && f.prompt && !window.confirm(t('tpl.unfilled', { part: open }))) {
      if (!text.includes(open)) return void soundField?.el.querySelector<HTMLElement>('input, textarea')?.focus();
      const i = f.prompt.value.indexOf(open);
      f.prompt.focus();
      return void f.prompt.setSelectionRange(i, i + open.length);
    }
    busy = true;
    submit.disabled = true;
    try {
      // Bilder, Stücke und „Danach“ jetzt festhalten: während Lizenzfrage und Hochladen lässt sich weiterbauen
      const then = after.get();
      const gone = after.models().find((x) => x.missing?.length);
      if (gone) throw new Error(t('form.afterGone', { name: tx(gone.name) ?? gone.id }));
      const clips = f.chain?.clips(text) ?? [];
      const items = [...(f.image?.field.get() ?? [])];
      const n = f.wf.kind === 'video' ? 1 : Number(count.value);
      for (const x of [m, ...after.models()]) if (!(await ensureLicense(x))) return;
      const params: Record<string, ParamValue> = {};
      const later = f.detect?.pending() ?? [];
      for (const [key, field] of f.fields) {
        if (later.includes(key)) continue;
        // Ausgeblendet (LoRA aus/ohne Auswahl): Backend nimmt den Default, eine leere Auswahl wäre keine erlaubte Option
        if (field.el.classList.contains('hidden')) continue;
        const v = field.get();
        if (v !== undefined) params[key] = v;
      }
      const req: GenerateRequest = { workflow: f.wf.name, params, ...(then ? { after: then } : {}) };
      if (f.prompt) req.prompt = text;
      if (f.image) {
        const figs = f.figures?.get() ?? [];
        if (items.length === 0 && !figs.length && !f.wf.inputs[f.image.key]?.optional) throw new Error(t('form.needImage'));
        if (figs.length && f.figures) {
          req.figures = figs;
          req.aspect = f.figures.aspect();
        }
        req.images = [];
        // Hochgeladenes merken, damit ein zweites Absenden nicht erneut hochlädt
        for (const it of items) {
          if (it.src.kind === 'file') it.src = { kind: 'upload', id: (await api.upload(it.src.file)).inputId };
          req.images.push(it.src);
        }
      }
      if (f.chain) return await onChain({ workflow: f.wf.name, images: req.images ?? [], clips, params, ...(then ? { after: then } : {}) });
      if (f.wf.kind === 'text') {
        const mine = ++pgRun;
        pgOut.value = '';
        pgOut.placeholder = t('pg.busy');
        pgBusy = true;
        pgBox.classList.remove('hidden');
        try {
          const { text: written } = await api.enhance(req);
          if (mine === pgRun) pgOut.value = written;
        } finally {
          if (mine === pgRun) pgBusy = false;
          pgBox.classList.toggle('hidden', active?.wf.kind !== 'text' || !(pgOut.value || pgBusy));
        }
        return;
      }
      // Serie: fester Seed zählt hoch, ohne Seed würfelt der Server je Job
      const seed = Object.entries(f.wf.inputs).find(([, s]) => s.random);
      const seriesId = n > 1 ? crypto.randomUUID() : null;
      for (let i = 0; i < n; i++) {
        const p = { ...params };
        const base = seed ? params[seed[0]] : undefined;
        if (seed && typeof base === 'number' && i > 0) p[seed[0]] = (base + i) % ((seed[1].max ?? Number.MAX_SAFE_INTEGER) + 1);
        await onSubmit({ ...req, params: p, ...(seriesId ? { series: { id: seriesId, index: i + 1, size: n } } : {}) }, i === 0);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      busy = false;
      submit.disabled = !!model?.missing?.length;
    }
  }

  /** Reihenfolge: Modell des Bildes, dann das für die Art gemerkte, das gewählte, die Liste – installierte vor fehlenden. */
  function targetFor(g: Generation | null, md: Mode): ModelInfo | undefined {
    const origin = g ? usable.find((x) => Object.values(x.modes).includes(g.workflow)) : undefined;
    return origin?.modes[md] && installed(origin) ? origin : chooseModel(usable, md, model?.id, memory);
  }

  /** Stufe eines Formulars für die Zeiten; in der Kette ohne Längenfeld die Vorgabe. */
  function stageOf(f: WorkflowForm | null | undefined, images = 0, seconds?: number): string | undefined {
    const val = (k: string) => f?.fields.get(k)?.get();
    return benchStage({ megapixels: val('megapixels'), size: val('size'), duration: seconds ?? val('duration') ?? f?.wf.inputs.duration?.default }, images);
  }

  /** Eigene oder geschätzte Zeit, sonst die der RTX 3090; Hochskalierer je 5 s in 1080p, weil der Browser die Quelle nicht kennt. */
  function timeMs(m: ModelInfo, md: Mode, seconds?: number): number | null {
    // Die Zeit folgt der Länge des Stücks, der Median über alle Längen stimmte nie
    if (kindOf(md) === 'music') return null;
    if (md === 'video' || md === 'interp') return afterMs(models, stats, m, md, { mp: 2.07, frames: 121 });
    const f = forms.get(formKey(m, md));
    const real = md === 'chain' ? 'flf2v' : md;
    const pe = f?.fields.get('pe')?.get() === true;
    const stage = stageOf(f, f === active ? f?.image?.field.get().length : 0, seconds);
    const factor = refFactor(m.bench, real, stage, pe);
    const ms = benchTimes(models, stats, m, real, stage)[pe ? 'enhanced' : 'plain']?.ms ?? (factor === undefined ? null : factor * BENCH_UNIT_MS);
    // Ohne Stufe (H3) steckt die Länge nicht in der Zeit, sie gilt für 5 s
    return ms === null || stage !== undefined || seconds === undefined ? ms : (ms * seconds) / 5;
  }

  function timeText(m: ModelInfo, md: Mode): string | null {
    const ms = timeMs(m, md);
    if (ms === null) return null;
    const s = `~${shortDuration(ms, lang)}`;
    return md === 'chain' ? t('menu.perClip', { s }) : s;
  }

  /** Zeit auf der RTX 3090, eigene oder geschätzte Zeit, RAM-Empfehlung; Laufzeiten höchstens alle 20 s neu holen. */
  function showBench(m: ModelInfo, md: Mode, fresh = false) {
    const f = active;
    const chain = f?.chain;
    const val = (k: string) => (k === 'duration' && chain ? chain.seconds() || f.wf.inputs.duration?.default : f?.fields.get(k)?.get());
    // Der Film ist Video + Fortsetzung; eine hochgeladene Datei ergibt nur die Fortsetzung
    const src = f?.tail?.info ?? null;
    after.show(m, md, val, stats, src && { ...src, duration: UUID.test(String(f?.tail?.field.get())) ? src.duration : 0 });
    chain?.sum((s) => timeMs(m, md, s));
    menu.refresh();
    const b = m.bench;
    for (const x of [benchLine, ramLine, ownLine]) x.classList.toggle('hidden', !b || x === ownLine);
    if (!b) return;
    const real = md === 'chain' ? 'flf2v' : md;
    const d = (ms: number) => shortDuration(ms, lang);
    // Bilder wie beim Absenden: Szene = leere Fläche + je Figur Porträt und Blatt + Leiste
    const items = chain ? 0 : active?.image?.field.get().length ?? 0;
    const figs = active?.figures?.get().length ?? 0;
    const stage = stageOf(f, figs ? 1 + 2 * figs + items : items);
    const st = stage === undefined ? null : parseStage(stage);
    const label = !st ? null : st.mp !== undefined
      ? [`${st.mp.toLocaleString(lang)} MP`, st.images ? t('bench.images', { n: st.images }) : null].filter(Boolean).join(', ')
      : `${st.size}p, ${st.duration?.toLocaleString(lang)} s`;
    const at = label ? ` (${label})` : '';
    const speed = refFactor(b, real, stage, false);
    const enh = refFactor(b, real, stage, true);
    const times = benchTimes(models, stats, m, real, stage);
    // Referenz der RTX 3090, darunter RAM, dann die eigene GPU (gemessen oder geschätzt)
    const pair = (a: number | undefined, e: number | undefined) =>
      [a !== undefined ? d(a) : null, e !== undefined ? t('bench.enh', { s: d(e) }) : null].filter(Boolean).join(' · ');
    const ref = t('bench.ref', { at, s: speed === undefined ? t('bench.notYet')
      : pair(speed * BENCH_UNIT_MS, enh === undefined ? undefined : enh * BENCH_UNIT_MS) + (!label && tx(b.basis) ? ` (${tx(b.basis)})` : '') });
    benchLine.textContent = ref;
    benchLine.title = t('bench.title');
    ramLine.textContent = t('bench.ram', { n: b.ramGB }) + (b.ramMeasured ? '' : ` ${t('bench.est')}`);
    ramLine.title = t('bench.title');
    const { plain, enhanced } = times;
    const wf = m.modes[md];
    const mark = (v: { ms: number; own: boolean }) => d(v.ms) + (v.own ? '' : ` ${t('bench.est')}`);
    if (plain || enhanced) {
      const parts = [plain ? mark(plain) : null, enhanced ? t('bench.enh', { s: mark(enhanced) }) : null].filter(Boolean).join(' · ');
      ownLine.textContent = t('bench.mine', { at, s: parts });
    } else if (wf) {
      ownLine.textContent = t('bench.mine', { at, s: t('bench.pending', { n: Math.min(times.runs, MIN_RUNS), max: MIN_RUNS }) });
    }
    ownLine.title = t('bench.title');
    ownLine.classList.toggle('hidden', !(plain || enhanced || wf) || kindOf(md) === 'music');
    if (!fresh && Date.now() - statsAt > 20_000) {
      statsAt = Date.now();
      void api.durations().then((s) => { stats = s; if (model) showBench(model, mode, true); }).catch(() => {});
    }
  }

  function switchTo(md: Mode, g: Generation | null = null) {
    const m = targetFor(g, md);
    if (m) select(m.id, md);
  }

  function continueFrom(g: Generation, md: Mode) {
    switchTo(md, g);
    const f = active;
    if (mode !== md || !f?.image) return;
    f.figures?.set([]);
    // Neu ansetzen: Referenzen des letzten Schritts gehören nicht automatisch zum nächsten
    f.image.field.set([{ src: { kind: 'output', id: g.id }, url: imageUrl(g.id, 'thumb'), name: t('src.result', { w: g.width ?? 0, h: g.height ?? 0 }) }]);
    if (f.prompt) {
      f.prompt.value = '';
      f.prompt.focus();
    }
  }

  function extendFrom(g: Generation) {
    switchTo('extend', g);
    const f = active;
    if (mode !== 'extend' || !f?.tail) return;
    f.tail.field.set(g.id);
    f.fields.get('look')?.set(typeof g.params.look === 'string' ? g.params.look : '');
    if (!f.prompt) return;
    f.prompt.value = '';
    f.prompt.focus();
  }

  function coverFrom(g: Generation) {
    switchTo('cover', g);
    const f = active;
    if (mode !== 'cover' || !f) return;
    for (const [key, field] of f.fields) {
      const spec = f.wf.inputs[key];
      if (spec?.type === 'audio') field.set(g.id);
      else if (spec?.startOf || spec?.lengthOf) continue; // galt für die Vorlage dieses Stücks, nicht für das Stück
      else if (spec?.random) field.set(undefined); // switchTo hat den Seed des Textformulars mitgebracht
      else if (g.params[key] !== undefined) field.set(g.params[key]);
    }
    if (f.prompt) {
      f.prompt.value = g.prompt;
      f.prompt.focus();
    }
  }

  /** Parameter eines Bildes zurück ins Formular, inklusive Seed – zum Variieren den Seed leeren. */
  function remix(g: Generation) {
    const hit = usable.flatMap((m) => MODES.filter((md) => m.modes[md] === g.workflow).map((md) => ({ m, md })))[0];
    if (!hit) return setError(t('form.notLoaded', { name: g.workflow }));
    select(hit.m.id, hit.md);
    const f = active;
    if (!f) return;
    if (f.prompt) f.prompt.value = g.prompt;
    // Fehlt ein Wert (Bild älter als das Feld), gilt der Default – nicht der zufällig gerade eingestellte
    for (const [key, field] of f.fields) field.set(g.params[key] ?? f.wf.inputs[key]?.default);
    f.detect?.keep(Object.keys(g.params));
    after.set(g.params);
    if (f === active && model) showBench(model, mode, true);
    // Szene aus Figuren: Auswahl und Format zurück, die Leiste trug nur Zusatzbilder
    const figs = typeof g.params.figures === 'string' ? g.params.figures.split(',').filter(Boolean) : [];
    f.figures?.set(figs, typeof g.params.aspect === 'number' ? g.params.aspect : undefined);
    // Referenzen der Szene: erst je Figur Porträt + Blatt, danach die Zusatzbilder der Leiste
    if (figs.length) f.image?.field.set(Array.from({ length: Math.max(0, g.refCount - 2 * figs.length) }, (_, k): Item => {
      const i = 2 * figs.length + 1 + k;
      return { src: { kind: 'input', id: g.id, index: i }, url: refUrl(g.id, i), name: t('src.ref', { n: i + 1 }) };
    }));
    if (f.image && g.hasInput) {
      const main: Item = g.parentId
        ? { src: { kind: 'output', id: g.parentId }, url: imageUrl(g.parentId, 'thumb'), name: t('src.chain') }
        : { src: { kind: 'input', id: g.id, index: 0 }, url: imageUrl(g.id, 'input'), name: t('src.upload') };
      const refs = Array.from({ length: g.refCount }, (_, i): Item => (
        { src: { kind: 'input', id: g.id, index: i + 1 }, url: refUrl(g.id, i + 1), name: t('src.ref', { n: i + 2 }) }));
      f.image.field.set([main, ...refs]);
    }
    f.prompt?.focus();
    if (f.wf.kind === 'video' && g.params.afterInterp !== undefined) setError(t('form.remixSmooth'));
  }

  /** Referenz gehört zur laufenden Arbeit: gewähltes Modell vor der Herkunft des Bildes. */
  function addReference(g: Generation) {
    switchTo('edit');
    if (mode !== 'edit' || !active?.image) return;
    active.image.field.add({ src: { kind: 'output', id: g.id }, url: imageUrl(g.id, 'thumb'), name: t('src.gallery') });
  }

  function setFigures(list: Figure[]) {
    for (const f of forms.values()) f.figures?.update(list);
  }

  function useFigure(id: string) {
    switchTo('edit');
    const p = active?.figures;
    if (mode !== 'edit' || !p) return;
    p.set([...p.get().filter((x) => x !== id), id]);
    active?.prompt?.focus();
  }

  select(undefined, memory.mode && modes.includes(memory.mode) ? memory.mode : modes[0]);
  for (const x of tools) sections.append(x.section);
  const el = h('form', { class: 'panel input-panel', onsubmit: (e: Event) => void send(e) },
    menu.head, assistRow, modelRow,
    sections, afterSlot, submitRow, error, pgBox);
  // select() stellt Modell-Zeile, Formular und Absende-Knopf wieder her
  const leaveTool = () => toolOn && select(model?.id, mode);
  return { el, continueFrom, extendFrom, coverFrom, remix, addReference, hasMode: (md) => modes.includes(md), targetName: (g, md) => targetFor(g, md)?.short ?? null, setFigures, setModels, useFigure, openTool, closeTool: leaveTool,
    refreshTimes: () => { statsAt = 0; if (model) showBench(model, mode); }, clearError: () => setError('') };
}
