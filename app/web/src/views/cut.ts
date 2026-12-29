import { audioName, clipSound, soundShot, cutTrimKeep, fitSoundCuts, GAP_MIN, soundPlan, soundReach, soundRoll, soundWindow, type ShotSound, type SoundReach, type SoundShot, CLIP_GRADE_KEYS, CUT_ASPECTS, FRAME_CENTER, FRAME_ZOOM_MAX, FRAME_ZOOM_MIN, frameFitZoom, cutSize, fxActive, FX_DEFAULTS, FX_KINDS, parseAudio, parseEffect, parseFrame, parseText, TEXT_ALIGNS, TEXT_DEFAULTS, TEXT_FONTS, TEXT_STYLES, type CutAspect, type CutAudio, type CutEffect, type CutFrame, type CutText, type FxKind, type TextAlign, type TextFont, type TextStyle, cutHistory, cutLocate, cutSplit, cutTimeline, cutTrim, GRADE_KEYS, GRADE_LOOKS, gradeActive, gradeMin, NEUTRAL_GRADE, parseClipGrade, parseGrade, STILL_MAX, STILL_MIN, STILL_MOTIONS, type Generation, type StillMotion, type Grade, type GradeLook, type ParamValue } from '@brennglas/shared';
import { api, frameUrl, GEN_DRAG, imageUrl, MUSIC_DRAG, videoUrl } from '../api.ts';
import { h } from '../dom.ts';
import { lang, t } from '../i18n.ts';
import { drawWave, wave, type Wave } from './cut-audio.ts';
import { cutLive, type LiveFilm } from './cut-live.ts';

/** Schnittplatz → plan_schnitt, Aufbau → plan_bedienung Phase 2: links Reiter, Mitte Player, Steuerleiste und Zeitstrahl. */
const STORE = 'brennglas.cut';
const KINDS = ['cut', 'fade', 'fadeblack', 'fadewhite', 'wipeleft', 'slideleft'] as const;
type Kind = (typeof KINDS)[number];
const KIND_KEY = {
  cut: 'cut.kind.cut', fade: 'cut.kind.fade', fadeblack: 'cut.kind.fadeblack', fadewhite: 'cut.kind.fadewhite', wipeleft: 'cut.kind.wipeleft', slideleft: 'cut.kind.slideleft',
} as const;
/** Zeichen für den Übergangs-Knopf auf der Schnittkante. */
const KIND_MARK: Record<Kind, string> = { cut: '|', fade: '⧖', fadeblack: '■', fadewhite: '□', wipeleft: '⇠', slideleft: '⇤' };
const SPEEDS = [0.5, 0.75, 1, 1.5, 2];
/** Wählbare Länge des Zeitstrahls in Sekunden. */
/** Sichtbare Zeit im Fenster, keine Grenze für den Film; 0 = ganzer Film. */
const SPANS = [10, 20, 30, 60, 120, 300, 600, 0];
const DIRS = ['fwd', 'rev'] as const;
const FADES = [0, 0.5, 1, 2];
const CORNERS = ['tl', 'tr', 'bl', 'br'] as const;
type Corner = (typeof CORNERS)[number];
const CORNER_KEY = { tl: 'cut.pos.tl', tr: 'cut.pos.tr', bl: 'cut.pos.bl', br: 'cut.pos.br' } as const;
const TABS = ['clip', 'film', 'sound', 'text', 'fx', 'logo', 'color'] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = { clip: 'cut.tab.clip', film: 'cut.tab.film', sound: 'cut.tab.sound', text: 'cut.tab.text', fx: 'cut.tab.fx', logo: 'cut.tab.logo', color: 'cut.tab.color' } as const;
/** Effekt-Liste im Reiter „Effekte“ (→ plan_schnitt_ausbau Phase 6). */
const FX_GROUPS = [['glitch', ['glitch', 'rgb', 'flicker', 'scanlines']], ['action', ['shake', 'flash', 'punch', 'blur']], ['light', ['flare', 'leak']]] as const satisfies readonly (readonly [string, readonly FxKind[]])[];
/** Effekte mit Zufall: „Neu würfeln“ gibt einen neuen Seed. */
const FX_SEEDED: readonly FxKind[] = ['glitch', 'flicker', 'shake', 'flare', 'leak'];
/** Kürzeste Länge eines Effekt-Clips wie parseEffect: ein Bild. */
const FX_MIN = 0.04;
/** Effekt aus der Liste in eine FX-Spur ziehen. */
const FX_DRAG = 'application/x-brennglas-fx';
const newSeed = () => 1 + Math.floor(Math.random() * 999_999);
/** Bildrate für Bild zurück/vor; LTX liefert 24 fps. */
const FRAME = 1 / 24;
/** Platzhalterlänge im Zeitstrahl, solange die Dauer eines Shots noch geladen wird. */
const UNKNOWN_LEN = 5;

/** Standbild (→ plan_schnitt_ausbau Phase 4): at null = Bild aus der Galerie, sonst eingefrorener Frame des Videos id. */
interface Still { seconds: number; motion: StillMotion; at: number | null }
/** color: Korrektur nur dieses Shots, der Film-Look liegt darüber. */
interface Shot { id: string; duration: number | null; start: number; end: number | null; speed: number; reverse: boolean; color: Grade | null; still: Still | null; frame: CutFrame | null; volume: number; mute?: boolean; fadeIn?: number; fadeOut?: number; soundStart?: number; soundEnd?: number }
/** Standbild aus Fremddaten, sonst null. */
function parseStill(raw: unknown): Still | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!o || typeof o.seconds !== 'number' || !Number.isFinite(o.seconds)) return null;
  return {
    seconds: Math.min(STILL_MAX, Math.max(STILL_MIN, o.seconds)),
    motion: STILL_MOTIONS.includes(o.motion as StillMotion) ? (o.motion as StillMotion) : 'none',
    at: typeof o.at === 'number' && Number.isFinite(o.at) && o.at >= 0 ? o.at : null,
  };
}
/** Lücke (→ plan_schnitt_ausbau Phase 1b): Shot ohne ID, schwarz; entsteht beim Kürzen, damit der Rest stehen bleibt. */
const isGap = (s: Shot | undefined) => s?.id === '';
const gapShot = (seconds: number): Shot => ({ id: '', duration: null, start: 0, end: null, speed: 1, reverse: false, color: null, still: { seconds, motion: 'none', at: null }, frame: null, volume: 0 });
/** Schwarz in 16:9 für die Live-Wiedergabe. */
const GAP_URL = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9"/></svg>');
const MOTION_KEY = { none: 'cut.motion.none', in: 'cut.motion.in', out: 'cut.motion.out', left: 'cut.motion.left', right: 'cut.motion.right' } as const;
interface Trans { kind: Kind; duration: number }
/** Freie Spuren: Clips mit eigener Lage, nicht an die Bildspur gebunden. */
type LaneKind = 'audio' | 'text' | 'fx';
interface State {
  shots: Shot[];
  /** joins[i] liegt zwischen shots[i] und shots[i + 1]. */
  joins: Trans[];
  /** Vorgabe für neue Übergänge. */
  def: Trans;
  /** Übergang zur Endkarte; bis 0.69.2 war das def, alte Stände beginnen damit. */
  endJoin: Trans;
  fadeIn: number;
  fadeOut: number;
  /** Audiospur (→ plan_schnitt_ausbau Phase 2); liegt etwas darauf, wird der Ton der Shots auf shotVolume abgesenkt. */
  audio: CutAudio[];
  shotVolume: number;
  /** Textspur (→ Phase 3). */
  texts: CutText[];
  logo: string | null;
  logoPosition: Corner;
  logoScale: number;
  endcard: string | null;
  endcardSeconds: number;
  format: 'mp4' | 'webm';
  grade: Grade;
  aspect: CutAspect;
  /** Effekt-Clips auf FX 1 und FX 2 (→ Phase 6); in einer Spur überlappen sie nie. */
  effects: CutEffect[];
  /** Spurköpfe wie in Premiere: M stumm (auch im Ergebnis), S solo (nur beim Anhören); fx1/fx2 = Auge aus, die Spur wirkt nicht. */
  mute: { clip: boolean; music: boolean; fx1: boolean; fx2: boolean };
  solo: { clip: boolean; music: boolean };
}

const fresh = (): State => ({
  shots: [], joins: [], def: { kind: 'fade', duration: 0.5 }, endJoin: { kind: 'fade', duration: 0.5 }, fadeIn: 0, fadeOut: 0, audio: [], shotVolume: 0.35, texts: [], effects: [],
  logo: null, logoPosition: 'br', logoScale: 0.12, endcard: null, endcardSeconds: 2, format: 'mp4', grade: { ...NEUTRAL_GRADE }, aspect: 'auto',
  mute: { clip: false, music: false, fx1: false, fx2: false }, solo: { clip: false, music: false },
});

/** Fremde Daten aus dem Speicher: jedes Feld prüfen, sonst Vorgabe – ein alter Stand darf die App nie am Start hindern.
 *  Bereiche wie /api/concat und MCP, nicht wie die Regler: sonst bog Rückgängig oder Neuladen einen MCP-Schnitt still um. */
function sane(raw: unknown): State {
  const f = fresh();
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const trans = (v: unknown, d: Trans): Trans => {
    const j = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    return { kind: KINDS.includes(j.kind as Kind) ? (j.kind as Kind) : d.kind, duration: num(j.duration, d.duration, 0, 3) };
  };
  const shots = (Array.isArray(o.shots) ? o.shots : []).flatMap((x): Shot[] => {
    const s = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    if (typeof s.id !== 'string') return [];
    if (s.id === '') {
      const g = (s.still && typeof s.still === 'object' ? s.still : {}) as Record<string, unknown>;
      return [gapShot(num(g.seconds, 1, GAP_MIN, 600))];
    }
    const duration = typeof s.duration === 'number' && s.duration > 0 ? s.duration : null;
    return [{ id: s.id, duration, start: num(s.start, 0, 0, 1e6), end: typeof s.end === 'number' ? s.end : null, speed: num(s.speed, 1, 0.5, 2), reverse: s.reverse === true, color: parseClipGrade(s.color), still: parseStill(s.still), frame: parseFrame(s.frame), volume: num(s.volume, 1, 0, 2), mute: s.mute === true, fadeIn: num(s.fadeIn, 0, 0, 10), fadeOut: num(s.fadeOut, 0, 0, 10), soundStart: num(s.soundStart, 0, -1e5, 1e5), soundEnd: num(s.soundEnd, 0, -1e5, 1e5) }];
  });
  const def = trans(o.def, f.def);
  const m = (o.music && typeof o.music === 'object' ? o.music : {}) as Record<string, unknown>;
  return {
    shots, def,
    endJoin: trans(o.endJoin, def),
    joins: shots.slice(1).map((_, i) => trans((Array.isArray(o.joins) ? o.joins : [])[i], def)),
    fadeIn: num(o.fadeIn, 0, 0, 5),
    fadeOut: num(o.fadeOut, 0, 0, 5),
    // bis 0.65: eine Musik ab 0 → ein Audioclip mit den Blenden, die der Server damals fest setzte
    audio: Array.isArray(o.audio) ? o.audio.flatMap((a) => parseAudio(a) ?? [])
      : str(m.path) ? [oldMusic(m.path as string, str(m.name), num(o.musicVolume, 0.8, 0, 1.5))] : [],
    shotVolume: num(o.shotVolume, f.shotVolume, 0, 1),
    texts: Array.isArray(o.texts) ? o.texts.flatMap((x) => parseText(x) ?? []) : [],
    effects: Array.isArray(o.effects) ? o.effects.flatMap((x) => parseEffect(x) ?? []) : [],
    logo: str(o.logo),
    logoPosition: CORNERS.includes(o.logoPosition as Corner) ? (o.logoPosition as Corner) : f.logoPosition,
    logoScale: num(o.logoScale, f.logoScale, 0.03, 0.5),
    endcard: str(o.endcard),
    endcardSeconds: num(o.endcardSeconds, f.endcardSeconds, 0.5, 10),
    format: o.format === 'webm' ? 'webm' : 'mp4',
    grade: parseGrade(o.grade) ?? f.grade,
    aspect: CUT_ASPECTS.includes(o.aspect as CutAspect) ? (o.aspect as CutAspect) : 'auto',
    mute: { ...flags(o.mute), ...fxOff(o.mute) },
    solo: flags(o.solo),
  };
}

/** Schalter je Tonspur aus Fremddaten. */
function flags(raw: unknown): { clip: boolean; music: boolean } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { clip: o.clip === true, music: o.music === true };
}
/** Ausgeblendete Effektspuren aus Fremddaten; ältere Stände ohne Feld zeigen beide. */
function fxOff(raw: unknown): { fx1: boolean; fx2: boolean } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { fx1: o.fx1 === true, fx2: o.fx2 === true };
}
/** Pegel in dB: 0 = stumm (−∞), höchstens +6 dB (Faktor 2). */
const toDb = (v: number) => (v <= 0.0005 ? -Infinity : 20 * Math.log10(v));
const fromDb = (d: number) => (d <= -40.5 ? 0 : Math.round(10 ** (d / 20) * 10000) / 10000);
const fmtDb = (v: number) => (v <= 0.0005 ? '−∞ dB' : `${toDb(v) > 0.04 ? '+' : ''}${toDb(v).toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} dB`.replace('-', '−'));
const oldMusic = (path: string, name: string | null, volume: number): CutAudio => (
  { path, name: name ?? path.split(/[\\/]/).pop() ?? path, at: 0, start: 0, end: null, volume, fadeIn: 0.3, fadeOut: 1.5 });

function load(): State {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return sane(JSON.parse(raw));
  } catch {
    // gesperrt oder kaputt: leer anfangen
  }
  return fresh();
}

const sec = (x: number) => `${x.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
const pct = (x: number) => `${Math.round(x * 100)} %`;
const len = (s: Shot) => (s.still ? s.still.seconds : s.duration === null ? null : ((s.end ?? s.duration) - s.start) / s.speed);
const blend = (j: Trans) => (j.kind === 'cut' ? 0 : j.duration);
/** Stelle im Quellvideo zu Sekunde x des Shots im Film und zurück; rückwärts von hinten gezählt. */
const srcAt = (s: Shot, x: number) => (s.still ? x : s.reverse ? (s.end ?? s.duration ?? s.start) - x * s.speed : s.start + x * s.speed);
const localAt = (s: Shot, src: number) => Math.max(0, (s.still ? src : s.reverse ? (s.end ?? s.duration ?? src) - src : src - s.start) / s.speed);
/** Vorschaubild eines Clips: beim eingefrorenen Frame genau dieser. */
const thumbOf = (s: Shot) => (s.still?.at != null ? frameUrl(s.id, s.still.at) : imageUrl(s.id, 'thumb'));
/** Uhrzeit im Film: 00:06,2 */
const clock = (x: number) => {
  const m = Math.floor(Math.max(0, x) / 60);
  const s = Math.max(0, x) - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toLocaleString(lang, { minimumIntegerDigits: 2, minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
};

export interface Cut {
  settings: HTMLElement;
  stage: HTMLElement;
  /** Steht in der Zeile neben „Rendern“. */
  preview: HTMLElement;
  /** Galerie-Klick im Schnitt: Video hinein, schon drin → heraus. */
  toggle(g: Generation): void;
  add(g: Generation): void;
  /** Position(en) je Video für die Galerie-Kacheln. */
  marks(): Map<string, string>;
  /** Rendern in voller Qualität; wirft mit Meldung für das Formular. */
  render(): Promise<void>;
  /** Fertigen Schnitt aus der Galerie wieder öffnen. */
  open(g: Generation): void;
  /** Projekt (→ plan_projekte): Stand abgeben und übernehmen, leeren, Änderungen melden. */
  project: { state(): unknown; load(raw: unknown): void; reset(): void; isEmpty(): boolean; watch(fn: () => void): void; thumbFrom(): string | undefined };
}

export function cutView(onMarks: () => void, workId: () => string | null): Cut {
  let st = load();
  let sel: { kind: 'shot' | 'join' | LaneKind; i: number } | null = null;
  /** Stand vor „Im Schnitt öffnen“, zum Zurückholen. */
  let prev: State | null = null;
  const missing = new Set<string>();
  let tab: Tab = 'clip';
  /** Rand ziehen (→ plan_schnitt_ausbau Phase 1): links bleibt der Rest um shift stehen und rückt erst beim Loslassen auf. */
  let trim: { i: number; edge: 'l' | 'r'; len0: number; shift: number; head: number | null; snap: number | null } | null = null;

  function normalize() {
    // Lücken: nie am Ende, nie ohne Clip, zwei nebeneinander werden eine
    if (!st.shots.some((s) => !isGap(s))) st.shots = [];
    while (st.joins.length < st.shots.length - 1) st.joins.push({ ...st.def });
    st.joins.length = Math.max(0, st.shots.length - 1);
    while (isGap(st.shots[st.shots.length - 1])) {
      st.shots.pop();
      st.joins.pop();
    }
    for (let k = st.shots.length - 2; k >= 0; k--) {
      const a = st.shots[k];
      const b = st.shots[k + 1];
      if (a?.still && b?.still && isGap(a) && isGap(b)) {
        a.still.seconds = Math.round((a.still.seconds + b.still.seconds - blend(st.joins[k] as Trans)) * 1000) / 1000;
        st.shots.splice(k + 1, 1);
        st.joins.splice(k, 1);
      }
    }
    // Blenden an einer Lücke nur, wenn sie hineinpassen („auf alle“, Umsortieren, Rest beim Füllen); sonst harter Schnitt
    st.shots.forEach((s, k) => {
      if (!isGap(s) || !s?.still) return;
      const j1 = st.joins[k - 1];
      const j2 = st.joins[k];
      const b1 = j1 ? blend(j1) : 0;
      if (j2 && b1 + blend(j2) + 0.05 > s.still.seconds + 0.001) j2.kind = 'cut';
      if (j1 && b1 + (j2 ? blend(j2) : 0) + 0.05 > s.still.seconds + 0.001) j1.kind = 'cut';
    });
  }
  normalize();

  /** Dauer gehört nicht in den Verlauf: sie kommt nachgeladen und wäre sonst ein eigener Schritt. */
  const known = new Map<string, number>();
  // Feste Form wie beim Laden (sane): sonst wich der zurückgeholte Stand in Schlüssel-Reihenfolge ab und wurde ein neuer Schritt
  const stamp = () => JSON.stringify(sane({ ...st, shots: st.shots.map((s) => ({ ...s, duration: null })) }));
  let hist = cutHistory(stamp());
  /** Projekt (→ plan_projekte): meldet jede Änderung; quiet beim Laden, sonst gälte ein geöffnetes Projekt sofort als geändert. */
  let notify: () => void = () => {};
  let quiet = false;
  /** Regler, Textfeld, Farbe und Mausrad melden laufend: dicht aufeinander und von derselben Eingabe ist ein Schritt. */
  let lastCommit = 0;
  /** Eingabe, die gerade meldet, und die des letzten Schritts; Knöpfe und Tasten bleiben eigene Schritte (→ plan_abnahme_nacharbeit T-02). */
  let src: EventTarget | null = null;
  let lastSrc: EventTarget | null = null;
  const feed = (el: EventTarget, fn: () => void) => {
    src = el;
    try {
      fn();
    } finally {
      src = null;
    }
  };

  /** group: gehört zum laufenden Vorgang (Rand ziehen), sonst nur dieselbe laufende Eingabe; true, wenn ein Schritt entstand. */
  function save(group?: boolean): boolean {
    // Umsortieren und „für alle“ legen sonst Blenden an Lücken oder eine Lücke ans Ende
    normalize();
    fitSound();
    const changed = hist.commit(stamp(), group ?? (src !== null && src === lastSrc && Date.now() - lastCommit < 700));
    if (changed) {
      lastCommit = Date.now();
      lastSrc = group === undefined ? src : null;
      if (!quiet) notify();
    }
    if (!st.shots.length && showing === 'live') showBlank();
    undoBtn.disabled = !hist.canUndo();
    redoBtn.disabled = !hist.canRedo();
    try {
      localStorage.setItem(STORE, JSON.stringify(st));
    } catch {
      // nur Bequemlichkeit
    }
    onMarks();
    for (const f of heads) f();
    drawStrip();
    return changed;
  }

  // --- Mitte: Player, Steuerleiste, Zeitstrahl ---
  const status = h('div', { class: 'status' });
  const total = h('div', { class: 'cut-total' });
  /** Der Player zeigt nur fertige Filme (Vorschau, Ergebnis); den Schnitt selbst spielt die Live-Wiedergabe. */
  const player = h('video', { class: 'player cut-player', controls: true, playsinline: true, preload: 'metadata' });
  const liveView = cutLive(() => liveFilm(), () => drawHead(), t('cut.reverseFlag'));
  // Leer: schwarze Fläche mit Hinweis statt eines leeren Browser-Players
  const blank = h('div', { class: 'cut-blank' }, t('cut.empty'));
  const screen = h('div', { class: 'cut-screen' }, player, liveView.el, blank);
  let showing: 'live' | 'film' | null = null;
  const inspector = h('div', { class: 'cut-inspect' });
  const error = h('p', { class: 'form-error' });
  const undo = h('button', { type: 'button', class: 'button ghost hidden' }, t('cut.undoOpen'));
  const clearBtn = h('button', { type: 'button', class: 'button ghost' }, t('cut.clear'));
  const previewBtn = h('button', { type: 'button', class: 'button ghost cut-preview' }, t('cut.preview'));
  const undoBtn = h('button', { type: 'button', class: 'button ghost', title: t('cut.undo'), 'aria-label': t('cut.undo'), disabled: true, onclick: () => restore(hist.undo()) }, '↶');
  const redoBtn = h('button', { type: 'button', class: 'button ghost', title: t('cut.redo'), 'aria-label': t('cut.redo'), disabled: true, onclick: () => restore(hist.redo()) }, '↷');

  const tbtn = (text: string, title: string, fn: () => void) => h('button', { type: 'button', class: 'button ghost', title, 'aria-label': title, onclick: fn }, text);
  const timeEl = h('span', { class: 'cut-time' });
  const playBtn = tbtn('▶', t('cut.play'), () => togglePlay());
  const transport = h('div', { class: 'cut-transport' },
    tbtn('⏮', t('cut.toStart'), () => seekEdge(false)),
    tbtn('◂|', t('cut.frameBack'), () => step(-FRAME)),
    playBtn,
    tbtn('|▸', t('cut.frameFwd'), () => step(FRAME)),
    tbtn('⏭', t('cut.toEnd'), () => seekEdge(true)),
    timeEl);

  const ruler = h('div', { class: 'cut-ruler', title: t('cut.rulerTitle') });
  const joinRow = h('div', { class: 'cut-joins' });
  const strip = h('div', { class: 'cut-strip' });
  const textTrack = h('div', { class: 'cut-track text' });
  const logoTrack = h('div', { class: 'cut-track' });
  const musicTrack = h('div', { class: 'cut-track music' });
  const playhead = h('div', { class: 'cut-playhead hidden' });
  /** Hilfslinie beim Einrasten, über alle Spuren. */
  const snapLine = h('span', { class: 'cut-snapline hidden' });
  /** Ton der Clips, eigene Spur unter dem Bild wie A1 in Premiere: groß genug, um daran zu schneiden. */
  const soundTrack = h('div', { class: 'cut-track csnd' });
  /** Effektspuren über dem Bild wie V2/V3 in Premiere, Index = track; FX 2 liegt oben. */
  const fxTracks = [h('div', { class: 'cut-track fx fx1' }), h('div', { class: 'cut-track fx fx2' })] as const;
  const lanes = h('div', { class: 'cut-lanes' }, ruler, fxTracks[1], fxTracks[0], joinRow, strip, soundTrack, musicTrack, textTrack, logoTrack, playhead, snapLine);
  const scroller = h('div', { class: 'cut-scroll' }, lanes);
  let zoom = 1;
  /** Sichtbare Länge des Zeitstrahls: Clips bleiben gleich breit, egal wie viel drin ist; erst was nicht passt, verlängert ihn. */
  const SPAN_STORE = 'brennglas.cut.span';
  let span = 20;
  try {
    // ohne Eintrag gäbe Number(null) 0 = „ganzer Film“ statt der Vorgabe
    const raw = localStorage.getItem(SPAN_STORE);
    const v = raw === null ? span : Number(raw);
    if (SPANS.includes(v) || (v >= 5 && v <= 7200)) span = v;
  } catch {
    // gesperrt: Vorgabe
  }
  const clockOf = (x: number) => (x >= 60 ? `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, '0')}` : String(x));
  // Eigene Zeit: Sekunden oder m:ss, 5 s bis 2 h
  const spanInput = h('input', { type: 'text', class: 'cut-span-own', title: t('cut.spanOwn'), placeholder: 'm:ss', value: SPANS.includes(span) ? '' : clockOf(span) });
  const spanSel = h('select', { class: 'cut-span', title: t('cut.span') },
    ...SPANS.map((x) => h('option', { value: x, selected: x === span }, x === 0 ? t('cut.spanAll') : x >= 300 ? `${x / 60} min` : `${x} s`)),
    h('option', { value: 'own', selected: !SPANS.includes(span) }, t('cut.spanOwn')));
  const setSpan = (v: number) => {
    span = v;
    try {
      localStorage.setItem(SPAN_STORE, String(span));
    } catch {
      // nur Bequemlichkeit
    }
    drawStrip();
  };
  spanInput.classList.toggle('hidden', SPANS.includes(span));
  spanSel.addEventListener('change', () => {
    const own = spanSel.value === 'own';
    spanInput.classList.toggle('hidden', !own);
    if (own) {
      spanInput.value = clockOf(spanNow());
      spanInput.focus();
      spanInput.select();
    } else setSpan(Number(spanSel.value));
  });
  spanInput.addEventListener('change', () => {
    const m = /^\s*(?:(\d+):)?(\d+(?:[.,]\d+)?)\s*$/.exec(spanInput.value);
    if (!m) return void (spanInput.value = clockOf(spanNow()));
    const v = Math.min(7200, Math.max(5, Number(m[1] ?? 0) * 60 + Number((m[2] ?? '0').replace(',', '.'))));
    spanInput.value = clockOf(v);
    setSpan(v);
  });
  // Spurköpfe der Ton- und Effektspuren wie in Premiere: Klick auf den Namen wechselt klein/groß (gemerkt), M stumm, S solo, Auge
  const FOLD_STORE = 'brennglas.cut.fold';
  const folded = new Set<string>();
  try {
    for (const k of JSON.parse(localStorage.getItem(FOLD_STORE) ?? '[]') as unknown[]) if (k === 'csnd' || k === 'music' || k === 'fx1' || k === 'fx2') folded.add(k);
  } catch {
    // gesperrt oder kaputt: alles groß
  }
  /** Ist die Spur beim Anhören zu hören (Solo schlägt Stumm)? Im Ergebnis zählt nur M, wie beim Export in Premiere. */
  const heard = (k: 'clip' | 'music') => (st.solo.clip || st.solo.music ? st.solo[k] : !st.mute[k]);
  const heads: (() => void)[] = [];
  function trackHead(key: 'csnd' | 'music' | 'fx1' | 'fx2', text: string): HTMLElement {
    const name = h('span', { class: 'cut-head-name', title: t('cut.fold') }, text);
    let paint: () => void;
    let buttons: HTMLElement[];
    if (key === 'fx1' || key === 'fx2') {
      // Auge wie „Spurausgabe“ in Premiere: aus = wirkt weder live noch im Ergebnis, die Clips bleiben
      const eye = h('button', { type: 'button', class: 'cut-ms eye', title: t('cut.fxEye') });
      eye.addEventListener('click', () => { st.mute[key] = !st.mute[key]; save(); });
      buttons = [eye];
      paint = () => {
        eye.textContent = st.mute[key] ? '○' : '●';
        eye.classList.toggle('on', st.mute[key]);
        timeline.classList.toggle(`silent-${key}`, st.mute[key]);
      };
    } else {
      const k = key === 'csnd' ? 'clip' : 'music';
      const ms = (which: 'mute' | 'solo', label: string, title: string) => {
        const b = h('button', { type: 'button', class: `cut-ms ${which}`, title }, label);
        b.addEventListener('click', () => { st[which][k] = !st[which][k]; save(); });
        return b;
      };
      const m = ms('mute', 'M', t('cut.trackMute'));
      const so = ms('solo', 'S', t('cut.trackSolo'));
      buttons = [m, so];
      paint = () => {
        m.classList.toggle('on', st.mute[k]);
        so.classList.toggle('on', st.solo[k]);
        timeline.classList.toggle(`silent-${key}`, !heard(k));
      };
    }
    const el = h('span', { class: 'cut-head' }, name, ...buttons);
    const show = () => {
      paint();
      timeline.classList.toggle(`fold-${key}`, folded.has(key));
    };
    name.addEventListener('click', () => {
      if (folded.has(key)) folded.delete(key);
      else folded.add(key);
      try {
        localStorage.setItem(FOLD_STORE, JSON.stringify([...folded]));
      } catch {
        // nur Bequemlichkeit
      }
      show();
    });
    heads.push(show);
    queueMicrotask(show);
    return el;
  }
  const zoomBy = (f: number) => { zoom = Math.min(16, Math.max(1, zoom * f)); drawStrip(); };
  const timeline = h('div', { class: 'cut-tl' },
    h('div', { class: 'cut-tlhead' }, h('span', { class: 'lbl' }, t('cut.tl')), h('span', { class: 'cut-hint' }, t('cut.tlHint')),
      undoBtn, redoBtn, tbtn('✂', t('cut.split'), () => { if (!splitLane()) split(); }), tbtn('❄', t('cut.freeze'), () => freeze()),
      spanSel, spanInput, tbtn('−', t('cut.zoomOut'), () => zoomBy(1 / 1.5)), tbtn('+', t('cut.zoomIn'), () => zoomBy(1.5))),
    h('div', { class: 'cut-tlbody' },
      h('div', { class: 'cut-labels' }, h('span', {}), trackHead('fx2', 'FX 2'), trackHead('fx1', 'FX 1'), h('span', {}, t('cut.track.trans')), h('span', {}, t('cut.track.video')), trackHead('csnd', t('cut.track.clipSound')), trackHead('music', t('cut.track.music')), h('span', {}, t('cut.track.text')), h('span', {}, t('cut.track.logo'))),
      scroller));
  const stage = h('section', { class: 'result cut-stage hidden' }, h('div', { class: 'cut-head' }, status, undo, clearBtn, total), screen, transport, timeline, error);

  player.addEventListener('timeupdate', () => drawHead());
  let raf = 0;
  const loop = () => { drawHead(); raf = player.paused ? 0 : requestAnimationFrame(loop); };
  player.addEventListener('play', () => { if (!raf) raf = requestAnimationFrame(loop); });
  for (const ev of ['pause', 'seeked', 'loadedmetadata']) player.addEventListener(ev, drawHead);

  /** Gelöschte Galerie-Videos auch dann erkennen, wenn die Dauer schon gemerkt ist; nur hier entsteht „fehlt“ (→ plan_abnahme_nacharbeit T-14). */
  function check(s: Shot) {
    if (isGap(s)) return;
    void api.generation(s.id)
      .then((g) => {
        if (g.status !== 'done' || g.audio || (s.still && s.still.at === null ? !!g.video : !g.video)) throw new Error();
        if (missing.delete(s.id)) drawStrip();
      })
      .catch(() => { missing.add(s.id); drawStrip(); });
  }

  /** Fertigen Film im Player zeigen (Vorschau, Ergebnis, geöffneter Schnitt). */
  function play(url: string, text: string) {
    liveView.pause();
    showing = 'film';
    blank.classList.add('hidden');
    liveView.el.classList.add('hidden');
    player.classList.remove('hidden');
    if (player.getAttribute('src') !== url) player.src = url;
    player.currentTime = 0;
    status.textContent = text;
  }

  function showBlank() {
    liveView.pause();
    showing = null;
    liveView.el.classList.add('hidden');
    player.classList.add('hidden');
    blank.classList.remove('hidden');
    status.textContent = '';
  }
  /** Den Schnitt live zeigen: alle Shots am Stück, Übergänge, Farbe, Logo und Musik angenähert. */
  function enterLive() {
    if (showing === 'live') return;
    player.pause();
    showing = 'live';
    blank.classList.add('hidden');
    player.classList.add('hidden');
    liveView.el.classList.remove('hidden');
    status.textContent = t('cut.showLive');
  }
  /** Wirksamer Ausschnitt wie im Server: eigener, sonst bei festem Seitenverhältnis mittig gefüllt. */
  const frameOf = (s: Shot): CutFrame | null => s.frame ?? (st.aspect !== 'auto' ? FRAME_CENTER : null);
  /** Audiodateien der Live-Wiedergabe: nur hochgeladene (Inhalts-Hash), fremde Pfade klingen erst im Ergebnis. */
  const audioUrl = (a: CutAudio) => {
    const name = audioName(a.path);
    return name ? `/api/audio/${name}` : null;
  };
  /** Wellenform je Datei; die Länge der Datei kommt mit, bis dahin reicht der Clip bis ans Filmende. */
  const waves = new Map<string, Wave>();
  function loadWave(a: CutAudio) {
    const url = audioUrl(a);
    if (!url || waves.has(a.path)) return;
    void wave(url).then((w) => {
      if (!w || waves.has(a.path)) return;
      waves.set(a.path, w);
      drawStrip();
    });
  }
  /** Wellenform des eigenen Tons je Video (null = ohne Ton); einmal je Datei. */
  const clipWaves = new Map<string, Wave | null>();
  function clipWave(id: string): Wave | null {
    if (!clipWaves.has(id)) {
      clipWaves.set(id, null);
      void wave(videoUrl(id)).then((w) => {
        if (!w) return;
        clipWaves.set(id, w);
        drawStrip();
      });
    }
    return clipWaves.get(id) ?? null;
  }
  const fileLen = (a: CutAudio) => waves.get(a.path)?.duration ?? null;
  /** Länge des Audioclips im Zeitstrahl. */
  const alen = (a: CutAudio) => Math.max(0.1, (a.end ?? fileLen(a) ?? a.start + Math.max(1, geo.total - a.at)) - a.start);
  /** Was von einem Clip der freien Spuren im Film liegt; dahinter fällt er weg wie in Live und Server (→ plan_abnahme_nacharbeit T-06). */
  const inFilm = (at: number, l: number) => Math.min(l, Math.max(0, geo.total - at));
  const pastEnd = (vis: number, l: number, p: number) => (vis < l - 0.001 ? [h('span', { class: 'cut-past', title: t('cut.pastEnd'), style: `width:${(l - vis) * p}px` })] : []);
  function liveFilm(): LiveFilm {
    const fv = firstVideo();
    return {
      shots: st.shots.map((s) => (isGap(s)
        ? { url: GAP_URL, start: 0, end: s.still?.seconds ?? 1, speed: 1, reverse: false, color: null, still: 'none' as const, frame: null, volume: 0, gap: true }
        : s.still
        ? { url: s.still.at === null ? imageUrl(s.id, 'full') : frameUrl(s.id, s.still.at), start: 0, end: s.still.seconds, speed: 1, reverse: false, color: s.color, still: s.still.motion, frame: frameOf(s), volume: 0 }
        : { url: videoUrl(s.id), start: s.start, end: s.end ?? s.duration ?? s.start + UNKNOWN_LEN, speed: s.speed, reverse: s.reverse, color: s.color, still: null, frame: frameOf(s), volume: heard('clip') ? s.volume : 0, mute: s.mute === true, fadeIn: s.fadeIn ?? 0, fadeOut: s.fadeOut ?? 0, soundStart: s.soundStart ?? 0, soundEnd: s.soundEnd ?? 0, ...(s.duration ? { duration: s.duration } : {}) })),
      // auto: Format des ersten Videos (ohne Video des ersten Bilds) schon, bevor ein Element dafür geladen ist
      aspect: st.aspect === 'auto' ? (fv ? fv.w / fv.h : null) : (([a, b]) => (a ?? 16) / (b ?? 9))(st.aspect.split(':').map(Number)),
      starts: geo.starts,
      lens: geo.end ? [...geo.lens, st.endcardSeconds] : geo.lens,
      kinds: [...st.joins.map((j) => j.kind), ...(geo.end ? [st.endJoin.kind] : [])],
      total: geo.total,
      endcard: geo.end && st.endcard ? imageUrl(st.endcard, 'full') : null,
      logo: st.logo ? { url: imageUrl(st.logo, 'full'), position: st.logoPosition, scale: st.logoScale } : null,
      // wie im Server: was hinter dem Film läge, fällt weg
      audio: (heard('music') ? st.audio : []).map((a) => ({ url: audioUrl(a), at: a.at, start: a.start, len: Math.min(alen(a), geo.total - a.at), volume: a.volume, fadeIn: a.fadeIn, fadeOut: a.fadeOut })),
      // Absenken wie im Ergebnis: nur M zählt, Solo nicht (→ plan_abnahme_nacharbeit T-17)
      duck: (st.mute.music ? [] : st.audio).map((a) => ({ at: a.at, len: Math.min(alen(a), geo.total - a.at), volume: a.volume })),
      shotVolume: st.shotVolume,
      texts: st.texts,
      // len ungekürzt: die Ausblende rechnet ab len, der Server kappt nur die Bilder hinter dem Film; FX 1 wirkt zuerst
      effects: fxActive(st.effects, st.mute).filter((x) => x.at < geo.total - 0.001).sort((a, b) => a.track - b.track || a.at - b.at),
      fps: fv?.fps ?? 24,
      height: fv ? cutSize(fv.w, fv.h, st.aspect).h : 1080,
      fadeIn: st.fadeIn,
      fadeOut: st.fadeOut,
      grade: st.grade,
    };
  }
  /** Bildrate und Größe des Films wie im Server: erstes Video, ohne Video das erste Bild mit 24 fps; je Quelle einmal erfragt, bis dahin null. */
  const probes = new Map<string, { fps: number; w: number; h: number } | null>();
  function firstVideo(): { fps: number; w: number; h: number } | null {
    const v = st.shots.find((s) => !isGap(s) && !s.still) ?? st.shots.find((s) => !isGap(s));
    if (!v) return null;
    // Format des Films ohne geladenes Element, Effekte je Filmbild, Scanlines auf Filmpixeln
    if (!probes.has(v.id)) {
      probes.set(v.id, null);
      // Bild aus der Galerie: der Server kappt es auf das Vierfache von 1920 (capImage), ein eingefrorener Frame hat die Größe seines Videos
      const size = v.still?.at === null
        ? api.generation(v.id).then((g) => {
          const k = Math.min(1, (FRAME_ZOOM_MAX * 1920) / Math.max(g.width ?? 0, g.height ?? 0));
          return g.width && g.height ? { fps: 24, w: Math.round(g.width * k), h: Math.round(g.height * k) } : null;
        })
        : api.videoFrame(v.id, 0, false).then((r) => ({ fps: r.fps, w: r.width, h: r.height }));
      void size.then((p) => { probes.set(v.id, p); if (showing === 'live') liveView.refresh(); }).catch(() => {});
    }
    const p = probes.get(v.id) ?? null;
    return p && v.still ? { ...p, fps: 24 } : p;
  }
  function togglePlay() {
    if (showing === 'film') return void (player.paused ? player.play().catch(() => {}) : player.pause());
    if (!st.shots.length) return;
    enterLive();
    if (liveView.playing()) liveView.pause();
    else liveView.play();
  }
  /** Stelle src der Quelle von Shot i live zeigen (Klick, Kürzen, Regler). */
  function showSrc(i: number, src: number) {
    const s = st.shots[i];
    if (!s) return;
    enterLive();
    liveView.pause();
    // knapp vor dem Ende bleiben: genau dort liefe schon der nächste Clip
    const len = geo.lens[i] ?? 0;
    liveView.seek((geo.starts[i] ?? 0) + Math.min(Math.max(0, localAt(s, src)), Math.max(0, len - 0.01)), i);
  }

  /** Dauer eines Galerie-Videos, null erst nach Wiederholungen; wiederholt wird, solange wanted() gilt. */
  function loadDuration(id: string, wanted: () => boolean = () => true, tries = 2): Promise<number | null> {
    // Länge der Videospur per ffprobe wie im Server: der Browser meldet den Container, J/L am Anschlag reichte sonst hinter die Quelle
    return api.videoFrame(id, 0, false)
      .then((r) => {
        if (!probes.get(id)) probes.set(id, { fps: r.fps, w: r.width, h: r.height });
        return r.duration as number | null;
      })
      // ein Fehler heißt noch nicht „fehlt“, das entscheidet check() (→ plan_abnahme_nacharbeit T-14)
      .catch(() => (tries <= 0 ? null : new Promise<number | null>((res) => window.setTimeout(() => res(wanted() ? loadDuration(id, wanted, tries - 1) : null), 800))));
  }
  /** Quellen, deren Länge in dieser Sitzung schon gemessen wurde; gespeicherte Längen stammten bis 0.71.0 vom Browser. */
  const measured = new Set<string>();
  function probe(s: Shot) {
    if (s.still) return;
    if (s.duration !== null) known.set(s.id, s.duration);
    if (s.duration !== null && measured.has(s.id)) return;
    measured.add(s.id);
    const open = () => st.shots.some((x) => x.id === s.id && x.duration === null);
    void loadDuration(s.id, open).then((d) => {
      if (d === null) return void (open() && check(s));
      if (known.get(s.id) === d && !open()) return;
      known.set(s.id, d);
      // Kürzen ersetzt die Shots durch Kopien: an alle Shots dieser Quelle schreiben, nicht an s
      for (const x of st.shots) if (x.id === s.id && !x.still) x.duration = d;
      save();
      if (sel?.kind === 'shot' && st.shots[sel.i]?.id === s.id) drawInspector();
    });
  }

  /** Shot oder Übergang wählen; der Reiter springt auf „Clip“. at = Stelle im Quellvideo. */
  function select(kind: 'shot' | 'join', i: number, at?: number) {
    sel = { kind, i };
    const s = st.shots[kind === 'shot' ? i : i + 1];
    if (kind === 'shot' && s) showSrc(i, at ?? srcAt(s, 0));
    // Übergang: vom Beginn der Blende an, Leertaste spielt ihn ab; der zur Endkarte hat keinen Shot dahinter
    if (kind === 'join' && geo.starts[i + 1] !== undefined) {
      enterLive();
      liveView.pause();
      liveView.seek(geo.starts[i + 1] ?? 0);
    }
    if (tab !== 'clip') {
      tab = 'clip';
      drawSettings();
    }
    drawInspector();
    drawStrip();
  }

  // --- Abspielkopf und Steuerleiste ---
  /** Lage im Film: Shot-Starts aus derselben Rechnung wie der Server (cutTimeline), Endkarte hinten an. */
  function layout() {
    const lens = st.shots.map((s) => len(s) ?? UNKNOWN_LEN);
    const blends = st.joins.map(blend);
    const end = !!st.endcard && st.shots.length > 0;
    const { starts, total: sum } = cutTimeline(end ? [...lens, st.endcardSeconds] : lens, end ? [...blends, blend(st.endJoin)] : blends);
    return { lens, starts, total: sum, end };
  }
  let geo = layout();
  const spanNow = () => span || Math.max(10, geo.total);
  const shown = () => Math.max(spanNow(), geo.total);
  // fester Maßstab: nur Spanne und Zoom; ein längerer Film verlängert den Zeitstrahl, statt alle Clips zu stauchen
  const pps = () => (Math.max(160, scroller.clientWidth - 16) / spanNow()) * zoom;
  function filmTime(): number | null {
    if (showing === 'film') return player.currentTime;
    return showing === 'live' ? liveView.time() : null;
  }
  function drawHead() {
    // Beim Trimmen zeigt der Player das Bild am Rand, der Abspielkopf bleibt als Ziel zum Einrasten stehen
    const ft = trim ? trim.head : filmTime();
    playhead.classList.toggle('hidden', ft === null);
    if (ft !== null) playhead.style.left = `${ft * pps()}px`;
    const end = showing === 'film' && Number.isFinite(player.duration) ? player.duration : geo.total;
    timeEl.innerHTML = '';
    timeEl.append(clock(ft ?? 0), h('span', { class: 'cut-time-total' }, ` / ${clock(end)}`));
    playBtn.textContent = (showing === 'film' ? player.paused : !liveView.playing()) ? '▶' : '❚❚';
  }
  function step(d: number) {
    if (showing === 'film') {
      player.pause();
      player.currentTime = Math.max(0, player.currentTime + d);
      return;
    }
    if (!st.shots.length) return;
    enterLive();
    liveView.pause();
    liveView.seek(liveView.time() + d);
  }
  function seekEdge(toEnd: boolean) {
    if (showing === 'film') {
      player.currentTime = toEnd && Number.isFinite(player.duration) ? player.duration : 0;
      return;
    }
    if (!st.shots.length) return;
    enterLive();
    liveView.seek(toEnd ? geo.total : 0);
  }
  /** Klick in den Zeitstrahl: im fertigen Film dorthin, sonst live an diese Stelle; der Shot dort wird gewählt. */
  function seekFilm(x: number) {
    const tt = Math.max(0, x / pps());
    if (showing === 'film') {
      player.currentTime = tt;
      return;
    }
    if (!st.shots.length) return;
    enterLive();
    liveView.seek(tt);
    const loc = cutLocate(geo.starts.slice(0, st.shots.length), geo.lens, tt);
    // Bedienfeld nur bei einem anderen Shot neu bauen, beim Ziehen ruckelte das; der offene Reiter bleibt wie in Premiere (→ plan_abnahme_nacharbeit T-04)
    if (loc && !(sel?.kind === 'shot' && sel.i === loc.i)) {
      sel = { kind: 'shot', i: loc.i };
      drawInspector();
      drawStrip();
    }
  }
  // Von der Bildspur aus messen: Lineal, Spuren und Abspielkopf beginnen dort, nicht am Rand der Fläche
  const xIn = (e: MouseEvent) => e.clientX - strip.getBoundingClientRect().left;
  /** Ziehen an Lineal oder Abspielkopf: Zeiger festhalten, damit ringsum nichts markiert wird. */
  let scrubbing = false;
  for (const el of [ruler, playhead]) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      scrubbing = true;
      if (showing === 'film') player.pause();
      else liveView.pause();
      el.setPointerCapture(e.pointerId);
      seekFilm(xIn(e));
    });
    el.addEventListener('pointermove', (e) => { if (scrubbing) seekFilm(xIn(e)); });
    el.addEventListener('pointerup', () => { scrubbing = false; });
    el.addEventListener('pointercancel', () => { scrubbing = false; });
  }
  new ResizeObserver(() => { if (scroller.clientWidth) drawStrip(); }).observe(scroller);

  /** Ausschnitt im Player: Ziehen verschiebt das Bild unter dem Fenster, das Mausrad zoomt; gilt für den gewählten Clip. */
  function framed(): { s: Shot; i: number } | null {
    const s = sel?.kind === 'shot' ? st.shots[sel.i] : undefined;
    return s && sel && showing === 'live' && !liveView.playing() ? { s, i: sel.i } : null;
  }
  liveView.el.addEventListener('pointerdown', (e) => {
    const g = framed();
    const z = g && liveView.sizes(g.i);
    if (!g || !z || e.button !== 0) return;
    e.preventDefault();
    const f0 = { ...(frameOf(g.s) ?? FRAME_CENTER) };
    const c = Math.max(z.w / z.sw, z.h / z.sh) * f0.zoom;
    const room = { x: z.sw * c - z.w, y: z.sh * c - z.h };
    const x0 = e.clientX;
    const y0 = e.clientY;
    let first = true;
    liveView.el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      // ein Klick mit Zittern legte sonst einen Ausschnitt an (auto: eingepasst → gefüllt)
      if (first && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
      const clamp = (v: number) => Math.min(1, Math.max(0, v));
      // room < 0: Clip kleiner als die Fläche, dieselbe Formel schiebt ihn dann mit der Maus
      g.s.frame = { ...f0, x: Math.abs(room.x) > 0.5 ? clamp(f0.x - (ev.clientX - x0) / room.x) : f0.x, y: Math.abs(room.y) > 0.5 ? clamp(f0.y - (ev.clientY - y0) / room.y) : f0.y };
      // erst ein Zug, der etwas ändert, wird ein Schritt; sonst landete er im vorigen (→ plan_abnahme_nacharbeit T-02)
      if (save(!first)) first = false;
    };
    const up = () => {
      liveView.el.removeEventListener('pointermove', move);
      liveView.el.removeEventListener('pointerup', up);
      liveView.el.removeEventListener('pointercancel', up);
      drawInspector();
    };
    liveView.el.addEventListener('pointermove', move);
    liveView.el.addEventListener('pointerup', up);
    liveView.el.addEventListener('pointercancel', up);
  });
  liveView.el.addEventListener('wheel', (e) => {
    const g = framed();
    if (!g) return;
    e.preventDefault();
    const f = frameOf(g.s) ?? FRAME_CENTER;
    const zoom = Math.round(Math.min(FRAME_ZOOM_MAX, Math.max(FRAME_ZOOM_MIN, f.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) * 100) / 100;
    if (zoom === f.zoom) return;
    g.s.frame = { ...f, zoom };
    feed(liveView.el, () => save());
    drawInspector();
  }, { passive: false });

  /** onInput darf den Wert begrenzen und zurückgeben; Regler und Anzeige folgen dann dem echten Wert. */
  /** Pegel-Regler in dB, ganz links −∞ (stumm), bis max dB (Vorgabe +6). */
  function dbSlider(label: string, v: number, set: (v: number) => void, max = 6): HTMLElement {
    return slider(label, -41, max, 0.5, Math.min(max, Math.max(-41, toDb(v))), (d) => fmtDb(fromDb(d)), (d) => { set(fromDb(d)); });
  }
  function slider(label: string, min: number, max: number, step: number, value: number, show: (v: number) => string, onInput: (v: number) => number | void): HTMLElement {
    const input = h('input', { type: 'range', min, max, step, value: String(value) });
    const out = h('span', { class: 'slider-val' }, show(value));
    input.addEventListener('input', () => feed(input, () => {
      const v = onInput(Number(input.value)) ?? Number(input.value);
      if (v !== Number(input.value)) input.value = String(v);
      out.textContent = show(v);
    }));
    return h('label', {}, h('span', { class: 'lbl' }, label), h('div', { class: 'row' }, input, out));
  }

  function segs<T extends string | number>(label: string, values: readonly T[], current: T, text: (v: T) => string, onPick: (v: T) => void): HTMLElement {
    const buttons = values.map((v) => h('button', { type: 'button', class: `seg${v === current ? ' on' : ''}`, onclick: () => {
      buttons.forEach((b, k) => b.classList.toggle('on', values[k] === v));
      onPick(v);
    } }, text(v)));
    return h('div', { class: 'field' }, h('span', { class: 'lbl' }, label), h('div', { class: 'segs', style: `--n:${values.length}` }, ...buttons));
  }

  /** Übergangsart als Auswahl, Dauer als Regler (bei hartem Schnitt ausgeblendet). */
  function transFields(j: Trans, label: string): HTMLElement[] {
    const dur = slider(t('cut.duration'), 0.1, 2, 0.1, j.duration, sec, (v) => { j.duration = v; save(); });
    dur.classList.toggle('hidden', j.kind === 'cut');
    const kindSel = h('select', {}, ...KINDS.map((k) => h('option', { value: k, selected: k === j.kind }, t(KIND_KEY[k]))));
    kindSel.addEventListener('change', () => { j.kind = kindSel.value as Kind; dur.classList.toggle('hidden', j.kind === 'cut'); save(); });
    return [h('label', {}, h('span', { class: 'lbl' }, label), kindSel), dur];
  }

  function colorFields(s: Shot): HTMLElement[] {
    return [
      h('span', { class: 'lbl' }, t('cut.clipColor')),
      h('p', { class: 'cut-hint' }, t('cut.clipColorHint')),
      ...CLIP_GRADE_KEYS.map((k) => slider(t(`cut.g.${k}`), -1, 1, 0.05, s.color?.[k] ?? 0, signed, (v) => {
        const c = s.color ?? { ...NEUTRAL_GRADE };
        c[k] = Math.round(v * 100) / 100;
        s.color = gradeActive(c) ? c : null;
        save();
      })),
      ...(s.color ? [h('button', { type: 'button', class: 'button ghost', onclick: () => { s.color = null; save(); drawInspector(); } }, t('cut.clipColorReset'))] : []),
    ];
  }

  function frameFields(s: Shot): HTMLElement[] {
    const f = () => (s.frame ??= { ...(frameOf(s) ?? FRAME_CENTER) });
    const pctOf = (x: number) => `${Math.round(x * 100)} %`;
    return [
      h('span', { class: 'lbl' }, t('cut.frame')),
      h('p', { class: 'cut-hint' }, t('cut.frameHint')),
      slider(t('cut.frameZoom'), FRAME_ZOOM_MIN, FRAME_ZOOM_MAX, 0.01, frameOf(s)?.zoom ?? 1, (v) => `${Math.round(v * 100)} %`, (v) => { f().zoom = v; save(); }),
      // wie „An Framegröße anpassen“ / „Füllen“ in Premiere: ganz sichtbar mit Rand bzw. Fläche ganz gedeckt
      h('div', { class: 'pg-actions' },
        h('button', { type: 'button', class: 'button ghost', onclick: () => {
          const sz = liveView.sizes(st.shots.indexOf(s));
          if (!sz) return void (error.textContent = t('cut.loading'));
          s.frame = { zoom: Math.round(frameFitZoom(sz.sw, sz.sh, sz.w, sz.h) * 1000) / 1000, x: 0.5, y: 0.5 };
          save();
          drawInspector();
        } }, t('cut.frameFit')),
        h('button', { type: 'button', class: 'button ghost', onclick: () => { s.frame = { ...FRAME_CENTER }; save(); drawInspector(); } }, t('cut.frameFill'))),
      slider(t('cut.frameX'), 0, 1, 0.01, frameOf(s)?.x ?? 0.5, pctOf, (v) => { f().x = v; save(); }),
      slider(t('cut.frameY'), 0, 1, 0.01, frameOf(s)?.y ?? 0.5, pctOf, (v) => { f().y = v; save(); }),
      ...(s.frame ? [h('button', { type: 'button', class: 'button ghost', onclick: () => { s.frame = null; save(); drawInspector(); } }, t('cut.frameReset'))] : []),
    ];
  }

  /** Audio-, Text- oder Effekt-Clip wählen: Bedienfeld im Reiter Clip, der Player springt an seinen Anfang. */
  function selectLane(kind: LaneKind, k: number) {
    sel = { kind, i: k };
    const at = kind === 'audio' ? st.audio[k]?.at : kind === 'text' ? st.texts[k]?.at : st.effects[k]?.at;
    if (at !== undefined && st.shots.length) {
      enterLive();
      liveView.pause();
      liveView.seek(at);
    }
    tab = 'clip';
    drawSettings();
    drawInspector();
    drawStrip();
  }
  const removeBtn = (kind: LaneKind, k: number) => h('div', { class: 'pg-actions' },
    h('button', { type: 'button', class: 'button ghost', onclick: () => removeLane(kind, k) }, t('cut.removeLane')));
  function audioFields(a: CutAudio, k: number): HTMLElement[] {
    const l = alen(a);
    const vis = inFilm(a.at, l);
    return [
      h('strong', { class: 'cut-inspect-title' }, `♪ ${a.name}`),
      h('p', { class: 'cut-hint' }, `${t('cut.audioFrom', { a: sec(a.at), b: sec(a.start) })} · ${sec(l)}`),
      dbSlider(t('cut.musicVolume'), a.volume, (v) => { a.volume = v; save(); }),
      slider(t('cut.fadeInClip'), 0, Math.min(10, vis), 0.1, a.fadeIn, sec, (v) => { a.fadeIn = v; save(); }),
      slider(t('cut.fadeOutClip'), 0, Math.min(10, vis), 0.1, a.fadeOut, sec, (v) => { a.fadeOut = v; save(); }),
      h('p', { class: 'cut-hint' }, t('cut.musicHint')),
      removeBtn('audio', k),
    ];
  }
  function textFields(x: CutText, k: number): HTMLElement[] {
    const area = h('textarea', { rows: 3 }, x.text) as HTMLTextAreaElement;
    area.value = x.text;
    area.addEventListener('input', () => feed(area, () => { x.text = area.value.slice(0, 500); save(); }));
    const font = h('select', {}, ...TEXT_FONTS.map((f) => h('option', { value: f, selected: f === x.font, style: `font-family:${f}` }, f)));
    font.addEventListener('change', () => { x.font = font.value as TextFont; save(); });
    const color = (value: string, on: (v: string) => void) => {
      const c = h('input', { type: 'color', value });
      c.addEventListener('input', () => feed(c, () => { on(c.value); save(); }));
      return c;
    };
    const bgOn = h('input', { type: 'checkbox', checked: x.bg !== null });
    bgOn.addEventListener('change', () => { x.bg = bgOn.checked ? (x.style === 'title' ? '#101010' : '#000000') : null; save(); drawInspector(); });
    return [
      h('strong', { class: 'cut-inspect-title' }, t(`cut.style.${x.style}`)),
      h('label', {}, h('span', { class: 'lbl' }, t('cut.textText')), area),
      segs<TextStyle>('', TEXT_STYLES, x.style, (v) => t(`cut.style.${v}`), (v) => {
        // Stil wechseln: Lage, Größe und Fläche der Vorgabe, Text und Zeit bleiben
        const d = TEXT_DEFAULTS[v];
        Object.assign(x, { style: v, size: d.size, y: d.y, align: d.align, bg: d.bg, font: d.font });
        save();
        drawInspector();
      }),
      h('label', {}, h('span', { class: 'lbl' }, t('cut.font')), font),
      slider(t('cut.textSize'), 0.02, 0.3, 0.005, x.size, pct, (v) => { x.size = v; save(); }),
      h('div', { class: 'cut-grid' },
        h('label', {}, h('span', { class: 'lbl' }, t('cut.textColor')), color(x.color, (v) => { x.color = v; })),
        h('label', {}, h('span', { class: 'lbl' }, t(`cut.textBg.${x.style}`)), h('div', { class: 'row' }, bgOn, ...(x.bg ? [color(x.bg, (v) => { x.bg = v; })] : [])))),
      segs<TextAlign>(t('cut.textAlign'), TEXT_ALIGNS, x.align, (v) => t(`cut.align.${v}`), (v) => { x.align = v; save(); }),
      slider(t('cut.textY'), 0, 1, 0.01, x.y, pct, (v) => { x.y = v; save(); }),
      // Ende höchstens am Filmende: dahinter fällt der Text weg (→ plan_abnahme_nacharbeit T-06)
      slider(t('cut.textLen'), 0.2, Math.max(0.2, Math.min(30, geo.total - x.at)), 0.1, x.len, sec, (v) => { x.len = v; save(); }),
      slider(t('cut.fadeInClip'), 0, Math.min(5, x.len), 0.1, x.fadeIn, sec, (v) => { x.fadeIn = v; save(); }),
      slider(t('cut.fadeOutClip'), 0, Math.min(5, x.len), 0.1, x.fadeOut, sec, (v) => { x.fadeOut = v; save(); }),
      removeBtn('text', k),
    ];
  }
  const sec2 = (x: number) => `${x.toLocaleString(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`;
  function fxFields(x: CutEffect, k: number): HTMLElement[] {
    const vis = inFilm(x.at, x.len);
    const kindSel = h('select', {}, ...FX_GROUPS.map(([g, kinds]) => h('optgroup', { label: t(`cut.fxGroup.${g}`) },
      ...kinds.map((kd) => h('option', { value: kd, selected: kd === x.kind }, t(`cut.fx.${kd}`))))));
    // Art wechseln: Zeit, Stärke und Blenden bleiben; der eigene Regler bedeutet je Art etwas anderes
    kindSel.addEventListener('change', () => {
      const kd = kindSel.value as FxKind;
      x.kind = kd;
      x.amount = FX_DEFAULTS[kd].amount;
      save();
      drawInspector();
    });
    const own = t(`cut.fxAmount.${x.kind}`);
    const amount = x.kind === 'flash'
      ? segs(own, ['#ffffff', '#000000'] as const, x.color === '#000000' ? '#000000' : '#ffffff', (c) => t(c === '#000000' ? 'cut.fxBlack' : 'cut.fxWhite'), (c) => { x.color = c; save(); })
      : x.kind === 'blur'
        ? segs(own, [0, 1] as const, x.amount >= 0.5 ? 1 : 0, (v) => t(v ? 'cut.frameY' : 'cut.frameX'), (v) => { x.amount = v; save(); })
      : x.kind === 'flare' || x.kind === 'leak'
        ? segs(own, [0, 0.5, 1] as const, x.amount < 0.25 ? 0 : x.amount < 0.75 ? 0.5 : 1, (v) => t(v === 0 ? 'cut.fxWarm' : v === 1 ? 'cut.fxCool' : 'cut.fxNeutral'), (v) => { x.amount = v; save(); })
        // RGB: Richtung als Winkel wie in fxFrame (0° = Rot nach rechts, 90° nach unten)
        : slider(own, 0, 1, 0.01, x.amount, x.kind === 'rgb' ? (v) => `${Math.round(v * 180)}°` : pct, (v) => { x.amount = v; save(); });
    return [
      h('strong', { class: 'cut-inspect-title' }, `✦ ${t(`cut.fx.${x.kind}`)}`),
      h('p', { class: 'cut-hint' }, `FX ${x.track + 1} · ${t('cut.fxFrom', { a: sec2(x.at) })} · ${sec2(x.len)}`),
      h('label', {}, h('span', { class: 'lbl' }, t('cut.fxKind')), kindSel),
      slider(t('cut.fxStrength'), 0, 1, 0.01, x.strength, pct, (v) => { x.strength = v; save(); }),
      amount,
      slider(t('cut.fadeInClip'), 0, Math.min(10, vis), 0.05, x.fadeIn, sec2, (v) => { x.fadeIn = v; save(); }),
      slider(t('cut.fadeOutClip'), 0, Math.min(10, vis), 0.05, x.fadeOut, sec2, (v) => { x.fadeOut = v; save(); }),
      ...(FX_SEEDED.includes(x.kind) ? [h('div', { class: 'pg-actions' },
        h('button', { type: 'button', class: 'button ghost', title: t('cut.fxRerollTitle', { n: x.seed }), onclick: () => { x.seed = newSeed(); save(); drawInspector(); } }, t('cut.fxReroll')))] : []),
      h('p', { class: 'cut-hint' }, t('cut.fxHint')),
      removeBtn('fx', k),
    ];
  }

  function drawInspector() {
    const lane = sel?.kind === 'audio' ? st.audio[sel.i] : undefined;
    if (lane && sel) return void inspector.replaceChildren(...audioFields(lane, sel.i));
    const tx = sel?.kind === 'text' ? st.texts[sel.i] : undefined;
    if (tx && sel) return void inspector.replaceChildren(...textFields(tx, sel.i));
    const fx = sel?.kind === 'fx' ? st.effects[sel.i] : undefined;
    if (fx && sel) return void inspector.replaceChildren(...fxFields(fx, sel.i));
    const s = sel?.kind === 'shot' ? st.shots[sel.i] : undefined;
    const j = sel?.kind === 'join' ? joinBehind(sel.i) : undefined;
    if (s?.still && isGap(s) && sel) {
      const i = sel.i;
      inspector.replaceChildren(
        h('div', { class: 'cut-inspect-head' }, h('div', {}, h('strong', { class: 'cut-inspect-title' }, t('cut.gap')), h('div', { class: 'cut-hint' }, sec(s.still.seconds)))),
        h('p', { class: 'cut-hint' }, t('cut.gapHint')),
        h('div', { class: 'pg-actions' }, h('button', { type: 'button', class: 'button ghost', onclick: () => remove(i) }, t('cut.gapClose'))));
      return;
    }
    if (s?.still && sel) {
      const still = s.still;
      const i = sel.i;
      const next = st.joins[i];
      inspector.replaceChildren(
        h('div', { class: 'cut-inspect-head' }, h('img', { src: thumbOf(s), alt: '' }),
          h('div', {}, h('strong', { class: 'cut-inspect-title' }, t('cut.still', { n: nr(i) })),
            h('div', { class: 'cut-hint' }, still.at === null ? sec(still.seconds) : t('cut.frozenAt', { t: sec(still.at) })))),
        slider(t('cut.stillSeconds'), STILL_MIN, STILL_MAX, 0.1, still.seconds, sec, (v) => { rippled(i, 'r', () => { still.seconds = Math.round(v * 10) / 10; }); save(); return still.seconds; }),
        segs(t('cut.motion'), STILL_MOTIONS, still.motion, (m) => t(MOTION_KEY[m]), (m) => { still.motion = m; save(); showSrc(i, 0); }),
        h('div', { class: 'cut-sep' }),
        ...frameFields(s),
        h('div', { class: 'cut-sep' }),
        ...colorFields(s),
        h('div', { class: 'cut-sep' }),
        h('div', { class: 'pg-actions' }, h('button', { type: 'button', class: 'button ghost', onclick: () => remove(i) }, t('cut.removeShot'))),
        ...(next ? [h('div', { class: 'cut-sep' }), ...transFields(next, isGap(st.shots[i + 1]) ? t('cut.joinToGap') : t('cut.joinTo', { n: nr(i) + 1 }))] : []),
      );
      return;
    }
    if (s && sel) {
      const n = nr(sel.i);
      if (s.duration === null) return void inspector.replaceChildren(h('p', { class: 'cut-hint' }, t('cut.loading')));
      const d = s.duration;
      const i = sel.i;
      const seek = (x: number) => showSrc(sel?.i ?? 0, x);
      const next = st.joins[i];
      // Länge im Kopf folgt Anfang, Ende und Tempo, ohne das Bedienfeld neu zu bauen (→ plan_abnahme_nacharbeit T-09)
      const lenHint = h('div', { class: 'cut-hint' });
      const showLen = () => { lenHint.textContent = `${sec(len(s) ?? d)} / ${sec(d)}`; };
      showLen();
      inspector.replaceChildren(
        h('div', { class: 'cut-inspect-head' }, h('img', { src: thumbOf(s), alt: '' }),
          h('div', {}, h('strong', { class: 'cut-inspect-title' }, t('cut.shot', { n })), lenHint)),
        // Regler rippeln wie Ziehen mit Alt; rückwärts liegt der Anfang der Quelle rechts im Film (→ plan_abnahme_nacharbeit T-13)
        slider(t('cut.start'), 0, d, 0.04, s.start, sec, (v) => {
          rippled(i, s.reverse ? 'r' : 'l', () => { s.start = Math.max(0, Math.min(v, (s.end ?? d) - 0.1)); });
          seek(s.start);
          save();
          showLen();
          return s.start;
        }),
        slider(t('cut.end'), 0, d, 0.04, s.end ?? d, sec, (v) => {
          rippled(i, s.reverse ? 'l' : 'r', () => { s.end = v >= d - 0.02 ? null : Math.max(v, s.start + 0.1); });
          seek(s.end ?? d);
          save();
          showLen();
          return s.end ?? d;
        }),
        segs(t('cut.speed'), SPEEDS, s.speed, (v) => `${v.toLocaleString(lang)}×`, (v) => { rippled(i, 'r', () => { s.speed = v; }); save(); showLen(); }),
        segs(t('cut.direction'), DIRS, s.reverse ? 'rev' : 'fwd', (v) => t(v === 'rev' ? 'cut.dir.rev' : 'cut.dir.fwd'), (v) => { s.reverse = v === 'rev'; save(); }),
        segs(t('cut.clipSound'), ['on', 'off'] as const, s.mute ? 'off' : 'on', (v) => t(v === 'on' ? 'cut.soundOn' : 'cut.soundOff'), (v) => { s.mute = v === 'off'; save(); drawInspector(); }),
        dbSlider(t('cut.clipVolume'), s.volume, (v) => { s.volume = v; s.mute = false; save(); }),
        slider(t('cut.fadeInClip'), 0, Math.min(10, len(s) ?? 10), 0.1, s.fadeIn ?? 0, sec, (v) => { s.fadeIn = v; save(); }),
        slider(t('cut.fadeOutClip'), 0, Math.min(10, len(s) ?? 10), 0.1, s.fadeOut ?? 0, sec, (v) => { s.fadeOut = v; save(); }),
        h('div', { class: 'cut-sep' }),
        ...frameFields(s),
        h('div', { class: 'cut-sep' }),
        ...colorFields(s),
        h('div', { class: 'cut-sep' }),
        h('div', { class: 'pg-actions' },
          h('button', { type: 'button', class: 'button ghost', onclick: () => {
            // erst der linke Rand im Film, dann der Rest: Text über dem Clip bleibt beim Bild
            rippled(i, 'l', () => { if (s.reverse) s.end = null; else s.start = 0; });
            rippled(i, 'r', () => { s.start = 0; s.end = null; s.speed = 1; s.reverse = false; });
            save();
            select('shot', i);
          } }, t('cut.whole')),
          h('button', { type: 'button', class: 'button ghost', onclick: () => remove(i) }, t('cut.removeShot'))),
        ...(next ? [h('div', { class: 'cut-sep' }), ...transFields(next, isGap(st.shots[i + 1]) ? t('cut.joinToGap') : t('cut.joinTo', { n: n + 1 }))] : []),
      );
      return;
    }
    if (j && sel) {
      inspector.replaceChildren(h('strong', { class: 'cut-inspect-title' }, j === st.endJoin ? t('cut.endJoin') : t('cut.join', { a: sel.i + 1, b: sel.i + 2 })), ...transFields(j, t('cut.kind')));
      return;
    }
    inspector.replaceChildren(h('p', { class: 'cut-hint' }, t(st.shots.length ? 'cut.hintSelect' : 'cut.hintEmpty')));
  }

  /** Übergang hinter Clip k; hinter dem letzten der zur Endkarte. */
  function joinBehind(k: number): Trans | undefined {
    return k >= 0 && k === st.shots.length - 1 && st.endcard ? st.endJoin : st.joins[k];
  }
  /** Blende hinter Clip k und der kürzere der beiden Clips daneben; hinter dem letzten ist die Endkarte der Nachbar. */
  function joinAfter(k: number): { j: Trans; room: number } | null {
    const a = st.shots[k];
    const b = st.shots[k + 1];
    const j = joinBehind(k);
    const la = a ? len(a) : null;
    const lb = b ? len(b) : st.endcardSeconds;
    return j && la !== null && lb !== null ? { j, room: Math.min(la, lb) } : null;
  }
  /** Blende länger als einer der beiden Shots: ffmpeg lehnte ab, darum vorher markieren. */
  function tooLong(i: number): boolean {
    const x = joinAfter(i);
    return !!x && blend(x.j) >= x.room;
  }

  let dragFrom: number | null = null;
  /** Nummer des Clips, Lücken zählen nicht mit. */
  const nr = (i: number) => st.shots.slice(0, i + 1).filter((x) => !isGap(x)).length;
  /** Halbe Blende hinter Clip k: Clips stoßen in der Mitte ihrer Blende aneinander, statt sich zu überdecken. */
  const half = (k: number) => {
    const j = joinBehind(k);
    return j ? blend(j) / 2 : 0;
  };
  const edgeL = (k: number) => (geo.starts[k] ?? 0) + (k > 0 ? half(k - 1) : 0);
  const edgeR = (k: number) => (geo.starts[k] ?? 0) + (k < st.shots.length ? geo.lens[k] ?? 0 : st.endcardSeconds) - half(k);
  const shiftOf = (k: number) => (trim?.edge === 'l' && k >= trim.i ? trim.shift : 0);

  /** Eine Lücke trägt hier ihre leere ID statt gap. */
  const soundKind = (s: Shot) => clipSound({ ...s, gap: isGap(s) });
  /** Clip mit eigenem Ton wie im Server: Lücke, Standbild und rückwärts klingen nicht, J/L reicht über sie hinweg (→ plan_schnitt_ausbau Phase 7). */
  const voiced = (s: Shot | undefined): s is Shot => !!s && soundKind(s) !== 'none';
  /** Stumm (auch Pegel 0) zählt in der Tonrechnung wie ohne Ton, behält aber sein J/L (fitSound lässt es stehen) und bleibt in der Spur bedienbar. */
  const sounding = (s: Shot | undefined): s is Shot => !!s && soundKind(s) === 'on';
  /** Ton aller Shots auf der Filmzeit für die Rechnung in shared (soundPlan, soundRoll); die Endkarte hat keinen. own = auch stumm mitrechnen. */
  function soundShots(own = -1): SoundShot[] {
    const out: SoundShot[] = st.shots.map((s, k) => soundShot({ ...s, gap: isGap(s), ...(k === own ? { mute: false, volume: 1 } : {}) }, geo.starts[k] ?? 0, geo.lens[k] ?? 0, s.duration));
    return geo.end ? [...out, soundShot(null, geo.starts[st.shots.length] ?? 0, st.endcardSeconds)] : out;
  }
  /** Ton des stummen Clips k so, wie er nach dem Einschalten klänge – nur zum Zeichnen. */
  function mutedSound(k: number): ShotSound | null {
    const shots = soundShots(k);
    const fit = fitSoundCuts(shots, geo.total);
    return soundPlan(shots.map((x, n) => (x.cut ? { ...x, cut: { ...x.cut, ...fit[n] } } : x)), geo.total)[k] ?? null;
  }
  /** Spielraum des Tons über das Bild hinaus: Quelle (soundReach), nie vor den Film oder hinter sein Ende. */
  function soundRoom(k: number): SoundReach {
    const s = st.shots[k];
    const r = s?.duration != null ? soundReach(s, s.duration) : { before: 0, after: 0 };
    const at = geo.starts[k] ?? 0;
    return { before: Math.min(r.before, at), after: Math.max(0, Math.min(r.after, geo.total - at - (geo.lens[k] ?? 0))) };
  }
  /** Tonkanten gegen die Bildkante (Mitte der Blende) versetzt, wie die Tonschnitt-Stelle in soundJoins; gerollt treffen sie sich. */
  const sndL = (k: number) => edgeL(k) + (st.shots[k]?.soundStart ?? 0);
  const sndR = (k: number) => edgeR(k) - (st.shots[k]?.soundEnd ?? 0);
  /** Nächster Clip mit Ton ab k in Richtung dir, sonst -1; has = voiced zählt stumme mit. */
  function voicedFrom(k: number, dir: 1 | -1, has = sounding): number {
    for (let j = k + dir; j >= 0 && j < st.shots.length; j += dir) if (has(st.shots[j])) return j;
    return -1;
  }
  /** Gerollter Schnitt hinter Clip k: beide Töne treffen sich an derselben Tonschnitt-Stelle. */
  const rolledAt = (k: number) => sounding(st.shots[k]) && sounding(st.shots[k + 1]) && Math.abs(sndR(k) - sndL(k + 1)) < 0.005;
  /** Rollen am Schnitt hinter Clip k auf Versatz x (soundRoll kappt am Anschlag); die gerollten Kanten zählen dabei nicht mit. */
  function rollAt(k: number, x: number, shots = soundShots()): number {
    const a = st.shots[k] as Shot;
    const b = st.shots[k + 1] as Shot;
    const v = soundRoll({ ...(shots[k] as SoundShot), cut: { ...a, soundEnd: 0 } }, { ...(shots[k + 1] as SoundShot), cut: { ...b, soundStart: 0 } }, x, geo.total);
    a.soundEnd = v ? -v : 0;
    b.soundStart = v;
    return v;
  }
  /** J/L klemmen, wenn Quelle, Film oder Nachbar es nicht mehr hergeben (Kürzen, Tempo, Verschieben, Lücke schließen); dieselbe Regel
   *  rechnet der Server vor dem Mischen (fitSoundCuts), sonst klang ein einseitiges J dort und verschwand hier. */
  function fitSound() {
    // solange eine Länge fehlt, stimmen die Kanten nicht; J/L ginge beim Laden sonst verloren
    if (st.shots.some((s) => !isGap(s) && !s.still && s.duration === null)) return;
    geo = layout();
    fitSoundCuts(soundShots(), geo.total).forEach((c, k) => {
      const s = st.shots[k];
      if (c && s) Object.assign(s, c);
    });
  }
  /** Schnitt hinter Clip k geht auf (Einfügen, Herausnehmen, Einfrieren am Rand): die beim Rollen gekürzte Tonkante gehört zum Partner und
   *  geht zurück, sonst bliebe dort Stille; Bild an Bild heißt gerollt, dass sich beide Versätze aufheben. */
  function openCut(k: number) {
    const a = st.shots[k];
    const b = st.shots[k + 1];
    if (!voiced(a) || !voiced(b) || Math.abs((a.soundEnd ?? 0) + (b.soundStart ?? 0)) >= 0.005) return;
    a.soundEnd = Math.min(0, a.soundEnd ?? 0);
    b.soundStart = Math.min(0, b.soundStart ?? 0);
  }
  /** Verschobener Clip behält sein J/L, der Ton der neuen Nachbarn weicht wie beim Überschreiben in Premiere; den Rest klemmt fitSound. */
  function soundYield(s: Shot) {
    const k = st.shots.indexOf(s);
    if (k < 0 || !sounding(s) || st.shots.some((x) => !isGap(x) && !x.still && x.duration === null)) return;
    geo = layout();
    const p = voicedFrom(k, -1);
    const n = voicedFrom(k, 1);
    const a = st.shots[p];
    const b = st.shots[n];
    if (a && sndR(p) > sndL(k)) a.soundEnd = Math.max(a.soundEnd ?? 0, edgeR(p) - Math.max(sndL(k), sndL(p) + 0.1));
    if (b && sndL(n) < sndR(k)) b.soundStart = Math.max(b.soundStart ?? 0, Math.min(sndR(k), sndR(n) - 0.1) - edgeL(n));
  }

  /** Länge von s am Rand edge um dx ändern, wie gezogen (links positiv = kürzer). */
  function resize(s: Shot, edge: 'l' | 'r', dx: number) {
    // Standbild: die Länge ist frei, kein Ausschnitt einer Quelle
    if (s.still) s.still.seconds = Math.round(Math.min(STILL_MAX, Math.max(STILL_MIN, s.still.seconds + (edge === 'r' ? dx : -dx))) * 100) / 100;
    else Object.assign(s, cutTrim({ ...s, duration: s.duration ?? 0 }, edge, dx));
  }
  /** Kürzen ohne Nachrücken (Rechnung in shared); gibt den neuen Index des Clips. */
  function trimFixed(i: number, edge: 'l' | 'r', dx: number): number {
    const s = st.shots[i] as Shot;
    const orig = structuredClone(s);
    const l0 = len(s) ?? 0;
    return cutTrimKeep(st.shots, st.joins, i, edge, edge === 'r' ? dx : -dx, {
      gap: (x) => (isGap(x) ? x?.still?.seconds ?? 0 : null),
      setGap: (x, sec) => { if (x.still) x.still.seconds = sec; },
      newGap: gapShot,
      blend,
      setBlend: (j, sec) => { if (sec === null) j.kind = 'cut'; else j.duration = sec; },
      newCut: () => ({ kind: 'cut', duration: st.def.duration }),
      grow: (d) => {
        Object.assign(s, structuredClone(orig));
        resize(s, edge, edge === 'r' ? d : -d);
        return (len(s) ?? l0) - l0;
      },
    });
  }
  /** Pegel-Linie quer durch einen Ton-Clip wie in Premiere/Resolve: hoch = lauter, Wert in dB; Strg fein, rastet bei 0 dB ein. */
  function levelLine(v: number, set: (v: number) => void): HTMLElement[] {
    // Lage nach Wurzel: 0 dB liegt bei gut zwei Dritteln, −∞ unten, +6 dB oben
    const f = (x: number) => Math.sqrt(Math.min(2, x) / 2);
    const line = h('span', { class: 'cut-level', title: t('cut.levelGrip'), style: `top:${(1 - f(v)) * 100}%` });
    // Wert mittig im Clip, nicht an der Linie: dort würde er oben abgeschnitten
    const val = h('span', { class: 'cut-level-val' }, fmtDb(v));
    line.addEventListener('click', (e) => e.stopPropagation());
    line.addEventListener('pointerdown', (e) => {
      const box = line.parentElement;
      const hgt = box?.clientHeight || 80;
      const f0 = f(v);
      pull(e, (_dx, dy, ev) => {
        const g = Math.min(1, Math.max(0, f0 - (dy / hgt) * (ev.ctrlKey ? 0.2 : 1)));
        let d = toDb(2 * g * g);
        // Rastband 3 px um 0 dB; in dB gemessen war es nur ±1 px (→ plan_abnahme_nacharbeit T-10)
        if (!ev.ctrlKey && Math.abs(g - f(1)) * hgt < 3) d = 0;
        set(d === -Infinity || d < -40 ? 0 : fromDb(Math.round(d * 10) / 10));
      });
    });
    return [line, val];
  }
  /** Ziehen an einem Griff: fn bekommt dx in Sekunden und dy in Pixeln; ein Zug ist ein Schritt im Verlauf. */
  function pull(e: PointerEvent, fn: (dx: number, dy: number, ev: PointerEvent) => void, end?: () => void) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const p = pps();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const head = filmTime();
    let first = true;
    const move = (ev: PointerEvent) => {
      fn((ev.clientX - x0) / p, ev.clientY - y0, ev);
      if (save(!first)) first = false;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      // der Player zeigte das Bild am Griff, der Abspielkopf bleibt wie in Premiere stehen (→ plan_abnahme_nacharbeit T-05)
      if (head !== null && showing === 'live' && Math.abs(liveView.time() - head) > 0.001) liveView.seek(head);
      end?.();
      drawInspector();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  /** Tonkante ziehen (→ plan_schnitt_ausbau Phase 7): treffen sich die Töne zweier Clips am Schnitt, rollt die Tonschnitt-Stelle (J/L);
   *  mit Alt, an Lücke, Standbild oder Filmrand nur dieser Clip, nie in den Ton des Nachbarn. x0 = gezeichnete Lage der Kante. */
  function soundDrag(e: PointerEvent, i: number, side: 'l' | 'r', x0: number) {
    const s = st.shots[i];
    if (!voiced(s) || s.duration === null) return;
    const k = side === 'r' ? i : i - 1;
    const roll = !e.altKey && rolledAt(k);
    const shots = soundShots();
    const l = geo.lens[i] ?? 0;
    const room = soundRoom(i);
    // stumm ist die Kante gezeichnet, wie sie eingeschaltet läge (mutedSound): dort beginnt auch der Zug
    const own = (sounding(s) ? null : fitSoundCuts(soundShots(i), geo.total)[i]) ?? s;
    const ss0 = own.soundStart ?? 0;
    const se0 = own.soundEnd ?? 0;
    const x1 = (st.shots[k + 1] as Shot | undefined)?.soundStart ?? 0;
    // allein bis an den Ton des nächsten Clips mit Ton; überlappt er schon (Blende), nur zurück
    const nb = voicedFrom(i, side === 'r' ? 1 : -1);
    const fence = nb < 0 ? -Infinity : side === 'r' ? Math.min(se0, edgeR(i) - sndL(nb)) : Math.min(ss0, sndR(nb) - edgeL(i));
    // Einrasten an Bildschnitten, Filmrand und Abspielkopf von vor dem Ziehen; Versatz 0 = zurück auf den Bildschnitt
    const head = filmTime();
    const marks = [0, geo.total, ...st.shots.flatMap((_, j) => [edgeL(j), edgeR(j)]), ...(head === null ? [] : [head])];
    const zero = roll ? -x1 : side === 'r' ? se0 : -ss0;
    const r2 = (x: number) => Math.round(x * 100) / 100;
    if (!(sel?.kind === 'shot' && sel.i === i)) {
      sel = { kind: 'shot', i };
      drawInspector();
    }
    pull(e, (dx, _dy, ev) => {
      const p = pps();
      let d = dx;
      snapAt = null;
      if (!ev.ctrlKey) {
        let best = 8 / p;
        for (const [to, line] of [[zero, side === 'r' ? edgeR(i) : edgeL(i)], ...marks.map((m) => [m - x0, m])] as [number, number][]) {
          if (Math.abs(dx - to) < best) {
            best = Math.abs(dx - to);
            d = to;
            snapAt = line;
          }
        }
      }
      let moved: number;
      if (roll) moved = rollAt(k, r2(x1 + d), shots) - x1;
      else if (side === 'r') {
        const se = Math.max(fence, r2(se0 - d));
        const fit = l - soundWindow(l, { ...s, soundStart: ss0, soundEnd: se }, room).b;
        // ungekappt den runden Wert, nicht len − b mit Rundungsrest
        s.soundEnd = Math.abs(fit - se) < 1e-6 ? se : fit;
        moved = se0 - s.soundEnd;
      } else {
        const want = Math.min(Math.max(fence, r2(ss0 + d)), l - se0 - 0.1);
        s.soundStart = soundWindow(l, { ...s, soundEnd: se0, soundStart: want }, room).a;
        moved = s.soundStart - ss0;
      }
      // am Anschlag bleibt die Kante stehen, die Hilfslinie nur, wo sie wirklich liegt
      if (snapAt !== null && Math.abs(x0 + moved - snapAt) > 0.006) snapAt = null;
      enterLive();
      liveView.pause();
      liveView.seek(Math.min(Math.max(0, x0 + moved), Math.max(0, geo.total - 0.01)));
    }, () => {
      snapAt = null;
      drawStrip();
    });
  }
  /** Ton, Text und Effekte ab from um d verschieben (Ripple); nie vor floor: was im weggekürzten Stück begann, bleibt am Schnitt. */
  function shiftLanes(from: number, d: number, floor = 0) {
    for (const x of [...st.audio, ...st.texts, ...st.effects]) if (x.at >= from - 0.001) x.at = Math.max(floor, Math.round((x.at + d) * 1000) / 1000);
    // Effekt-Clips einer Spur überlappen nie: was nun auf einem stehengebliebenen läge, rückt dahinter (Reihenfolge bleibt)
    for (const tr of [0, 1]) {
      let end = 0;
      for (const x of st.effects.filter((o) => o.track === tr).sort((a, b) => a.at - b.at)) {
        if (x.at < end - 0.001) x.at = Math.round(end * 1000) / 1000;
        end = x.at + x.len;
      }
    }
  }
  /** Wo der Film hinter Clip i weitergeht: Anfang des Nachfolgers (auch der Endkarte), sonst sein Ende. */
  const nextAt = (i: number) => geo.starts[i + 1] ?? (geo.starts[i] ?? 0) + (geo.lens[i] ?? 0);
  /** Blende hinter Clip k, die länger als ein Nachbar ist, kappen wie der Regler rastet; sonst lehnt der Server ab (→ plan_abnahme_nacharbeit T-12). */
  function fitJoin(k: number) {
    // am letzten Clip die Blende zur Endkarte, sonst färbt endBad sie rot
    const x = joinAfter(k);
    if (!x || blend(x.j) < x.room) return;
    const cap = Math.floor((x.room - 0.05) * 10) / 10;
    if (cap >= 0.1) x.j.duration = cap;
    else x.j.kind = 'cut';
  }
  /** Blenden an Clip i nach dem Nachrücken kappen. */
  function fitBlends(i: number) {
    fitJoin(i - 1);
    fitJoin(i);
  }
  /** Clip i ändern und nachrücken wie Ziehen mit Alt: Blenden kappen, Ton und Text ab dem alten Rand edge mitnehmen (→ plan_abnahme_nacharbeit T-11, T-13). */
  function rippled(i: number, edge: 'l' | 'r', change: () => void) {
    geo = layout();
    const from = edge === 'l' ? edgeL(i) : edgeR(i);
    const next0 = nextAt(i);
    change();
    fitBlends(i);
    geo = layout();
    shiftLanes(from, nextAt(i) - next0, edge === 'l' ? from : 0);
  }
  /** Teilstücke first … last eines geteilten Clips: zu lange äußere Blenden kappen, was dadurch später beginnt, rückt samt Ton und Text nach. */
  function fitParts(first: number, last: number) {
    rippled(first, 'l', () => {});
    rippled(last, 'r', () => {});
  }

  /** Rand ziehen: ohne Alt bleibt alles andere stehen (Lücke), mit Alt rückt der Rest samt Ton und Text nach. */
  function startTrim(e: PointerEvent, i: number, edge: 'l' | 'r') {
    const s0 = st.shots[i];
    if (e.button !== 0 || !s0 || isGap(s0) || (s0.duration === null && !s0.still)) return;
    e.preventDefault();
    e.stopPropagation();
    const ripple = e.altKey;
    const base = { shots: structuredClone(st.shots), joins: structuredClone(st.joins), endJoin: { ...st.endJoin } };
    const p = pps();
    const x0 = e.clientX;
    const at0 = edge === 'l' ? edgeL(i) : edgeR(i);
    const next0 = nextAt(i);
    const head = filmTime();
    // Ziele, die beim Ziehen still stehen: ohne Ripple alle anderen, mit Ripple links alles (der Rest wartet), rechts nur was davor liegt
    const fixed = st.shots.map((_, k) => k).filter((k) => k !== i && !(ripple && edge === 'r' && k > i));
    const targets = [0, ...(head === null ? [] : [head]), ...fixed.flatMap((k) => [edgeL(k), edgeR(k)])];
    trim = { i, edge, len0: geo.lens[i] ?? 0, shift: 0, head, snap: null };
    if (!(sel?.kind === 'shot' && sel.i === i)) {
      sel = { kind: 'shot', i };
      if (tab !== 'clip') {
        tab = 'clip';
        drawSettings();
      }
      drawInspector();
    }
    document.body.classList.add('cut-trimming');
    let first = true;
    const move = (ev: PointerEvent) => {
      if (!trim) return;
      let dx = (ev.clientX - x0) / p;
      let snap: number | null = null;
      if (!ev.ctrlKey) {
        for (const at of targets) {
          if (Math.abs(at0 + dx - at) <= 8 / p && (snap === null || Math.abs(at0 + dx - at) < Math.abs(at0 + dx - snap))) snap = at;
        }
        if (snap !== null) dx = snap - at0;
      }
      // jedes Mal vom Ausgangsstand: Lücken entstehen und vergehen beim Hin- und Herziehen
      st.shots = structuredClone(base.shots);
      st.joins = structuredClone(base.joins);
      st.endJoin = { ...base.endJoin };
      // eine während des Ziehens nachgeladene Länge fehlt im Ausgangsstand und ginge sonst wieder verloren
      for (const x of st.shots) if (!x.still) x.duration = known.get(x.id) ?? x.duration;
      let k = i;
      if (ripple) {
        resize(st.shots[i] as Shot, edge, dx);
        fitBlends(i);
      } else {
        k = trimFixed(i, edge, dx);
        // die Endkarte hängt am letzten Clip und rückt ohnehin mit: nur ihre Blende kappen, sonst bewegte sich der Clip
        if (k === st.shots.length - 1) fitJoin(k);
      }
      const s = st.shots[k] as Shot;
      const l = len(s) ?? trim.len0;
      trim.i = k;
      sel = { kind: 'shot', i: k };
      trim.shift = ripple && edge === 'l' ? trim.len0 - l : 0;
      trim.snap = snap;
      if (save(!first)) first = false;
      showSrc(k, srcAt(s, edge === 'l' ? 0 : l));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('cut-trimming');
      if (trim && ripple && !first) {
        // was ab dem gezogenen Rand lag, rückt mit (links auch über dem Clip): Ton und Text bleiben beim Bild (→ plan_abnahme_nacharbeit T-11)
        const d = nextAt(trim.i) - next0;
        if (Math.abs(d) > 0.001) {
          shiftLanes(at0, d, edge === 'l' ? at0 : 0);
          save(true);
        }
      }
      trim = null;
      // zurück zur Kopfzeit von vor dem Ziehen (→ plan_abnahme_nacharbeit T-05)
      if (head !== null && showing === 'live') liveView.seek(head);
      drawInspector();
      drawStrip();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  function grip(i: number, edge: 'l' | 'r'): HTMLElement {
    const g = h('span', { class: `cut-trim ${edge}`, title: t('cut.trim') });
    g.addEventListener('click', (e) => e.stopPropagation());
    g.addEventListener('pointerdown', (e) => startTrim(e, i, edge));
    return g;
  }
  /** Am Abspielkopf teilen: zwei Shots aus derselben Quelle, harter Schnitt dazwischen. */
  function split() {
    const ft = showing === 'live' ? liveView.time() : null;
    // Liegt der Abspielkopf im gewählten Shot, gilt dieser; in einer Blende fände cutLocate sonst den späteren
    const k = sel?.kind === 'shot' ? sel.i : -1;
    const inSel = ft !== null && k >= 0 && ft >= (geo.starts[k] ?? 0) && ft <= (geo.starts[k] ?? 0) + (geo.lens[k] ?? 0);
    const loc = ft === null ? null : inSel ? { i: k, local: ft - (geo.starts[k] ?? 0) } : cutLocate(geo.starts.slice(0, st.shots.length), geo.lens, ft);
    const s = loc ? st.shots[loc.i] : undefined;
    if (!loc || !s || isGap(s) || (s.duration === null && !s.still)) return void (error.textContent = t('cut.splitNoHead'));
    if (s.still) {
      const a = Math.round(loc.local * 10) / 10;
      const b = Math.round((s.still.seconds - a) * 10) / 10;
      if (a < STILL_MIN || b < STILL_MIN) return void (error.textContent = t('cut.splitTooShort'));
      error.textContent = '';
      st.shots.splice(loc.i, 1, { ...s, still: { ...s.still, seconds: a } }, { ...s, still: { ...s.still, seconds: b }, color: s.color && { ...s.color }, frame: s.frame && { ...s.frame } });
      st.joins.splice(loc.i, 0, { kind: 'cut', duration: st.def.duration });
      fitParts(loc.i, loc.i + 1);
      save();
      return select('shot', loc.i + 1, 0);
    }
    if (s.duration === null) return;
    const parts = cutSplit({ ...s, duration: s.duration }, loc.local);
    if (!parts) return void (error.textContent = t('cut.splitTooShort'));
    error.textContent = '';
    const [a, b] = parts;
    const [head, tail] = splitSound(s, loc.local);
    const second: Shot = { ...s, ...b, ...tail, color: s.color && { ...s.color }, frame: s.frame && { ...s.frame } };
    st.shots.splice(loc.i, 1, { ...s, ...a, ...head }, second);
    st.joins.splice(loc.i, 0, { kind: 'cut', duration: st.def.duration });
    fitParts(loc.i, loc.i + 1);
    save();
    select('shot', loc.i + 1, srcAt(second, 0));
  }
  /** Ton der beiden Teile beim Teilen an Sekunde cutAt: J/L bleibt an den äußeren Kanten, innen Versatz 0. Blenden gehen mit dem Teil,
   *  in dem der Ton beginnt bzw. endet; ein Teil ganz ohne Ton wird stumm (soundWindow ließe 0,1 s hörbar). */
  function splitSound(s: Shot, cutAt: number) {
    const from = s.soundStart ?? 0;
    const l = len(s) ?? 0;
    const to = l - (s.soundEnd ?? 0);
    return [
      { soundStart: Math.min(from, cutAt), soundEnd: Math.max(0, cutAt - to), fadeIn: from < cutAt ? s.fadeIn ?? 0 : 0, fadeOut: to <= cutAt ? s.fadeOut ?? 0 : 0, mute: s.mute === true || from >= cutAt },
      { soundStart: Math.max(0, from - cutAt), soundEnd: Math.min(s.soundEnd ?? 0, l - cutAt), fadeIn: from >= cutAt ? s.fadeIn ?? 0 : 0, fadeOut: to > cutAt ? s.fadeOut ?? 0 : 0, mute: s.mute === true || to <= cutAt },
    ] as const;
  }

  /** Bild am Abspielkopf einfrieren: der Shot wird dort geteilt, dazwischen steht der Frame als Standbild (harte Schnitte). */
  function freeze() {
    const ft = showing === 'live' ? liveView.time() : null;
    const k = sel?.kind === 'shot' ? sel.i : -1;
    const inSel = ft !== null && k >= 0 && ft >= (geo.starts[k] ?? 0) && ft <= (geo.starts[k] ?? 0) + (geo.lens[k] ?? 0);
    const loc = ft === null ? null : inSel ? { i: k, local: ft - (geo.starts[k] ?? 0) } : cutLocate(geo.starts.slice(0, st.shots.length), geo.lens, ft);
    const s = loc ? st.shots[loc.i] : undefined;
    // ein eingefrorener Frame trägt die Dauer seines Videos, darum am Standbild selbst prüfen
    if (!loc || !s || isGap(s) || s.still || s.duration === null) return void (error.textContent = s?.still ? t('cut.freezeStill') : t('cut.splitNoHead'));
    error.textContent = '';
    // knapp vor dem Ende: das letzte Bild, nicht schon das hinter dem Clip
    const at = Math.round(Math.min(srcAt(s, Math.min(loc.local, Math.max(0, (len(s) ?? 0) - FRAME))), s.duration - FRAME) * 1000) / 1000;
    const hold: Shot = { ...s, still: { seconds: 2, motion: 'none', at: Math.max(0, at) }, color: s.color && { ...s.color }, frame: s.frame && { ...s.frame } };
    const hard = (): Trans => ({ kind: 'cut', duration: st.def.duration });
    const parts = cutSplit({ ...s, duration: s.duration }, loc.local);
    // Ton und Text ab dem Einfügepunkt rücken mit wie beim Ripple an einem Schnitt, Überspannendes bleibt stehen (Premiere)
    const next0 = nextAt(loc.i);
    let pos: number;
    let from: number;
    if (parts) {
      const [a, b] = parts;
      // innen ohne J/L: der Ton liefe sonst unter das Standbild und doppelt
      const [hs, ts] = splitSound(s, loc.local);
      from = (geo.starts[loc.i] ?? 0) + loc.local;
      st.shots.splice(loc.i, 1, { ...s, ...a, ...hs }, hold, { ...s, ...b, ...ts, color: s.color && { ...s.color }, frame: s.frame && { ...s.frame } });
      st.joins.splice(loc.i, 0, hard(), hard());
      pos = loc.i + 1;
    } else {
      // am Rand des Shots: davor bzw. dahinter einfügen
      pos = loc.local < (len(s) ?? 0) / 2 ? loc.i : loc.i + 1;
      from = pos === loc.i ? edgeL(loc.i) : edgeR(loc.i);
      openCut(pos - 1);
      st.shots.splice(pos, 0, hold);
      // harter Schnitt zwischen Shot und Standbild; der alte Übergang bleibt zum Nachbarn
      st.joins.splice(loc.i, 0, hard());
    }
    // am Rand liegt der alte Übergang jetzt am 2-s-Standbild
    fitBlends(pos);
    geo = layout();
    shiftLanes(from, nextAt(loc.i + (parts ? 2 : 1)) - next0);
    if (parts) fitParts(loc.i, loc.i + 2);
    save();
    select('shot', pos, 0);
  }

  /** Wo das Gewählte nach Rückgängig liegt; kam eins dazu oder fiel eins weg, ist es nicht mehr sicher: null, sonst träfe Entf den Falschen. */
  function sameItem(old: State, now: State, { kind, i }: { kind: 'shot' | 'join' | LaneKind; i: number }): number | null {
    // der Übergang zur Endkarte liegt hinter dem letzten Clip
    const list = (x: State): unknown[] => ({ shot: x.shots, join: x.endcard && x.shots.length ? [...x.joins, x.endJoin] : x.joins, audio: x.audio, text: x.texts, fx: x.effects })[kind];
    const [a, b] = [list(old), list(now)].map((l) => l.map((x) => JSON.stringify(x))) as [string[], string[]];
    if (a.length !== b.length || i >= a.length) return null;
    if (kind === 'join' || a[i] === b[i]) return i;
    const n = b.indexOf(a[i] as string);
    if (n >= 0) return n;
    return kind !== 'shot' || old.shots[i]?.id === now.shots[i]?.id ? i : null;
  }
  /** Stand aus dem Verlauf; die Dauer der Quellen kommt aus dem Gemerkten statt neu geladen. */
  function restore(snap: string | null) {
    if (snap === null) return;
    // der Verlauf steht schon auf dem Stand, save() sähe keine Änderung
    notify();
    lastCommit = 0;
    const was = JSON.parse(stamp()) as State;
    st = sane(JSON.parse(snap));
    st.shots.forEach((s) => { s.duration = known.get(s.id) ?? null; probe(s); });
    normalize();
    if (sel) {
      const i = sameItem(was, JSON.parse(stamp()) as State, sel);
      sel = i === null ? null : { kind: sel.kind, i };
    }
    save();
    drawSettings();
    drawInspector();
  }

  window.addEventListener('keydown', (e) => {
    if (stage.classList.contains('hidden') || (e.target as HTMLElement | null)?.closest('input:not([type=range]), textarea, select')) return;
    const k = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    // ein Hinweis gilt der letzten Handlung, die nächste räumt ihn (→ plan_abnahme_nacharbeit T-09)
    if (!['control', 'shift', 'alt', 'meta'].includes(k)) error.textContent = '';
    if (mod && k === 'z') { e.preventDefault(); return restore(e.shiftKey ? hist.redo() : hist.undo()); }
    if (mod && k === 'y') { e.preventDefault(); return restore(hist.redo()); }
    if (k === 's' && !mod && !e.altKey) { e.preventDefault(); if (!splitLane()) split(); }
    if ((k === 'delete' || k === 'backspace') && (sel?.kind === 'audio' || sel?.kind === 'text' || sel?.kind === 'fx')) { e.preventDefault(); removeLane(sel.kind, sel.i); }
    // Entf am Clip wie in Premiere: hinterlässt eine Lücke, an der Lücke schließt sie (→ plan_abnahme_nacharbeit T-01)
    if ((k === 'delete' || k === 'backspace') && sel?.kind === 'shot' && st.shots[sel.i]) { e.preventDefault(); remove(sel.i); }
    if (k === 'f' && !mod && !e.altKey) { e.preventDefault(); freeze(); }
    // Umschalt+E wie „Clip aktivieren“ in Premiere: Ton des gewählten Clips aus/an
    const shot = sel?.kind === 'shot' ? st.shots[sel.i] : undefined;
    if (k === 'e' && e.shiftKey && !mod && shot && !isGap(shot) && !shot.still) { e.preventDefault(); shot.mute = !shot.mute; save(); drawInspector(); }
    // Der Player selbst schaltet mit Leertaste schon um; sonst liefe es doppelt
    if (k === ' ' && !mod && !e.altKey && e.target !== player) { e.preventDefault(); togglePlay(); }
  });
  // --- Freie Spuren: Audio, Text und Effekte (→ plan_schnitt_ausbau Phase 2, 3 und 6) ---
  /** Kanten zum Einrasten: Schnitte der Bildspur, Abspielkopf, die anderen Clips der Spur (ohne den gezogenen); Effekte auch auf Taktspitzen. */
  function laneTargets(kind: LaneKind, skip: number): number[] {
    const own = kind === 'audio' ? st.audio.map((a, k) => (k === skip ? [] : [a.at, a.at + alen(a)]))
      : (kind === 'text' ? st.texts : st.effects).map((x, k) => (k === skip ? [] : [x.at, x.at + x.len]));
    const head = filmTime();
    return [0, ...st.shots.flatMap((_, k) => [edgeL(k), edgeR(k)]), ...(head === null ? [] : [head]), ...own.flat(), ...(kind === 'fx' ? st.audio.flatMap(beats) : [])];
  }
  /** Taktspitzen des Audioclips in Filmzeit. */
  const beats = (a: CutAudio) => (waves.get(a.path)?.onsets ?? []).filter((o) => o >= a.start && o <= a.start + alen(a)).map((o) => a.at + o - a.start);
  /** Ziehen auf einer freien Spur: apply bekommt dx in Sekunden, schon eingerastet; edges = Kanten, die einrasten sollen (Filmzeit beim Start). */
  function laneDrag(e: PointerEvent, kind: LaneKind, k: number, edges: number[], targets: number[], apply: (dx: number, ev: PointerEvent) => void) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const p = pps();
    const x0 = e.clientX;
    const y0 = e.clientY;
    sel = { kind, i: k };
    if (tab !== 'clip') {
      tab = 'clip';
      drawSettings();
    }
    drawInspector();
    let first = true;
    let moved = false;
    let movedX = false;
    const move = (ev: PointerEvent) => {
      let dx = (ev.clientX - x0) / p;
      if (Math.abs(ev.clientX - x0) >= 3) movedX = true;
      // senkrecht nur bei Effekt-Clips (Spur wechseln), und dann ohne Einrasten: die Zeit bleibt
      if (!moved && !movedX && (kind !== 'fx' || Math.abs(ev.clientY - y0) < 3)) return;
      moved = true;
      snapAt = null;
      if (!ev.ctrlKey && movedX) {
        let best = 8 / p;
        for (const at of targets) {
          for (const ed of edges) {
            if (Math.abs(ed + dx - at) < best) {
              best = Math.abs(ed + dx - at);
              snapAt = at;
              dx = at - ed;
            }
          }
        }
      }
      apply(dx, ev);
      if (save(!first)) first = false;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('cut-trimming');
      snapAt = null;
      drawInspector();
      drawStrip();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  let snapAt: number | null = null;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  /** × am Clip erst ab dieser Breite in px: in schmalen Clips bliebe neben ihm nichts zum Greifen (Entf und „Entfernen“ gehen immer). */
  const ROOM_X = 64;
  /** Ein Clip einer freien Spur: Körper verschiebt, Ränder kürzen, extra = weitere Griffe (Blenden). */
  function laneBox(kind: LaneKind, k: number, at: number, length: number, p: number, cls: string, label: string, onBody: (e: PointerEvent) => void,
    onEdge: (e: PointerEvent, edge: 'l' | 'r') => void, ...extra: HTMLElement[]): HTMLElement {
    // in schmalen Clips (Blitz 0,25 s) schmalere Griffe, sonst bliebe nichts zum Verschieben
    const gw = length * p < 36 ? `width:${Math.max(3, Math.floor((Math.max(14, length * p)) / 4))}px` : '';
    const edge = (side: 'l' | 'r') => {
      const g = h('span', { class: `cut-trim ${side}`, title: t('cut.trim'), style: gw });
      g.addEventListener('pointerdown', (e) => {
        // nur bei links: laneDrag bricht sonst ab und nähme die Klasse nie wieder weg
        if (e.button === 0) document.body.classList.add('cut-trimming');
        onEdge(e, side);
      });
      return g;
    };
    const rm = h('button', { type: 'button', class: 'drop-clear', title: t('drop.remove') }, '×');
    rm.addEventListener('pointerdown', (e) => e.stopPropagation());
    rm.addEventListener('click', (e) => { e.stopPropagation(); removeLane(kind, k); });
    const box = h('div', {
      class: `cut-lane ${cls}${sel?.kind === kind && sel.i === k ? ' on' : ''}`, title: label,
      style: `left:${at * p}px;width:${Math.max(14, length * p)}px`,
    }, ...extra, h('span', { class: 'cut-lane-name' }, label), edge('l'), edge('r'), ...(length * p >= ROOM_X ? [rm] : []));
    box.addEventListener('pointerdown', onBody);
    return box;
  }
  function audioClip(a: CutAudio, k: number, p: number): HTMLElement {
    loadWave(a);
    const l = alen(a);
    const vis = inFilm(a.at, l);
    const w = waves.get(a.path);
    const width = Math.max(14, Math.round(l * p));
    // Zeichenfläche gedeckelt und per CSS gestreckt: über ~32k px bleibt ein Canvas leer (langes Lied, starker Zoom)
    const canvas = h('canvas', { class: 'cut-wave', style: `width:${width}px` });
    if (w) drawWave(canvas, w, a.start, a.start + l, 'rgba(140, 190, 255, .75)', Math.min(width, 4096), 52, a.volume);
    const fades = laneFades('audio', k, l, vis, p, a.fadeIn, a.fadeOut, sec, (side, v) => { if (side === 'in') a.fadeIn = v; else a.fadeOut = v; });
    const label = `♪ ${a.name}${a.volume !== 1 ? ` · ${fmtDb(a.volume)}` : ''}`;
    return laneBox('audio', k, a.at, l, p, 'audio', label,
      (e) => {
        const at0 = a.at;
        laneDrag(e, 'audio', k, [at0, at0 + l, ...beats(a)], laneTargets('audio', k), (dx) => { a.at = r3(Math.max(0, at0 + dx)); });
      },
      (e, side) => {
        const from = { at: a.at, start: a.start, end: a.end ?? a.start + l };
        const full = fileLen(a);
        // Rand rastet auch auf die eigenen Taktspitzen ein: so schneidet man auf den Schlag
        const targets = [...laneTargets('audio', k), ...beats(a)];
        laneDrag(e, 'audio', k, [side === 'l' ? from.at : from.at + l], targets, (dx) => {
          if (side === 'l') {
            const d = Math.min(Math.max(dx, -from.start, -from.at), from.end - from.start - 0.1);
            a.start = r3(from.start + d);
            a.at = r3(from.at + d);
          } else {
            const e2 = Math.max(from.start + 0.1, Math.min(full ?? Infinity, from.end + dx));
            a.end = full !== null && e2 >= full - 0.02 ? null : r3(e2);
          }
        });
      },
      canvas, ...fades.ramps, ...pastEnd(vis, l, p), ...levelLine(a.volume, (v) => { a.volume = v; }), ...fades.grips);
  }
  /** Blenden eines Clips der freien Spuren als Rampe, Griffe oben an den Ecken; die Ausblende sitzt am Filmende, wenn der Clip darüber reicht. */
  function laneFades(kind: LaneKind, k: number, l: number, vis: number, p: number, fadeIn: number, fadeOut: number, show: (x: number) => string,
    set: (side: 'in' | 'out', v: number) => void): { ramps: HTMLElement[]; grips: HTMLElement[] } {
    const ramp = (side: 'in' | 'out', d: number) => h('span', { class: `cut-ramp ${side}`, style: `width:${Math.min(vis, d) * p}px${side === 'out' ? `;right:${(l - vis) * p}px` : ''}` });
    const grip = (side: 'in' | 'out') => {
      const f0 = side === 'in' ? fadeIn : fadeOut;
      const fd = Math.min(vis, f0);
      const g = h('span', { class: `cut-fadegrip ${side}`, title: t('cut.fadeGrip'), style: side === 'in' ? `left:${fd * p}px` : `right:${(l - vis + fd) * p}px` },
        ...(fd > 0 ? [h('span', { class: 'cut-fade-len' }, show(fd))] : []));
      g.addEventListener('click', (e) => e.stopPropagation());
      g.addEventListener('pointerdown', (e) => {
        // höchstens 10 s wie Regler, Speicher und Server (parseAudio, parseEffect)
        laneDrag(e, kind, k, [], [], (dx) => set(side, r3(Math.min(10, vis, Math.max(0, f0 + (side === 'in' ? dx : -dx))))));
      });
      return g;
    };
    return { ramps: [ramp('in', fadeIn), ramp('out', fadeOut)], grips: [grip('in'), grip('out')] };
  }
  /** Effekt-Clips einer Spur als [Anfang, Ende], ohne den Clip skip. */
  const fxSpans = (tr: 0 | 1, skip = -1) => st.effects.flatMap((o, k) => (k !== skip && o.track === tr ? [[o.at, o.at + o.len] as const] : []));
  /** Freie Stelle in Spur tr, die at am nächsten liegt (Clip der Länge l, ohne skip): Effekt-Clips einer Spur überlappen nie. */
  function fxPlace(tr: 0 | 1, at: number, l: number, skip: number): number {
    const spans = fxSpans(tr, skip).sort((a, b) => a[0] - b[0]);
    let from = 0;
    let pos = at;
    let best = Infinity;
    for (const [a, b] of [...spans, [Infinity, Infinity] as const]) {
      if (a - from >= l - 0.001) {
        const c = Math.min(Math.max(at, from), a - l);
        if (Math.abs(c - at) < best) {
          best = Math.abs(c - at);
          pos = c;
        }
      }
      from = Math.max(from, b);
    }
    return pos;
  }
  function fxClip(x: CutEffect, k: number, p: number): HTMLElement {
    const vis = inFilm(x.at, x.len);
    const fades = laneFades('fx', k, x.len, vis, p, x.fadeIn, x.fadeOut, sec2, (side, v) => { if (side === 'in') x.fadeIn = Math.min(10, v); else x.fadeOut = Math.min(10, v); });
    // Blendengriffe erst ab 40 px, in kürzeren Clips deckten sie alles zu (Blenden dann im Bedienfeld)
    const grips = x.len * p >= 40 ? fades.grips : [];
    return laneBox('fx', k, x.at, x.len, p, `fx ${x.kind}`, `✦ ${t(`cut.fx.${x.kind}`)}`,
      (e) => {
        const at0 = x.at;
        laneDrag(e, 'fx', k, [at0, at0 + x.len], laneTargets('fx', k), (dx, ev) => {
          // senkrecht über die andere FX-Spur gezogen: der Clip wechselt dorthin
          const over = fxTracks.findIndex((el) => { const r = el.getBoundingClientRect(); return ev.clientY >= r.top && ev.clientY < r.bottom; });
          if (over === 0 || over === 1) x.track = over;
          x.at = r3(fxPlace(x.track, Math.max(0, at0 + dx), x.len, k));
        });
      },
      (e, side) => {
        const from = { at: x.at, len: x.len, start: x.start };
        // Ränder höchstens bis an die Nachbarn in der Spur
        const others = fxSpans(x.track, k);
        const lo = Math.max(0, ...others.filter(([, b]) => b <= from.at + 0.001).map(([, b]) => b));
        const hi = Math.min(from.at + 600, ...others.filter(([a]) => a >= from.at + from.len - 0.001).map(([a]) => a));
        laneDrag(e, 'fx', k, [side === 'l' ? from.at : from.at + from.len], laneTargets('fx', k), (dx) => {
          if (side === 'l') {
            const d = Math.min(Math.max(dx, lo - from.at), from.len - FX_MIN);
            x.at = r3(from.at + d);
            x.len = r3(from.len - d);
            // start wandert mit (der Effekt läuft weiter); über den Anfang hinaus verlängert beginnt er dort neu
            x.start = r3(Math.max(0, from.start + d));
          } else x.len = r3(Math.min(hi - from.at, Math.max(FX_MIN, from.len + dx)));
        });
      }, ...fades.ramps, ...pastEnd(vis, x.len, p), ...grips);
  }
  function textClip(x: CutText, k: number, p: number): HTMLElement {
    return laneBox('text', k, x.at, x.len, p, `text ${x.style}`, `T ${x.text.split('\n')[0] || '…'}`,
      (e) => {
        const at0 = x.at;
        laneDrag(e, 'text', k, [at0, at0 + x.len], laneTargets('text', k), (dx) => { x.at = r3(Math.max(0, at0 + dx)); });
      },
      (e, side) => {
        const from = { at: x.at, len: x.len };
        laneDrag(e, 'text', k, [side === 'l' ? from.at : from.at + from.len], laneTargets('text', k), (dx) => {
          if (side === 'l') {
            const d = Math.min(Math.max(dx, -from.at), from.len - 0.2);
            x.at = r3(from.at + d);
            x.len = r3(from.len - d);
          } else x.len = r3(Math.max(0.2, from.len + dx));
        });
      }, ...pastEnd(inFilm(x.at, x.len), x.len, p));
  }
  function removeLane(kind: LaneKind, k: number) {
    (kind === 'audio' ? st.audio : kind === 'text' ? st.texts : st.effects).splice(k, 1);
    if (sel?.kind === kind) sel = null;
    drawInspector();
    save();
  }
  /** Audio-, Text- oder Effekt-Clip am Abspielkopf teilen; true, wenn das gewählte so einer war. */
  function splitLane(): boolean {
    if (sel?.kind !== 'audio' && sel?.kind !== 'text' && sel?.kind !== 'fx') return false;
    const ft = filmTime();
    const k = sel.i;
    if (sel.kind === 'fx') {
      const x = st.effects[k];
      if (!x || ft === null || ft <= x.at + FX_MIN || ft >= x.at + x.len - FX_MIN) {
        error.textContent = t('cut.splitTooShort');
        return true;
      }
      // Teil 2 läuft ab start + Schnitt weiter: Zufall und Verlauf wie ungeteilt (gleicher Seed)
      const cut = r3(ft - x.at);
      st.effects.splice(k, 1, { ...x, len: cut, fadeOut: 0 }, { ...x, at: r3(x.at + cut), start: r3(x.start + cut), len: r3(x.len - cut), fadeIn: 0 });
    } else if (sel.kind === 'audio') {
      const a = st.audio[k];
      if (!a || ft === null || ft <= a.at + 0.1 || ft >= a.at + alen(a) - 0.1) {
        error.textContent = t('cut.splitTooShort');
        return true;
      }
      const cut = r3(a.start + ft - a.at);
      st.audio.splice(k, 1, { ...a, end: cut, fadeOut: 0 }, { ...a, at: r3(ft), start: cut, fadeIn: 0 });
    } else {
      const x = st.texts[k];
      if (!x || ft === null || ft <= x.at + 0.2 || ft >= x.at + x.len - 0.2) {
        error.textContent = t('cut.splitTooShort');
        return true;
      }
      st.texts.splice(k, 1, { ...x, len: r3(ft - x.at), fadeOut: 0 }, { ...x, at: r3(ft), len: r3(x.at + x.len - ft), fadeIn: 0 });
    }
    error.textContent = '';
    sel = { kind: sel.kind, i: k + 1 };
    save();
    drawInspector();
    return true;
  }
  /** Erste Stelle ab x, an der d Sekunden frei sind, sonst hinter dem letzten Clip: nie über einen vorhandenen (→ plan_abnahme_nacharbeit T-07). */
  function freeAt(x: number, d: number, spans: readonly (readonly [number, number])[] = st.audio.map((o) => [o.at, o.at + alen(o)] as const)): number {
    for (;;) {
      const hit = spans.find(([a, b]) => a < x + d - 0.001 && b > x + 0.001);
      if (!hit) return x;
      x = hit[1];
    }
  }
  /** Effekt mit Vorgabe und neuem Seed ab at, in Spur tr an die erste freie Stelle; ohne Spur FX 1, wenn dort Platz ist, sonst FX 2. */
  function addEffect(kind: FxKind, at: number, tr?: 0 | 1) {
    const d = FX_DEFAULTS[kind];
    const x = r3(Math.max(0, at));
    const track = tr ?? (freeAt(x, d.len, fxSpans(0)) > x + 0.001 && freeAt(x, d.len, fxSpans(1)) <= x + 0.001 ? 1 : 0);
    st.effects.push({ ...d, kind, track, at: r3(freeAt(x, d.len, fxSpans(track))), seed: newSeed() });
    sel = { kind: 'fx', i: st.effects.length - 1 };
    tab = 'clip';
    save();
    drawSettings();
    drawInspector();
  }
  /** Tondateien hochladen und ab at in die Audiospur legen, hintereinander an freie Stellen. */
  function addAudioFiles(files: File[], at: number) {
    const sound = files.filter((f) => /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(f.name));
    addTracks(sound.map((file) => async () => ({ path: (await api.uploadAudio(file)).path, name: file.name })), at);
  }
  /** Musikstück der Galerie als Audioclip, ohne Stelle dort, wo auch Dateien landen (musicAt). */
  const addMusic = (id: string, at = musicAt()) => addTracks([() => api.audioTrack(id)], at);
  /** Am Abspielkopf, sonst hinter dem letzten Audioclip. */
  const musicAt = () => filmTime() ?? Math.max(0, ...st.audio.map((a) => a.at + alen(a)));
  function addTracks(list: (() => Promise<{ path: string; name: string }>)[], at: number) {
    if (!list.length) return;
    const film = hist;
    error.textContent = t('cut.uploading');
    void (async () => {
      let pos = at;
      for (const get of list) {
        const a: CutAudio = { ...(await get()), at: 0, start: 0, end: null, volume: 1, fadeIn: 0, fadeOut: 0 };
        const url = audioUrl(a);
        // die Länge kommt mit der Wellenform: erst dann ist klar, wo die Datei frei liegt
        const w = url ? await wave(url) : null;
        while (pressed) await new Promise<void>((r) => onRelease.push(r));
        // inzwischen ein anderer Schnitt geöffnet
        if (film !== hist) {
          if (error.textContent === t('cut.uploading')) error.textContent = '';
          return;
        }
        if (w) waves.set(a.path, w);
        const d = w?.duration ?? 5;
        a.at = r3(freeAt(pos, d));
        st.audio.push(a);
        sel = { kind: 'audio', i: st.audio.length - 1 };
        pos = a.at + d;
      }
      error.textContent = '';
      save();
      drawInspector();
    })().catch((e: Error) => { error.textContent = e.message; if (film === hist) save(); });
  }
  const carriesMusic = (e: DragEvent) => !!e.dataTransfer?.types.includes(MUSIC_DRAG);
  /** Musik aus der Galerie fällt überall im Schnitt in die Audiospur, auf dem Zeitstrahl an die Stelle des Zeigers. */
  function dropMusic(e: DragEvent): boolean {
    const id = e.dataTransfer?.getData(MUSIC_DRAG);
    if (!id) return false;
    e.preventDefault();
    addMusic(id, timeline.contains(e.target as Node) && xIn(e) >= 0 ? xIn(e) / pps() : undefined);
    return true;
  }
  stage.addEventListener('dragover', (e) => { if (carriesMusic(e)) e.preventDefault(); });
  stage.addEventListener('drop', (e) => { if (!e.defaultPrevented) dropMusic(e); });
  function addText(style: TextStyle) {
    const at = r3(Math.max(0, filmTime() ?? 0));
    st.texts.push({ ...TEXT_DEFAULTS[style], text: t(`cut.textNew.${style}`), style, at });
    sel = { kind: 'text', i: st.texts.length - 1 };
    tab = 'clip';
    save();
    drawSettings();
    drawInspector();
  }
  fxTracks.forEach((el, tr) => {
    el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes(FX_DRAG)) { e.preventDefault(); el.classList.add('over'); } });
    el.addEventListener('dragleave', () => el.classList.remove('over'));
    el.addEventListener('drop', (e) => {
      const kind = e.dataTransfer?.getData(FX_DRAG) as FxKind | undefined;
      el.classList.remove('over');
      if (!kind || !FX_KINDS.includes(kind)) return;
      e.preventDefault();
      addEffect(kind, xIn(e) / pps(), tr === 1 ? 1 : 0);
    });
  });
  musicTrack.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files') || carriesMusic(e)) { e.preventDefault(); musicTrack.classList.add('over'); } });
  musicTrack.addEventListener('dragleave', () => musicTrack.classList.remove('over'));
  musicTrack.addEventListener('drop', (e) => {
    e.preventDefault();
    musicTrack.classList.remove('over');
    if (dropMusic(e)) return;
    addAudioFiles([...(e.dataTransfer?.files ?? [])], Math.max(0, xIn(e) / pps()));
  });

  /** Zeitstrahl: Clips so breit wie lang, Übergänge auf der Schnittkante, Spuren für Logo und Musik. */
  function drawStrip() {
    geo = layout();
    const p = pps();
    lanes.style.width = `${Math.ceil(shown() * p) + 16}px`;
    // Lineal: kleinster Abstand, bei dem zwei Marken mindestens 50 px auseinander liegen
    const every = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((x) => x * p >= 50) ?? 1200;
    const ticks: HTMLElement[] = [];
    for (let x = 0; x <= shown() + 1e-6; x += every) ticks.push(h('span', { style: `left:${x * p}px` }, x ? `${x.toLocaleString(lang)}` : '0 s'));
    ruler.replaceChildren(...ticks);

    const items: HTMLElement[] = [];
    const cards: HTMLElement[] = [];
    /** Vorschaubild in seinem Format wiederholt wie ein Filmstreifen, nicht auf die Clipbreite gestreckt. */
    const frames = (url: string) => h('div', { class: 'cut-frames', style: `background-image:url("${url}")` });
    st.shots.forEach((s, i) => {
      const l = len(s);
      if (isGap(s)) {
        const gapCard = h('div', {
          class: `cut-shot gap${sel?.kind === 'shot' && sel.i === i ? ' on' : ''}`, title: t('cut.gapHint'),
          style: `left:${(edgeL(i) + shiftOf(i)) * p}px;width:${Math.max(6, (edgeR(i) - edgeL(i)) * p)}px`,
        }, h('span', { class: 'cut-len' }, l === null ? '' : sec(l)),
        // × an der Lücke schließt sie: alles dahinter rückt nach, Ton und Text mit
        h('button', { type: 'button', class: 'drop-clear', title: t('cut.gapClose'), onclick: (e: Event) => { e.stopPropagation(); remove(i); } }, '×'));
        gapCard.dataset.i = String(i);
        gapCard.addEventListener('click', () => select('shot', i, 0));
        return void items.push(gapCard);
      }
      const rm = h('button', { type: 'button', class: 'drop-clear', title: t('drop.remove') }, '×');
      rm.addEventListener('click', (e) => { e.stopPropagation(); remove(i); });
      const card = h('div', {
        class: `cut-shot${sel?.kind === 'shot' && sel.i === i ? ' on' : ''}${missing.has(s.id) ? ' gone' : ''}`, draggable: true, title: missing.has(s.id) ? t('cut.gone') : '',
        style: `left:${(edgeL(i) + shiftOf(i)) * p}px;width:${Math.max(18, (edgeR(i) - edgeL(i)) * p)}px`,
      }, frames(thumbOf(s)), grip(i, 'l'), grip(i, 'r'),
      ...(s.color ? [h('span', { class: 'cut-dot', title: t('cut.colorDot') })] : []),
      h('span', { class: 'cut-len' }, `${nr(i)} · `, l === null ? '…' : sec(l), s.speed !== 1 && !s.still ? ` · ${s.speed.toLocaleString(lang)}×` : '', s.reverse && !s.still ? ' · ⟲' : '',
        s.still ? ` · ${s.still.at === null ? '▢' : '❄'}${s.still.motion === 'none' ? '' : ` ${t(MOTION_KEY[s.still.motion])}`}` : ''), ...((edgeR(i) - edgeL(i)) * p >= ROOM_X ? [rm] : []));
      card.dataset.i = String(i);
      // Klick zeigt den Shot an genau dieser Stelle
      card.addEventListener('click', (e) => {
        const local = Math.min(Math.max(0, (xIn(e) / p) - (geo.starts[i] ?? 0)), geo.lens[i] ?? 0);
        select('shot', i, srcAt(s, local));
      });
      card.addEventListener('dragstart', (e) => {
        if (trim) return void e.preventDefault();
        dragFrom = i; e.dataTransfer?.setData('text/plain', String(i)); });
      card.addEventListener('dragend', () => { dragFrom = null; });
      items.push(card);
    });
    // Ton der Clips wie A1 in Premiere: Wellenform, Pegel-Linie in dB, Blendengriffe in beiden oberen Ecken; J/L ragt unter das Nachbarbild
    const plan = soundPlan(soundShots(), geo.total).map((x, k) => x ?? (voiced(st.shots[k]) ? mutedSound(k) : null));
    /** Tonkante auf der Filmzeit: die Tonschnitt-Stelle (Mitte der Tonblende), sonst das Ende des hörbaren Teils. */
    const sndAt = (k: number, side: 'l' | 'r') => {
      const ps = plan[k];
      if (!ps) return side === 'l' ? edgeL(k) : edgeR(k);
      return side === 'l' ? ps.head?.at ?? ps.a : ps.tail?.at ?? ps.b;
    };
    /** J/L-Beschriftungen über den Kästen, sonst schnitte der Kasten sie am Rand ab. */
    const marks: HTMLElement[] = [];
    const sounds = st.shots.flatMap((s, i) => {
      const ps = plan[i];
      if (isGap(s) || s.still) return [];
      if (s.reverse || !ps) {
        const style = `left:${(edgeL(i) + shiftOf(i)) * p}px;width:${Math.max(18, Math.round((edgeR(i) - edgeL(i)) * p))}px`;
        return [h('div', { class: 'cut-csnd', style }, h('span', { class: 'cut-csnd-note' }, t('cut.reverseNoSound')))];
      }
      const at = geo.starts[i] ?? 0;
      const l = geo.lens[i] ?? 0;
      const sL = sndAt(i, 'l');
      const sR = sndAt(i, 'r');
      const pv = voicedFrom(i, -1, voiced);
      const nx = voicedFrom(i, 1, voiced);
      // der Kasten reicht über eigenes Bild und eigenen Ton, nie in den Ton der Nachbarn: an der Tonschnitt-Stelle treffen sie sich
      const L = Math.min(sL, Math.max(edgeL(i), pv < 0 ? -Infinity : sndAt(pv, 'r')));
      const R = Math.max(sR, Math.min(edgeR(i), nx < 0 ? Infinity : sndAt(nx, 'l')));
      const width = Math.max(18, Math.round((R - L) * p));
      const style = `left:${(L + shiftOf(i)) * p}px;width:${width}px`;
      const w = clipWave(s.id);
      const vol = s.mute ? 0 : s.volume;
      const canvas = h('canvas', { class: 'cut-wave' });
      if (w) drawWave(canvas, w, srcAt(s, L - at), srcAt(s, R - at), 'rgba(140, 190, 255, .85)', Math.min(width, 4096), 52, vol);
      const box = h('div', { class: `cut-csnd${sel?.kind === 'shot' && sel.i === i ? ' on' : ''}${sounding(s) ? '' : ' muted'}`, style }, canvas);
      box.addEventListener('click', (e) => {
        const local = Math.min(Math.max(0, (xIn(e) / p) - at), l);
        select('shot', i, srcAt(s, local));
      });
      if (!sounding(s)) box.append(h('span', { class: 'cut-csnd-note' }, t('cut.muted')));
      // hörbarer Teil a–b und Blenden auf der Filmzeit (soundPlan); Filmzeit → Pixel im Kasten
      const sw = { a: ps.a - at, b: ps.b - at, fi: ps.fi, fo: ps.fo };
      const W = width;
      const px = (x: number) => (x - L) * p;
      const inBox = (v: number, size = 0) => Math.min(Math.max(0, v), Math.max(0, W - size));
      const r2 = (x: number) => Math.round(x * 100) / 100;
      const label = (text: string) => h('span', { class: 'cut-fade-len' }, text);
      // J/L (→ plan_schnitt_ausbau Phase 7): Ton vor bzw. hinter dem eigenen Bild abgesetzt, der Versatz steht an der Tonschnitt-Stelle
      const jl = (side: 'l' | 'r') => {
        const over = side === 'l' ? -sw.a : sw.b - l;
        if (over < 0.005) return [];
        const x = side === 'l' ? sL : sR;
        const pic = side === 'l' ? edgeL(i) : edgeR(i);
        marks.push(h('span', { class: `cut-jl ${side === 'l' ? 'j' : 'l'}`, style: `left:${(x + shiftOf(i)) * p}px` }, t(side === 'l' ? 'cut.jCut' : 'cut.lCut', { t: sec(over) })));
        return [h('span', { class: `cut-snd-over ${side}`, style: `left:${px(Math.min(x, pic))}px;width:${Math.abs(pic - x) * p}px` })];
      };
      // Ton-Rand ziehen: am gemeinsamen Schnitt rollt die Tonschnitt-Stelle, sonst bewegt sich nur dieser Ton; das Bild bleibt
      const soundGrip = (side: 'l' | 'r') => {
        const x = side === 'l' ? sL : sR;
        // „Ton ab/bis“ nur bei Stille am eigenen Rand; gerollt nennt J/L den Versatz
        const cut = side === 'l' ? sw.a > 0.005 && !(ps.head && sounding(st.shots[i - 1])) : sw.b < l - 0.005 && !(ps.tail && sounding(st.shots[i + 1]));
        const g = h('span', { class: `cut-trim snd ${side}`, title: t('cut.soundTrim'), style: side === 'l' ? `left:${inBox(px(x), 8)}px` : `left:${inBox(px(x) - 8, 8)}px` },
          ...(cut ? [label(side === 'l' ? t('cut.soundFrom', { t: sec(sw.a) }) : t('cut.soundTo', { t: sec(sw.b) }))] : []));
        g.addEventListener('click', (e) => e.stopPropagation());
        g.addEventListener('pointerdown', (e) => soundDrag(e, i, side, x));
        return g;
      };
      // Blende im hörbaren Teil: Griff oben an ihrem Ende, immer im Kasten; was vor bzw. hinter dem Kasten liegt, ist verdeckt
      const fadeGrip = (side: 'in' | 'out') => {
        const f = side === 'in' ? sw.fi : sw.fo;
        const hidden = side === 'in' ? Math.max(0, L - ps.a) : Math.max(0, ps.b - R);
        const left = side === 'in' ? inBox(px(ps.a + f), 14) : inBox(px(ps.b - f) - 14, 14);
        const g = h('span', { class: `cut-fadegrip ${side}`, title: t('cut.fadeGrip'), style: `left:${left}px` }, ...(f > 0 ? [label(sec(f))] : []));
        g.addEventListener('click', (e) => e.stopPropagation());
        g.addEventListener('pointerdown', (e) => {
          const f0 = Math.max(f, hidden);
          pull(e, (dx) => {
            // höchstens 10 s wie Regler, Speicher und Server
            const v = r2(Math.min(10, sw.b - sw.a, Math.max(0, f0 + (side === 'in' ? dx : -dx))));
            const keep = hidden > 0 && v <= hidden + 0.01 ? 0 : v;
            if (side === 'in') s.fadeIn = keep;
            else s.fadeOut = keep;
          });
        });
        return g;
      };
      box.append(
        ...(sL > L + 0.005 ? [h('span', { class: 'cut-snd-off', style: `left:0;width:${(sL - L) * p}px` })] : []),
        ...(R > sR + 0.005 ? [h('span', { class: 'cut-snd-off', style: `left:${px(sR)}px;width:${(R - sR) * p}px` })] : []),
        ...jl('l'), ...jl('r'),
        h('span', { class: 'cut-ramp in', style: `left:${px(ps.a)}px;width:${sw.fi * p}px` }),
        h('span', { class: 'cut-ramp out', style: `right:auto;left:${px(ps.b - sw.fo)}px;width:${sw.fo * p}px` }),
        ...levelLine(vol, (v) => { s.mute = false; s.volume = v; }),
        soundGrip('l'), soundGrip('r'), fadeGrip('in'), fadeGrip('out'));
      return [box];
    });
    // stumme Clips zuunterst: der Ton eines Nachbarn darf über ihnen liegen
    const low = (b: HTMLElement) => Number(!b.classList.contains('muted'));
    soundTrack.replaceChildren(...sounds.sort((a, b) => low(a) - low(b)), ...marks);
    /** Überlappung zweier Clips als Band (harter Schnitt = Strich), Karte mit Name und Dauer mittig darüber in eigener Zeile. */
    const joinAt = (k: number, j: Trans, bad: boolean, room: number, extra: { cls: string; title: string; on?: boolean; pick?: () => void }) => {
      const from = ((geo.starts[k] ?? 0) + shiftOf(k)) * p;
      const w = blend(j) * p;
      items.push(h('div', { class: `cut-blend${w ? '' : ' hard'}${bad ? ' bad' : ''}`, style: `left:${from}px;width:${w}px` }));
      const text = `${KIND_MARK[j.kind]} ${t(KIND_KEY[j.kind])}${j.kind === 'cut' ? '' : ` ${sec(j.duration)}`}`;
      cards.push(h(extra.pick ? 'button' : 'span', {
        type: 'button', class: `cut-join ${extra.cls}${bad ? ' bad' : ''}${extra.on ? ' on' : ''}`,
        style: `left:${from + w / 2}px;max-width:${Math.max(28, room * p - 4)}px`, title: `${text}${bad ? ` – ${t('cut.tooLong')}` : ''}${extra.title}`,
        ...(extra.pick ? { onclick: extra.pick } : {}),
      }, text));
    };
    st.joins.forEach((j, i) => joinAt(i + 1, j, tooLong(i), Math.min(geo.lens[i] ?? 0, geo.lens[i + 1] ?? 0), { cls: '', title: '', on: sel?.kind === 'join' && sel.i === i, pick: () => select('join', i) }));
    const endBad = tooLong(st.shots.length - 1);
    if (geo.end && st.endcard) {
      const k = st.shots.length;
      items.push(h('div', { class: 'cut-shot fixed', style: `left:${(edgeL(k) + shiftOf(k)) * p}px;width:${Math.max(18, (edgeR(k) - edgeL(k)) * p)}px`, onclick: () => { tab = 'logo'; drawSettings(); } },
        frames(imageUrl(st.endcard, 'thumb')), h('span', { class: 'cut-len' }, `${t('cut.endcard')} · ${sec(st.endcardSeconds)}`)));
      joinAt(k, st.endJoin, endBad, Math.min(geo.lens[k - 1] ?? 0, st.endcardSeconds), { cls: 'fixed', title: ` · ${t('cut.endJoin')}`, on: sel?.kind === 'join' && sel.i === k - 1, pick: () => select('join', k - 1) });
    }
    if (trim) {
      const l = geo.lens[trim.i] ?? 0;
      const d = l - trim.len0;
      const x = trim.edge === 'l' ? edgeL(trim.i) + trim.shift : edgeR(trim.i);
      items.push(h('span', { class: `cut-trimtip ${trim.edge}`, style: `left:${x * p}px` }, `${sec(l)} (${d >= 0 ? '+' : '−'}${sec(Math.abs(d))})`));
    }
    strip.replaceChildren(...(items.length ? items : [h('p', { class: 'cut-empty' }, t('cut.empty'))]));
    joinRow.replaceChildren(...cards);

    const bar = (cls: string, text: string, to: Tab) => h('div', { class: `cut-bar ${cls}`, style: `width:${Math.max(40, geo.total * p)}px`, onclick: () => { tab = to; drawSettings(); } }, text);
    logoTrack.replaceChildren(...(st.logo && st.shots.length ? [bar('logo', `${t('cut.track.logo')} · ${t(CORNER_KEY[st.logoPosition])} · ${pct(st.logoScale)}`, 'logo')] : []));
    musicTrack.replaceChildren(...st.audio.map((a, k) => audioClip(a, k, p)));
    textTrack.replaceChildren(...st.texts.map((x, k) => textClip(x, k, p)));
    fxTracks.forEach((el, tr) => el.replaceChildren(...st.effects.flatMap((x, k) => (x.track === tr ? [fxClip(x, k, p)] : []))));
    const snapped = trim?.snap ?? snapAt;
    snapLine.classList.toggle('hidden', snapped === null);
    if (snapped !== null) snapLine.style.left = `${snapped * p + 8}px`;

    const lengths = st.shots.map(len);
    total.classList.remove('bad');
    total.title = '';
    if (lengths.some((l) => l === null) || !lengths.length) total.textContent = st.shots.length ? '…' : '';
    else {
      const sum = Math.max(0, geo.total);
      total.textContent = t('cut.total', { d: sec(sum) });
      if (st.fadeIn + st.fadeOut > sum) {
        total.classList.add('bad');
        total.title = t('cut.fadesTooLong');
      }
    }
    if (showing === 'live') liveView.refresh();
    drawHead();
  }

  strip.addEventListener('dragover', (e) => { e.preventDefault(); strip.classList.add('over'); });
  strip.addEventListener('dragleave', () => strip.classList.remove('over'));
  strip.addEventListener('drop', (e) => {
    e.preventDefault();
    strip.classList.remove('over');
    if (dropMusic(e)) return void (dragFrom = null);
    // Aus der Galerie zuerst: ein hängengebliebenes dragFrom machte sonst aus dem Hinzufügen ein Umsortieren
    const id = e.dataTransfer?.getData(GEN_DRAG);
    const hit = (e.target as HTMLElement).closest<HTMLElement>('.cut-shot[data-i]');
    // auf eine Lücke gezogen: der Clip füllt sie, statt umzusortieren
    const gapHit = hit?.dataset.i !== undefined && isGap(st.shots[Number(hit.dataset.i)]) ? st.shots[Number(hit.dataset.i)] as Shot : null;
    if (id) {
      dragFrom = null;
      // auf einen Clip gezogen: davor bzw. dahinter einfügen, je nach Hälfte; sonst ans Ende (→ plan_abnahme_nacharbeit T-08)
      const r = hit?.getBoundingClientRect();
      const before = hit && r ? st.shots[Number(hit.dataset.i) + (e.clientX > r.left + r.width / 2 ? 1 : 0)] : undefined;
      if (gapHit) return place(id, gapHit, fillInto);
      if (before) return place(id, before, insert);
      return void api.generation(id).then(add).catch((err: Error) => { error.textContent = err.message; });
    }
    if (dragFrom === null) return;
    const from = st.shots[dragFrom];
    if (gapHit && from && !isGap(from)) {
      if (!fitsGap(from, gapHit)) {
        dragFrom = null;
        return void (error.textContent = t('cut.gapTooShort'));
      }
      lift(dragFrom);
      fillGap(st.shots.indexOf(gapHit), from);
      soundYield(from);
      dragFrom = null;
      sel = null;
      drawInspector();
      return save();
    }
    // Übergänge bleiben an ihrer Stelle im Streifen, nur die Shots wandern
    const to = hit?.dataset.i !== undefined ? Number(hit.dataset.i) : st.shots.length - 1;
    const away = to !== dragFrom;
    if (away) {
      openCut(dragFrom - 1);
      openCut(dragFrom);
    }
    const [moved] = st.shots.splice(dragFrom, 1);
    if (moved) {
      if (away) openCut(to - 1);
      st.shots.splice(to, 0, moved);
      soundYield(moved);
    }
    dragFrom = null;
    sel = null;
    drawInspector();
    save();
  });

  // Bild aus der Galerie: Standbild, 3 s ohne Bewegung
  const newShot = (g: Generation): Shot => ({ id: g.id, duration: null, start: 0, end: null, speed: 1, reverse: false, color: null, still: g.video ? null : { seconds: 3, motion: 'none', at: null }, frame: null, volume: 1 });
  /** Galerie-Eintrag ans Ende. */
  function add(g: Generation) {
    if (g.status !== 'done') return void (error.textContent = t('cut.onlyVideo'));
    if (g.audio) return addMusic(g.id);
    error.textContent = '';
    append(newShot(g));
  }
  function append(s: Shot) {
    if (st.shots.length) st.joins.push({ ...st.def });
    st.shots.push(s);
    probe(s);
    if (showing === null) enterLive();
    save();
    drawInspector();
  }

  /** Neuer Clip mit schon bekannter Länge; lässt sie sich nicht laden, null mit Meldung. */
  async function measuredShot(g: Generation): Promise<Shot | null> {
    if (g.status !== 'done') error.textContent = t('cut.onlyVideo');
    else {
      error.textContent = '';
      const c = newShot(g);
      if (c.still) return c;
      c.duration = await loadDuration(g.id);
      if (c.duration !== null) {
        known.set(g.id, c.duration);
        return c;
      }
      error.textContent = t('cut.onlyVideo');
    }
    return null;
  }
  /** Gedrückte Taste: ein laufender Zug setzt auf seinen Ausgangsstand zurück, was dazwischen eingefügt würde, ginge verloren. */
  let pressed = false;
  let onRelease: (() => void)[] = [];
  const setPressed = (on: boolean) => {
    pressed = on;
    // erst nach den Loslassen-Handlern des Zugs
    if (!on) window.setTimeout(() => { const list = onRelease; onRelease = []; for (const f of list) f(); });
  };
  window.addEventListener('pointerdown', (e) => setPressed(e.button === 0), true);
  for (const ev of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(ev, () => setPressed(false), true);
  /** Einfügungen aus der Galerie in Klick-Reihenfolge, auch wenn eine Länge länger lädt. */
  let placing: Promise<void> = Promise.resolve();
  /** Galerie-Eintrag an die Stelle von target setzen, sobald seine Länge da ist und kein Zug läuft; ist target weg, ans Ende. */
  function place(id: string, target: Shot, put: (c: Shot, k: number) => void) {
    const k0 = st.shots.indexOf(target);
    const film = hist;
    const loading = api.generation(id).then(measuredShot);
    loading.catch(() => {});
    placing = placing.then(async () => {
      const c = await loading;
      while (pressed) await new Promise<void>((r) => onRelease.push(r));
      // inzwischen ein anderer Schnitt geöffnet
      if (!c || film !== hist) return;
      const k = st.shots.indexOf(target);
      // Rückgängig und Kürzen ersetzen die Shots durch Kopien: dann dieselbe Quelle, am nächsten an der alten Stelle
      const same = st.shots.flatMap((x, n) => (x.id === target.id && (!isGap(x) || n === k0 || x.still?.seconds === target.still?.seconds) ? [n] : []));
      const at = k >= 0 ? k : same.sort((a, b) => Math.abs(a - k0) - Math.abs(b - k0))[0];
      if (at === undefined) append(c);
      else put(c, at);
    }).catch((err: Error) => { error.textContent = err.message; });
  }
  /** Clip c vor Shot k; Ton, Text und Effekte ab dort rücken mit wie „Einfügen“ mit Sync-Lock in Premiere. */
  function insert(c: Shot, k: number) {
    const before = st.shots[k] as Shot;
    openCut(k - 1);
    geo = layout();
    const from = edgeL(k);
    const start0 = geo.starts[k] ?? 0;
    // der Übergang davor bleibt beim Vorgänger, zum alten Shot k kommt die Vorgabe
    st.shots.splice(k, 0, c);
    st.joins.splice(k, 0, { ...st.def });
    if (sel && (sel.kind === 'shot' || sel.kind === 'join') && sel.i >= k) sel = { kind: sel.kind, i: sel.i + 1 };
    if (dragFrom !== null && dragFrom >= k) dragFrom++;
    fitBlends(k);
    // auch normalize() kappt Blenden (an Lücken) und verschiebt damit den Rest: vor dem Messen
    normalize();
    geo = layout();
    shiftLanes(from, (geo.starts[st.shots.indexOf(before)] ?? start0) - start0);
    soundYield(c);
    if (showing === null) enterLive();
    save();
    drawInspector();
  }
  /** Clip c aus der Galerie in die Lücke gi. */
  function fillInto(c: Shot, gi: number) {
    const gap = st.shots[gi] as Shot;
    if (!isGap(gap) || !fitsGap(c, gap)) return void (error.textContent = t('cut.gapTooShort'));
    fillGap(gi, c);
    soundYield(c);
    if (showing === null) enterLive();
    save();
    drawInspector();
  }
  /** Clip i herausnehmen: hinterlässt eine Lücke wie in Premiere (am Ende nicht), die Nachbarn verlieren ihre Blende, stehen aber still. */
  function lift(i: number) {
    openCut(i - 1);
    openCut(i);
    const s = st.shots[i];
    const prevJ = st.joins[i - 1];
    const nextJ = st.joins[i];
    // die Nachbarn behalten ihre Blenden und blenden in die Lücke; passt das nicht, harte Schnitte und eine kürzere Lücke
    const l = geo.lens[i] ?? 0;
    const bp = prevJ ? blend(prevJ) : 0;
    const bn = nextJ ? blend(nextJ) : 0;
    if (s && !isGap(s) && nextJ && l > bp + bn + 0.05) st.shots[i] = gapShot(Math.round(l * 1000) / 1000);
    else if (s && !isGap(s) && nextJ && l - bp - bn >= GAP_MIN) {
      st.shots[i] = gapShot(Math.round((l - bp - bn) * 1000) / 1000);
      if (prevJ) prevJ.kind = 'cut';
      nextJ.kind = 'cut';
    } else {
      st.shots.splice(i, 1);
      st.joins.splice(Math.max(0, i - 1), 1);
    }
  }
  /** Lässt sich c auf die Lücke kürzen? Unter der Mindestlänge (Standbild 0,5 s) schöbe er sonst alles Folgende weg von Ton und Text. */
  function fitsGap(c: Shot, gap: Shot): boolean {
    const x = structuredClone(c);
    const room = gap.still?.seconds ?? 0;
    const l = len(x);
    if (l !== null && l > room) resize(x, 'r', room - l);
    const now = len(x);
    return now !== null && now <= room + 0.001;
  }
  /** Clip c in die Lücke gi, ab ihrem Anfang; länger als die Lücke wird er hinten gekürzt, was übrig bleibt, bleibt Lücke. */
  function fillGap(gi: number, c: Shot) {
    const gap = st.shots[gi];
    if (!gap?.still || !isGap(gap)) return;
    const room = gap.still.seconds;
    const l = len(c) ?? UNKNOWN_LEN;
    if (l > room) resize(c, 'r', room - l);
    const rest = room - (len(c) ?? room);
    st.shots[gi] = c;
    if (rest >= GAP_MIN) {
      st.shots.splice(gi + 1, 0, gapShot(Math.round(rest * 1000) / 1000));
      st.joins.splice(gi, 0, { kind: 'cut', duration: st.def.duration });
    }
  }

  function remove(i: number) {
    // Lücke löschen = Ripple: alles dahinter rückt nach, Ton und Text mit
    const gap = st.shots[i];
    if (isGap(gap) && gap?.still) {
      // eine der beiden Blenden bleibt zwischen den Nachbarn (die zum Nachfolger, sonst die vom Vorgänger)
      const j1 = st.joins[i - 1];
      const j2 = st.joins[i];
      const b1 = j1 ? blend(j1) : 0;
      const b2 = j2 ? blend(j2) : 0;
      const keepNext = !j1 || b2 > 0 || b1 === 0;
      // ohne Vorgänger beginnt der Nachfolger danach bei 0, dort gibt es keine Blende
      const kept = !j1 ? 0 : keepNext ? b2 : b1;
      const g = gap.still.seconds;
      shiftLanes((geo.starts[i] ?? 0) + g - b2, (j1 ? b1 : 0) + b2 - kept - g);
      st.shots.splice(i, 1);
      st.joins.splice(keepNext ? Math.max(0, i - 1) : i, 1);
    } else lift(i);
    normalize();
    sel = null;
    drawInspector();
    save();
  }

  function toggle(g: Generation) {
    const last = st.shots.map((s) => s.id).lastIndexOf(g.id);
    if (last >= 0) remove(last);
    else add(g);
  }

  function marks(): Map<string, string> {
    const m = new Map<string, number[]>();
    st.shots.forEach((s, i) => { if (!isGap(s)) m.set(s.id, [...(m.get(s.id) ?? []), nr(i)]); });
    return new Map([...m].map(([id, n]) => [id, n.join(',')]));
  }

  // --- Links: Reiter ---
  const settings = h('div', { class: 'section cut-settings hidden' });
  const musicInput = h('input', { type: 'file', accept: 'audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg', multiple: true, class: 'hidden' });
  // vor der Handlung selbst: deren eigener Hinweis bleibt stehen (→ plan_abnahme_nacharbeit T-09)
  for (const el of [stage, settings]) el.addEventListener('pointerdown', () => { error.textContent = ''; }, true);

  function imageDrop(label: string, value: string | null, onSet: (id: string | null) => void): HTMLElement {
    const box = value
      ? h('div', { class: 'bar-tile' }, h('img', { src: imageUrl(value, 'thumb'), alt: '' }),
        h('button', { type: 'button', class: 'drop-clear', title: t('drop.remove'), onclick: () => onSet(null) }, '×'))
      : h('div', { class: 'drop cut-drop' }, h('div', { class: 'drop-text' }, t('cut.dropImage')));
    box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', (e) => {
      e.preventDefault();
      const id = e.dataTransfer?.getData(GEN_DRAG);
      if (carriesMusic(e)) return void (error.textContent = t('snd.notHere'));
      if (id) onSet(id);
    });
    return h('div', { class: 'field' }, h('span', { class: 'lbl' }, label), box);
  }

  const LOOKS = ['neutral', ...Object.keys(GRADE_LOOKS)] as ('neutral' | GradeLook)[];
  const signed = (x: number) => `${x > 0 ? '+' : ''}${Math.round(x * 100)}`;

  function gradeFields(redraw: () => void): HTMLElement[] {
    const same = (g: Grade) => GRADE_KEYS.every((k) => g[k] === st.grade[k]);
    // Von Hand verstellt: keine Vorlage markiert
    const current = LOOKS.find((l) => same(l === 'neutral' ? NEUTRAL_GRADE : GRADE_LOOKS[l])) ?? '';
    const looks = segs<'neutral' | GradeLook | ''>(t('cut.look'), LOOKS, current, (l) => t(`cut.look.${l || 'neutral'}`), (l) => {
      if (!l) return;
      st.grade = { ...(l === 'neutral' ? NEUTRAL_GRADE : GRADE_LOOKS[l]) };
      redraw();
    });
    return [
      h('p', { class: 'cut-hint' }, t('cut.gradeHint')),
      looks,
      ...GRADE_KEYS.map((k) => slider(t(`cut.g.${k}`), gradeMin(k), 1, 0.05, st.grade[k], signed, (v) => {
        st.grade[k] = Math.round(v * 100) / 100;
        looks.querySelectorAll('.seg.on').forEach((b) => b.classList.remove('on'));
        save();
      })),
      h('button', { type: 'button', class: 'button ghost', onclick: () => { st.grade = { ...NEUTRAL_GRADE }; redraw(); } }, t('cut.gradeReset')),
    ];
  }

  function tabContent(redraw: () => void): HTMLElement[] {
    if (tab === 'clip') return [inspector];
    if (tab === 'film') {
      const fadeSel = (value: number, onPick: (v: number) => void) => {
        const s = h('select', {}, ...FADES.map((f) => h('option', { value: f, selected: f === value }, f ? sec(f) : t('cut.off'))));
        s.addEventListener('change', () => { onPick(Number(s.value)); save(); });
        return s;
      };
      return [
        segs<CutAspect>(t('cut.aspect'), CUT_ASPECTS, st.aspect, (a) => (a === 'auto' ? t('cut.aspect.auto') : a), (a) => { st.aspect = a; save(); drawInspector(); }),
        h('p', { class: 'cut-hint' }, t('cut.aspectHint')),
        h('div', { class: 'cut-sep' }),
        ...transFields(st.def, t('cut.defJoin')),
        h('button', { type: 'button', class: 'button ghost', onclick: () => { st.joins = st.joins.map(() => ({ ...st.def })); st.endJoin = { ...st.def }; save(); drawInspector(); } }, t('cut.applyAll')),
        h('div', { class: 'cut-grid' },
          h('label', {}, h('span', { class: 'lbl' }, t('cut.fadeIn')), fadeSel(st.fadeIn, (v) => { st.fadeIn = v; })),
          h('label', {}, h('span', { class: 'lbl' }, t('cut.fadeOut')), fadeSel(st.fadeOut, (v) => { st.fadeOut = v; }))),
      ];
    }
    if (tab === 'sound') {
      return [
        h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('cut.music')),
          h('button', { type: 'button', class: 'button ghost', onclick: () => musicInput.click() }, t('cut.musicPick')), musicInput),
        ...st.audio.map((a, k) => h('button', { type: 'button', class: 'bar-tile cut-pick', onclick: () => selectLane('audio', k) }, h('span', { class: 'drop-name' }, `♪ ${a.name} · ${sec(a.at)}`))),
        // in dB wie die übrigen Pegel (→ plan_abnahme_nacharbeit T-10); Absenken heißt höchstens 0 dB
        dbSlider(t('cut.shotVolume'), st.shotVolume, (v) => { st.shotVolume = v; save(); }, 0),
        h('p', { class: 'cut-hint' }, t('cut.musicHint')),
      ];
    }
    if (tab === 'text') {
      return [
        h('div', { class: 'pg-actions' }, ...TEXT_STYLES.map((x) => h('button', { type: 'button', class: 'button ghost', onclick: () => addText(x) }, t(`cut.textAdd.${x}`)))),
        ...st.texts.map((x, k) => h('button', { type: 'button', class: 'bar-tile cut-pick', onclick: () => selectLane('text', k) },
          h('span', { class: 'drop-name' }, `${t(`cut.style.${x.style}`)} · ${sec(x.at)} · ${x.text.split('\n')[0]}`))),
        h('p', { class: 'cut-hint' }, t('cut.textHint')),
      ];
    }
    if (tab === 'fx') {
      // Klick legt am Abspielkopf an, Ziehen in FX 1 oder FX 2 an die Stelle unter der Maus
      const item = (kind: FxKind) => {
        const b = h('button', { type: 'button', class: 'button ghost cut-fxitem', draggable: true, title: t('cut.fxAdd'), onclick: () => addEffect(kind, filmTime() ?? 0) }, `✦ ${t(`cut.fx.${kind}`)}`);
        b.addEventListener('dragstart', (e) => { e.dataTransfer?.setData(FX_DRAG, kind); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'; });
        return b;
      };
      return [
        ...FX_GROUPS.map(([g, kinds]) => h('div', { class: 'field' }, h('span', { class: 'lbl' }, t(`cut.fxGroup.${g}`)), h('div', { class: 'cut-fxlist' }, ...kinds.map(item)))),
        h('p', { class: 'cut-hint' }, t('cut.fxListHint')),
        ...st.effects.map((x, k) => [x, k] as const).sort(([a], [b]) => a.track - b.track || a.at - b.at).map(([x, k]) => h('button', { type: 'button', class: 'bar-tile cut-pick', onclick: () => selectLane('fx', k) },
          h('span', { class: 'drop-name' }, `FX ${x.track + 1} · ${sec(x.at)} · ${t(`cut.fx.${x.kind}`)}`))),
      ];
    }
    if (tab === 'logo') {
      const posSel = h('select', {}, ...CORNERS.map((c) => h('option', { value: c, selected: c === st.logoPosition }, t(CORNER_KEY[c]))));
      posSel.addEventListener('change', () => { st.logoPosition = posSel.value as Corner; save(); });
      return [
        imageDrop(t('cut.logo'), st.logo, (id) => { st.logo = id; redraw(); }),
        ...(st.logo ? [h('label', {}, h('span', { class: 'lbl' }, t('cut.logoPos')), posSel),
          slider(t('cut.logoSize'), 0.05, 0.3, 0.01, st.logoScale, pct, (v) => { st.logoScale = v; save(); })] : []),
        h('div', { class: 'cut-sep' }),
        imageDrop(t('cut.endcard'), st.endcard, (id) => { st.endcard = id; redraw(); }),
        ...(st.endcard ? [slider(t('cut.endcardSeconds'), 1, 5, 0.5, st.endcardSeconds, sec, (v) => { st.endcardSeconds = v; save(); })] : []),
      ];
    }
    return gradeFields(redraw);
  }

  function drawSettings() {
    const redraw = () => { save(); drawSettings(); };
    settings.replaceChildren(
      h('div', { class: 'cut-tabs', role: 'tablist' }, ...TABS.map((k) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': k === tab ? 'true' : 'false', class: `cut-tab${k === tab ? ' on' : ''}`, onclick: () => { tab = k; drawSettings(); },
      }, t(TAB_KEY[k])))),
      ...tabContent(redraw),
      h('div', { class: 'cut-foot' }, segs(t('cut.format'), ['mp4', 'webm'] as const, st.format, (f) => f.toUpperCase(), (f) => { st.format = f; save(); })),
    );
  }

  musicInput.addEventListener('change', () => {
    const files = [...(musicInput.files ?? [])];
    musicInput.value = '';
    addAudioFiles(files, musicAt());
  });

  let armed: number | undefined;
  clearBtn.addEventListener('click', () => {
    if (armed === undefined) {
      clearBtn.textContent = t('cut.clearConfirm');
      armed = window.setTimeout(() => { armed = undefined; clearBtn.textContent = t('cut.clear'); }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = undefined;
    clearBtn.textContent = t('cut.clear');
    clearAll();
  });
  /** Leerer Schnitt; Übergang, Dateiformat und Seitenverhältnis bleiben. */
  function clearAll() {
    st = { ...fresh(), def: st.def, endJoin: { ...st.def }, format: st.format, aspect: st.aspect };
    prev = null;
    missing.clear();
    error.textContent = '';
    undo.classList.add('hidden');
    sel = null;
    liveView.pause();
    liveView.el.classList.add('hidden');
    player.removeAttribute('src');
    showing = null;
    player.load();
    player.classList.add('hidden');
    blank.classList.remove('hidden');
    status.textContent = '';
    save();
    drawSettings();
    drawInspector();
  }
  /** Stand eines Projekts übernehmen: wie beim Start geprüft (sane), neuer Verlauf. */
  function loadProject(raw: unknown) {
    quiet = true;
    try {
      clearAll();
      st = sane(raw);
      normalize();
      st.shots.forEach((s) => { probe(s); check(s); });
      hist = cutHistory(stamp());
      lastCommit = 0;
      save();
      drawSettings();
      drawInspector();
      if (st.shots.length) enterLive();
    } finally {
      quiet = false;
    }
  }

  function body(preview: boolean) {
    if (!st.shots.length) throw new Error(t('cut.needOne'));
    const gone = st.shots.flatMap((s, i) => (missing.has(s.id) ? [nr(i)] : []));
    if (gone.length) throw new Error(t('cut.goneShots', { n: gone.join(', ') }));
    const join = (j: Trans) => (j.kind === 'cut' ? { duration: 0 } : { duration: j.duration, type: j.kind });
    return {
      ids: st.shots.map((s) => s.id),
      fade: blend(st.def),
      joins: st.joins.map(join),
      endJoin: join(st.endJoin),
      edits: st.shots.map((s) => (isGap(s) ? { gap: s.still?.seconds ?? 1 } : s.still ? { still: { seconds: s.still.seconds, motion: s.still.motion, ...(s.still.at !== null ? { at: s.still.at } : {}) }, ...(s.color ? { grade: s.color } : {}), ...(s.frame ? { frame: s.frame } : {}) } : { ...(s.start > 0 ? { start: s.start } : {}), ...(s.end !== null ? { end: s.end } : {}), ...(s.speed !== 1 ? { speed: s.speed } : {}), ...(s.reverse ? { reverse: true } : {}), ...(s.color ? { grade: s.color } : {}), ...(s.frame ? { frame: s.frame } : {}), ...(s.volume !== 1 ? { volume: s.volume } : {}), ...(s.mute ? { mute: true } : {}), ...(s.fadeIn ? { fadeIn: s.fadeIn } : {}), ...(s.fadeOut ? { fadeOut: s.fadeOut } : {}), ...(s.soundStart ? { soundStart: s.soundStart } : {}), ...(s.soundEnd ? { soundEnd: s.soundEnd } : {}) })),
      ...(st.aspect !== 'auto' ? { aspect: st.aspect } : {}),
      fadeIn: st.fadeIn,
      fadeOut: st.fadeOut,
      format: st.format,
      preview,
      // Stumm und M als eigene Felder: der Server rendert stumm und speichert Pegel und Audiospur fürs Wiederöffnen (→ plan_abnahme_nacharbeit T-15)
      ...(st.audio.length ? { audio: st.audio, shotVolume: st.shotVolume } : {}),
      // ausgeblendete Effektspuren ebenso: sie wirken nicht, bleiben aber im Ergebnis gespeichert
      ...(st.mute.clip || st.mute.music || st.mute.fx1 || st.mute.fx2 ? { mute: { ...(st.mute.clip ? { clip: true } : {}), ...(st.mute.music ? { music: true } : {}), ...(st.mute.fx1 ? { fx1: true } : {}), ...(st.mute.fx2 ? { fx2: true } : {}) } } : {}),
      ...(st.texts.some((x) => x.text.trim()) ? { texts: st.texts } : {}),
      ...(st.effects.length ? { effects: st.effects } : {}),
      ...(st.logo ? { logo: st.logo, logoPosition: st.logoPosition, logoScale: st.logoScale } : {}),
      ...(st.endcard ? { endcard: st.endcard, endcardSeconds: st.endcardSeconds } : {}),
      ...(gradeActive(st.grade) ? { grade: st.grade } : {}),
    };
  }

  previewBtn.addEventListener('click', () => {
    error.textContent = '';
    let req;
    try {
      req = body(true);
    } catch (e) {
      error.textContent = (e as Error).message;
      return;
    }
    previewBtn.disabled = true;
    previewBtn.textContent = t('cut.previewBusy');
    status.textContent = t('cut.previewBusy');
    api.concatPreview(req)
      .then((r) => {
        sel = null;
        drawInspector();
        drawStrip();
        play(`${r.url}?t=${Date.now()}`, t('cut.previewShown', { d: sec(r.duration) }));
        void player.play().catch(() => {});
      })
      .catch((e: Error) => { error.textContent = e.message; status.textContent = ''; })
      .finally(() => { previewBtn.disabled = false; previewBtn.textContent = t('cut.preview'); });
  });

  async function render() {
    error.textContent = '';
    status.textContent = t('cut.rendering');
    try {
      const work = workId();
      const g = await api.concat({ ...body(false), ...(work ? { work } : {}) });
      sel = null;
      drawInspector();
      drawStrip();
      play(videoUrl(g.id), t('cut.done'));
    } catch (e) {
      status.textContent = '';
      throw e;
    }
  }

  function open(g: Generation) {
    const p = g.params;
    // leere ID = Lücke
    const ids = typeof p.shots === 'string' && p.shots ? p.shots.split(',') : [];
    const json = <T>(v: ParamValue | undefined): T | null => {
      try {
        return typeof v === 'string' ? (JSON.parse(v) as T) : null;
      } catch {
        return null;
      }
    };
    const num = (v: ParamValue | undefined, d: number) => (typeof v === 'number' ? v : d);
    const joins = json<{ duration: number; type?: Kind }[]>(p.joins);
    const edits = json<{ start?: number; end?: number; speed?: number; reverse?: boolean; grade?: unknown; still?: unknown; frame?: unknown; volume?: number; mute?: boolean; fadeIn?: number; fadeOut?: number; soundStart?: number; soundEnd?: number }[]>(p.edits);
    const fade = num(p.fade, 0);
    const end = json<{ duration: number; type?: Kind }>(p.endJoin);
    const asTrans = (j: { duration: number; type?: Kind }): Trans => (j.duration ? { kind: j.type ?? 'fade', duration: j.duration } : { kind: 'cut', duration: 0.5 });
    const endJoin: Trans = asTrans(end ?? { duration: fade });
    // die Vorgabe steht nur als Dauer im Ergebnis (fade); bis 0.69.2 war sie die End-Blende, deren Art gilt bei gleicher Dauer
    const def: Trans = blend(endJoin) === fade ? { ...endJoin } : asTrans({ duration: fade });
    // Laufende Arbeit nicht wegwerfen: zurückholbar, bis etwas Neues geöffnet oder geleert wird
    if (st.shots.length) {
      prev = structuredClone(st);
      undo.classList.remove('hidden');
    }
    st = {
      ...fresh(),
      def,
      endJoin,
      shots: ids.map((id, i) => (id === '' ? gapShot(Math.max(GAP_MIN, Number((edits?.[i]?.still as { seconds?: unknown } | undefined)?.seconds) || 1)) : { id, duration: null, start: edits?.[i]?.start ?? 0, end: edits?.[i]?.end ?? null, speed: edits?.[i]?.speed ?? 1, reverse: edits?.[i]?.reverse === true, color: parseClipGrade(edits?.[i]?.grade), still: parseStill(edits?.[i]?.still), frame: parseFrame(edits?.[i]?.frame), volume: edits?.[i]?.volume ?? 1, mute: edits?.[i]?.mute === true, fadeIn: edits?.[i]?.fadeIn ?? 0, fadeOut: edits?.[i]?.fadeOut ?? 0, soundStart: edits?.[i]?.soundStart ?? 0, soundEnd: edits?.[i]?.soundEnd ?? 0 })),
      joins: ids.slice(1).map((_, i) => {
        const j = joins?.[i];
        return j ? asTrans(j) : { ...def };
      }),
      fadeIn: num(p.fadeIn, 0),
      fadeOut: num(p.fadeOut, 0),
      audio: [
        ...(typeof p.music === 'string' ? [oldMusic(p.music, null, num(p.musicVolume, 0.8))] : []),
        ...(json<unknown[]>(p.audio) ?? []).flatMap((a) => parseAudio(a) ?? []),
      ],
      shotVolume: num(p.shotVolume, 0.35),
      texts: (json<unknown[]>(p.texts) ?? []).flatMap((x) => parseText(x) ?? []),
      effects: (json<unknown[]>(p.effects) ?? []).flatMap((x) => parseEffect(x) ?? []),
      logo: typeof p.logo === 'string' ? p.logo : null,
      logoPosition: CORNERS.includes(p.logoPosition as Corner) ? (p.logoPosition as Corner) : 'br',
      logoScale: num(p.logoScale, 0.12),
      endcard: typeof p.endcard === 'string' ? p.endcard : null,
      endcardSeconds: num(p.endcardSeconds, 2),
      format: p.format === 'webm' ? 'webm' : 'mp4',
      grade: parseGrade(json(p.grade)) ?? { ...NEUTRAL_GRADE },
      aspect: CUT_ASPECTS.includes(p.aspect as CutAspect) ? (p.aspect as CutAspect) : 'auto',
      // bis 0.69.1 ohne: Stumm stand als Lautstärke 0 im Shot, M ließ die Audiospur weg
      mute: { ...flags(json(p.mute)), ...fxOff(json(p.mute)) },
    };
    normalize();
    sel = null;
    missing.clear();
    st.shots.forEach((s) => { probe(s); check(s); });
    // eigene Geschichte wie beim Öffnen eines Projekts; save() sähe keine Änderung, darum selbst melden (→ plan_abnahme_nacharbeit T-16)
    hist = cutHistory(stamp());
    lastCommit = 0;
    notify();
    save();
    drawSettings();
    drawInspector();
    if (g.video) play(videoUrl(g.id), t('cut.opened')); // ein gescheiterter Film hat keins
  }

  undo.addEventListener('click', () => {
    if (!prev) return;
    st = prev;
    prev = null;
    undo.classList.add('hidden');
    sel = null;
    st.shots.forEach((s) => { probe(s); check(s); });
    status.textContent = '';
    save();
    drawSettings();
    drawInspector();
  });

  st.shots.forEach((s) => { probe(s); check(s); });
  drawSettings();
  drawInspector();
  // Mit Schnitt gleich live am Anfang stehen, ohne leer
  player.classList.add('hidden');
  if (st.shots.length) enterLive();
  drawStrip();
  return {
    settings, stage, preview: previewBtn, toggle, add, marks, render, open,
    project: {
      state: () => JSON.parse(JSON.stringify(st)) as unknown,
      load: loadProject,
      reset: () => {
        quiet = true;
        try {
          clearAll();
          hist = cutHistory(stamp());
          save();
        } finally {
          quiet = false;
        }
      },
      isEmpty: () => !st.shots.length && !st.audio.length && !st.texts.length && !st.effects.length,
      watch: (fn) => { notify = fn; },
      thumbFrom: () => st.shots[0]?.id,
    },
  };
}
