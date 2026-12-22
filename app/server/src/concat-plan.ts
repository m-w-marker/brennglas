import { cutFrames, cutSize, DUCK_RAMP, duckSpans, FRAME_CENTER, soundWindow, frameWindow, gradeNumbers, MP4_CRF, parseClipGrade, STILL_MOTIONS, STILL_ZOOM, type CutAspect, type CutFrame, type Grade, type StillMotion } from '@brennglas/shared';

/** Eckdaten eines Shots laut ffprobe. */
export interface ClipInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export interface ConcatPlan {
  filter: string;
  /** Länge des fertigen Clips in Sekunden. */
  duration: number;
  width: number;
  height: number;
  fps: number;
  /** Anfang und Länge jedes Clips im Ergebnis in Sekunden, auf dem Bildraster. */
  shots: { at: number; len: number }[];
}

/** Fehler im Schnitt selbst (Längen, Blenden) – der Aufrufer meldet sie als 400, nicht als ffmpeg-Absturz. */
export class PlanError extends Error {}

/** Übergangsarten: fade = Überblenden, die übrigen sind die gleichnamigen xfade-Übergänge. */
export const TRANSITIONS = ['fade', 'fadeblack', 'fadewhite', 'wipeleft', 'slideleft'] as const;
export type Transition = (typeof TRANSITIONS)[number];

/** Übergang zum nächsten Shot; duration 0 = harter Schnitt. */
export interface Join {
  duration: number;
  type?: Transition;
}

/** Kürzen, Tempo und Richtung eines Shots; start/end in Sekunden der Quelle, speed 0,5 – 2, reverse ohne Ton. */
export interface ShotEdit {
  start?: number;
  end?: number;
  speed?: number;
  reverse?: boolean;
  /** Korrektur nur dieses Shots, vor dem Film-Grading (nur Helligkeit, Kontrast, Sättigung, Wärme). */
  grade?: Grade;
  /** Standbild: die Eingabe ist ein Bild (Schleife über seconds), at = eingefrorener Frame eines Videos (löst clips.ts auf). */
  still?: { seconds: number; motion: StillMotion; at?: number };
  /** Ausschnitt: füllt das Bild statt einzupassen; ohne Feld eingepasst, bei festem Seitenverhältnis mittig gefüllt. */
  frame?: CutFrame;
  /** Lautstärke des eigenen Tons, 0 = stumm, 1 = unverändert; mute rendert stumm und lässt volume stehen (→ plan_abnahme_nacharbeit S-07). */
  volume?: number;
  mute?: true;
  /** Ein- und Ausblende des eigenen Tons in Sekunden; soundStart/soundEnd = Ton beginnt später bzw. endet früher (Sekunden im Shot). */
  fadeIn?: number;
  fadeOut?: number;
  soundStart?: number;
  soundEnd?: number;
  /** Lücke (→ plan_schnitt_ausbau Phase 1b): schwarzes Standbild, ohne Grading, zählt nicht fürs Filmformat. */
  gap?: true;
}

/** Audioclip im Plan: len = spielbare Länge der Datei ab start; was hinter dem Film läge, fällt weg. */
export interface AudioTrack { input: number; at: number; start: number; len: number; volume: number; fadeIn: number; fadeOut: number }
/** Text als Bild in Filmgröße (Eingabe in Schleife), sichtbar von at für len Sekunden. */
export interface TextTrack { input: number; at: number; len: number; fadeIn: number; fadeOut: number }

/** Zusätze nach dem Schnitt; input = Index der ffmpeg-Eingabe (nach den Shots). */
export interface ConcatExtras {
  /** Audiospur; liegt etwas darauf, wird der Ton der Shots auf shotVolume abgesenkt. */
  audio?: AudioTrack[];
  shotVolume?: number;
  texts?: TextTrack[];
  /** Logo (PNG mit Alpha) in einer Ecke, scale = Anteil an der Bildbreite. */
  logo?: { input: number; scale: number; position: 'tl' | 'tr' | 'bl' | 'br' };
  /** Auf- und Abblende aus/nach Schwarz über den ganzen Schnitt, Bild und Ton, in Sekunden. */
  fadeIn?: number;
  fadeOut?: number;
  /** Höhe deckeln, für die schnelle Vorschau. */
  maxHeight?: number;
  grade?: Grade;
  /** Der letzte Clip ist die Endkarte: bleibt ohne Grading, wie das Logo. */
  endcard?: boolean;
  /** Seitenverhältnis des Films; fehlt es, das des ersten Videos. */
  aspect?: CutAspect;
}

/** Ein- und Ausblende des Shot-Tons, auf die Shot-Länge begrenzt; leer ohne Blenden. */
function shotFades(e: ShotEdit, len: number): string {
  const { a, b, fi, fo } = soundWindow(len, e);
  const cut = a > 0 || b < len ? `,volume=0:enable='${[a > 0 && `lt(t,${round(a)})`, b < len && `gt(t,${round(b)})`].filter(Boolean).join('+')}'` : '';
  return `${cut}${fi > 0 ? `,afade=t=in:st=${round(a)}:d=${round(fi)}` : ''}${fo > 0 ? `,afade=t=out:st=${round(b - fo)}:d=${round(fo)}` : ''}`;
}

/** Grading als Fortsetzung der Shot-Kette i nach Größe und fps, leer wenn neutral; Korn zuletzt, nur auf der Helligkeit, je Frame neu. */
export function gradeFilter(g: Grade, w: number, h: number, fps: number, i: number): string {
  const f: string[] = [];
  const n = gradeNumbers(g);
  const eq = [
    g.brightness && `gamma=${round(n.gamma)}`,
    g.contrast && `contrast=${round(n.contrast)}`,
    g.saturation && `saturation=${round(n.saturation)}`,
  ].filter(Boolean);
  if (eq.length) f.push(`eq=${eq.join(':')}`);
  // gemessen an Grau: 3500 K → 164/124/91
  if (g.warmth) f.push(`colortemperature=temperature=${n.kelvin}:pl=1`);
  if (g.vignette) {
    // ffmpegs vignette ändert per Winkel nur die Form (cos⁴ bis zur Bildmitte): eigene Maske, Mitte frei, weich zu den Ecken
    const r0 = round(n.vignetteFrom);
    const lum = `st(0,clip((hypot((X-W/2)/(W/2),(Y-H/2)/(H/2))/sqrt(2)-${r0})/${round(1 - r0)},0,1));255*(1-${round(n.vignetteDepth)}*ld(0)*ld(0)*(3-2*ld(0)))`;
    f.push(`format=gbrp[g${i}];color=c=white:s=${w}x${h}:r=${fps},trim=end_frame=1,format=gray,geq=lum='${lum}',loop=loop=-1:size=1,format=gbrp[m${i}];`
      + `[g${i}][m${i}]blend=all_mode=multiply:shortest=1`);
  }
  if (!f.length && !g.grain) return '';
  return `${f.length ? `,${f.join(',')}` : ''},format=yuv420p${g.grain ? `,noise=c0s=${n.grain}:c0f=t+u` : ''}`;
}

/** Zoom und Schwenk eines Standbilds wie stillView; vorher größer gerechnet, sonst ruckelt zoompan auf ganzen Pixeln. */
export function motionFilter(m: StillMotion, w: number, h: number, fps: number, seconds: number): string {
  if (m === 'none') return '';
  const n = Math.max(1, Math.round(seconds * fps) - 1);
  const p = `on/${n}`;
  const z = m === 'in' ? `1+${round(STILL_ZOOM - 1)}*${p}` : m === 'out' ? `${STILL_ZOOM}-${round(STILL_ZOOM - 1)}*${p}` : `${STILL_ZOOM}`;
  const x = m === 'left' ? `(1-${p})` : m === 'right' ? `(${p})` : '0.5';
  // grenze: 4× bis 1280 px Breite, darüber 2× (weniger glatt), ab 4K-Schnitten auf eigene Unterpixel-Rechnung
  const k = w <= 1280 ? 4 : 2;
  return `scale=${w * k}:${h * k},zoompan=z='${z}':x='(iw-iw/zoom)*${x}':y='(ih-ih/zoom)/2':d=1:s=${w}x${h}:fps=${fps},`;
}

/** Bildrate aus ffprobe: avg_frame_rate stimmt auch bei variabler Rate (Handy, OBS), r_frame_rate meldet dort oft 90000. */
export function frameRate(avg: string | undefined, r: string | undefined): number {
  const rate = (x: string | undefined) => {
    const [n, d] = (x ?? '').split('/').map(Number);
    return n && d && n / d >= 1 && n / d <= 240 ? Math.round((n / d) * 1000) / 1000 : null;
  };
  return rate(avg) ?? rate(r) ?? 24;
}

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2;

/** Länge eines Shots im Schnitt: gekürzt und durch das Tempo geteilt. */
export function shotLength(c: ClipInfo, e: ShotEdit = {}): number {
  return ((e.end ?? c.duration) - (e.start ?? 0)) / (e.speed ?? 1);
}

/** filter_complex für n Shots auf Größe/fps des ersten Videos (Standbilder und Endkarte richten sich danach); ohne Ton → Stille,
 *  sonst scheitern concat/acrossfade. joins: eine Blende für alle Übergänge oder eine je Übergang (Zahl = Überblenden), 0 = harter Schnitt. */
export function planConcat(clips: ClipInfo[], joins: number | (number | Join)[], extras: ConcatExtras = {}, edits: ShotEdit[] = []): ConcatPlan {
  const first = clips.find((_, i) => !edits[i]?.still && !(extras.endcard && i === clips.length - 1)) ?? clips.find((_, i) => !edits[i]?.gap) ?? clips[0];
  if (!first) throw new PlanError('At least one shot');
  const steps: Join[] = (typeof joins === 'number' ? clips.slice(1).map(() => joins) : joins)
    .map((j) => (typeof j === 'number' ? { duration: j } : j));
  if (steps.length !== clips.length - 1) throw new PlanError(`${clips.length - 1} transitions needed for ${clips.length} shots`);
  // Ende auf die Länge der Videospur deckeln: der Browser meldet die Container-Dauer, die kann ein paar ms länger sein
  const cuts = clips.map((c, i) => {
    const e = edits[i] ?? {};
    const cut: ShotEdit = { ...e, ...(e.end !== undefined ? { end: Math.min(e.end, c.duration) } : {}) };
    const start = cut.start ?? 0;
    const end = cut.end ?? c.duration;
    const speed = cut.speed ?? 1;
    // Lücken dürfen kürzer sein als ein Clip, sie entstehen beim Kürzen um wenige Frames
    if (!(start >= 0 && (e.gap || end - start >= 0.1))) throw new PlanError(`Shot ${i + 1}: start/end outside 0 – ${c.duration.toFixed(2)} s`);
    if (!(speed >= SPEED_MIN && speed <= SPEED_MAX)) throw new PlanError(`Shot ${i + 1}: speed ${SPEED_MIN}× – ${SPEED_MAX}×`);
    if (cut.still && !STILL_MOTIONS.includes(cut.still.motion)) throw new PlanError(`Shot ${i + 1}: unknown motion ${String(cut.still.motion)}`);
    return cut;
  });
  const lengths = clips.map((c, i) => shotLength(c, cuts[i]));
  steps.forEach((s, k) => {
    const short = Math.min(lengths[k] as number, lengths[k + 1] as number);
    if (!(s.duration >= 0) || (s.duration > 0 && s.duration >= short)) throw new PlanError(`Transition ${k + 1} must be shorter than both its shots (${short.toFixed(2)} s)`);
    if (s.type && !TRANSITIONS.includes(s.type)) throw new PlanError(`Unknown transition: ${String(s.type)}`);
  });
  // yuv420p braucht gerade Kanten; die Vorschau rechnet kleiner
  const size = cutSize(first.width, first.height, extras.aspect ?? 'auto');
  const shrink = extras.maxHeight && size.h > extras.maxHeight ? extras.maxHeight / size.h : 1;
  const w = Math.round((size.w * shrink) / 2) * 2;
  const h = Math.round((size.h * shrink) / 2) * 2;
  const fps = first.fps;
  // Anfang und Ende jedes Shots auf ganze Bilder (→ plan_abnahme_nacharbeit S-04); ein Shot unter einem Bild (kurze Lücke) fällt weg
  const grid = cutFrames(lengths, steps.map((s) => s.duration), fps);
  const frames = clips.map((_, i) => (grid.end[i] as number) - (grid.first[i] as number));
  const live = clips.flatMap((_, i) => ((frames[i] as number) > 0 ? [i] : []));
  if (!live.length) throw new PlanError('The cut is shorter than one frame');
  const parts: string[] = [];
  const graded = clips.length - (extras.endcard ? 1 : 0);
  for (const i of live) {
    const c = clips[i] as ClipInfo;
    const e = cuts[i] ?? {};
    const n = frames[i] as number;
    const len = n / fps;
    const speed = e.speed ?? 1;
    const cut = e.start !== undefined || e.end !== undefined;
    const volume = e.mute ? 0 : e.volume;
    // grenze: reverse puffert den ganzen Shot im RAM (~1–2 GB bei 10 s 1080p), ab Shots über ~30 s in Stücken umdrehen
    const vPre = cut || speed !== 1 || e.reverse
      ? `${cut ? `trim=start=${e.start ?? 0}:end=${e.end ?? c.duration},` : ''}${e.reverse ? 'setpts=PTS-STARTPTS,reverse,' : ''}setpts=${speed === 1 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${speed}`},` : '';
    const aPre = `${cut ? `atrim=start=${e.start ?? 0}:end=${e.end ?? c.duration},asetpts=PTS-STARTPTS,` : ''}${speed !== 1 ? `atempo=${speed},` : ''}${volume !== undefined && volume !== 1 ? `volume=${round(volume)},` : ''}`;
    // erst die Korrektur des Shots, dann der Film-Look über alle; parseClipGrade lässt Vignette und Korn weg (deren Labels gehören dem Film-Look)
    const own = e.grade ? parseClipGrade(e.grade) : null;
    // Endkarte bleibt eingepasst; Clips füllen mit Ausschnitt, bei festem Seitenverhältnis auch ohne
    const isCard = extras.endcard && i === clips.length - 1;
    const fr = isCard ? null : e.frame ?? (extras.aspect && extras.aspect !== 'auto' ? FRAME_CENTER : null);
    const win = fr ? frameWindow(c.width, c.height, w, h, fr) : null;
    const fit = win ? `scale=${win.w}:${win.h}:out_range=tv${win.w > w || win.h > h ? `,crop=${Math.min(w, win.w)}:${Math.min(h, win.h)}:${win.x}:${win.y}` : ''}${win.w < w || win.h < h ? `,pad=${w}:${h}:${win.px}:${win.py}` : ''}` : `scale=${w}:${h}:force_original_aspect_ratio=decrease:out_range=tv,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
    // genau n Bilder: fps rundet jede Teilstrecke für sich, tpad füllt fehlende mit dem letzten auf; ab 0, damit xfade-Offsets aufs Bild treffen
    const exact = `tpad=stop_mode=clone:stop=-1,trim=end_frame=${n},setpts=PTS-STARTPTS`;
    // out_range=tv: ein Clip oder eine JPG-Endkarte im vollen Farbbereich machte sonst den ganzen Film dazu (yuvj420p)
    parts.push(`[${i}:v]${vPre}${fit},setsar=1,${e.still ? motionFilter(e.still.motion, w, h, fps, e.still.seconds) : ''}fps=${fps},${exact},format=yuv420p${own ? gradeFilter(own, w, h, fps, i) : ''}${extras.grade && i < graded && !e.gap ? gradeFilter(extras.grade, w, h, fps, i) : ''},settb=AVTB[v${i}]`);
    parts.push(c.hasAudio && !e.reverse
      // apad: LTX-Ton ist ~30 ms kürzer als das Bild; ohne Auffüllen läuft der Ton bei jeder Blende weiter vor
      ? `[${i}:a]${aPre}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${us(len)},apad=whole_dur=${us(len)}${shotFades(e, len)}[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${us(len)},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
  }
  const total = round((grid.end[live[live.length - 1] as number] as number) / fps);
  const fadeIn = extras.fadeIn ?? 0;
  const fadeOut = extras.fadeOut ?? 0;
  if (fadeIn < 0 || fadeOut < 0 || fadeIn + fadeOut > total) throw new PlanError(`Fade-in and fade-out together longer than the cut (${total} s)`);

  // Nach dem Schnitt: je Spur eine Kette von Schritten, der letzte schreibt [v] bzw. [a]
  type Step = (src: string, dst: string) => string;
  const vSteps: Step[] = [];
  const aSteps: Step[] = [];
  // Texte vor Logo und Abblende: die Abblende nimmt sie mit; wie Audio aufs Filmende gekürzt, die Ausblende sitzt dort (→ S-01)
  for (const [k, x] of (extras.texts ?? []).entries()) {
    const end = round(Math.min(x.at + x.len, total));
    if (end - x.at <= 0.01) continue;
    const fx = [x.fadeIn > 0 && `fade=t=in:st=${round(x.at)}:d=${round(x.fadeIn)}:alpha=1`, x.fadeOut > 0 && `fade=t=out:st=${round(end - x.fadeOut)}:d=${round(x.fadeOut)}:alpha=1`].filter(Boolean);
    vSteps.push((src, dst) => `[${x.input}:v]format=rgba${fx.length ? `,${fx.join(',')}` : ''}[tx${k}];[${src}][tx${k}]overlay=enable='between(t,${round(x.at)},${end})':format=auto,format=yuv420p[${dst}]`);
  }
  if (extras.logo) {
    const { input, scale, position } = extras.logo;
    const m = Math.round(w * 0.03);
    const x = position.endsWith('l') ? `${m}` : `main_w-overlay_w-${m}`;
    const y = position.startsWith('t') ? `${m}` : `main_h-overlay_h-${m}`;
    vSteps.push((src, dst) => `[${input}:v]scale=${Math.round(w * scale / 2) * 2}:-1[logo];[${src}][logo]overlay=${x}:${y}:format=auto,format=yuv420p[${dst}]`);
  }
  // was hinter dem Film läge, fällt weg; die Ausblende sitzt am wirklichen Ende des Clips
  const audio = (extras.audio ?? []).map((x) => ({ ...x, len: round(Math.min(x.len, total - x.at)) })).filter((x) => x.len > 0.01);
  if (audio.length) {
    const duck = duckExpr(duckSpans(audio, total), extras.shotVolume ?? 1);
    // kleine Häppchen: eval=frame hält den Pegel je Häppchen, bei 1024 Samples stiege die 0,2-s-Rampe in 21-ms-Stufen
    aSteps.push((src, dst) => `[${src}]${duck ? `asetnsamples=n=128:p=0,volume='${duck}':eval=frame` : 'anull'}[as];`
      + audio.map((x, k) => {
        const fi = Math.min(x.fadeIn, x.len);
        const fo = Math.min(x.fadeOut, x.len);
        return `[${x.input}:a]atrim=start=${round(x.start)}:end=${round(x.start + x.len)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,`
          + `${fi ? `afade=t=in:d=${round(fi)},` : ''}${fo ? `afade=t=out:st=${round(x.len - fo)}:d=${round(fo)},` : ''}volume=${round(x.volume)}`
          + `${x.at > 0 ? `,adelay=delays=${Math.round(x.at * 1000)}:all=1` : ''}[am${k}];`;
      }).join('')
      + `[as]${audio.map((_, k) => `[am${k}]`).join('')}amix=inputs=${audio.length + 1}:duration=first:normalize=0[${dst}]`);
  }
  if (fadeIn || fadeOut) {
    const fx = (f: string) => [fadeIn && `${f}=t=in:st=0:d=${fadeIn}`, fadeOut && `${f}=t=out:st=${round(total - fadeOut)}:d=${fadeOut}`].filter(Boolean).join(',');
    vSteps.push((src, dst) => `[${src}]${fx('fade')}[${dst}]`);
    aSteps.push((src, dst) => `[${src}]${fx('afade')}[${dst}]`);
  }
  const vEnd = vSteps.length ? 'vc' : 'v';
  const aEnd = aSteps.length ? 'ac' : 'a';
  const finish = (): ConcatPlan => {
    const chain = (list: Step[], start: string, final: string, tag: string) =>
      list.forEach((s, i) => parts.push(s(i ? `${tag}${i}` : start, i === list.length - 1 ? final : `${tag}${i + 1}`)));
    chain(vSteps, 'vc', 'v', 'vp');
    chain(aSteps, 'ac', 'a', 'ap');
    const shots = clips.map((_, i) => ({ at: (grid.first[i] as number) / fps, len: (frames[i] as number) / fps }));
    return { filter: parts.join(';'), duration: total, width: w, height: h, fps, shots };
  };
  if (steps.every((s) => s.duration === 0)) {
    parts.push(`${live.map((i) => `[v${i}][a${i}]`).join('')}concat=n=${live.length}:v=1:a=1[${vEnd}][${aEnd}]`);
    return finish();
  }
  // Kette: Shot k setzt an seinem ersten Bild an; überlappt er das bisher Zusammengesetzte (b Bilder), ist das die Blende, sonst hängt er hart an
  let vPrev = `v${live[0]}`;
  let aPrev = `a${live[0]}`;
  for (let p = 1; p < live.length; p++) {
    const k = live[p] as number;
    const last = p === live.length - 1;
    const vOut = last ? vEnd : `vx${k}`;
    const aOut = last ? aEnd : `ax${k}`;
    const s = steps[k - 1] as Join;
    const b = (grid.end[live[p - 1] as number] as number) - (grid.first[k] as number);
    // Offset aufs µs abgerundet: läge er hinter dem Bild, begänne xfade ein Bild später und alles danach rutschte
    parts.push(b > 0
      ? `[${vPrev}][v${k}]xfade=transition=${s.type ?? 'fade'}:duration=${us(b / fps)}:offset=${Math.floor(((grid.first[k] as number) / fps) * 1e6) / 1e6}[${vOut}]`
      : `[${vPrev}][v${k}]concat=n=2:v=1:a=0[${vOut}]`);
    parts.push(b > 0 ? `[${aPrev}][a${k}]acrossfade=d=${us(b / fps)}[${aOut}]` : `[${aPrev}][a${k}]concat=n=2:v=0:a=1[${aOut}]`);
    vPrev = vOut;
    aPrev = aOut;
  }
  return finish();
}

/** Zeit fürs Vorschaubild: Mitte des Clips in der Filmmitte, liegt die in einer Lücke (null), die des nächsten Clips (→ plan_abnahme_nacharbeit S-06). */
export function posterAt(shots: readonly ({ at: number; len: number } | null)[], duration: number): number {
  const mid = duration / 2;
  const off = (s: { at: number; len: number }) => Math.max(0, s.at - mid, mid - s.at - s.len);
  const best = shots.reduce<{ at: number; len: number } | null>((a, s) => (s && s.len > 0 && (!a || off(s) < off(a)) ? s : a), null);
  return best ? best.at + best.len / 2 : mid;
}

/** duckGain als ffmpeg-Ausdruck über t (volume mit eval=frame), leer wenn nichts abzusenken ist; max nimmt nur zwei Werte, darum verschachtelt. */
export function duckExpr(spans: readonly [number, number][], shotVolume: number): string {
  if (!spans.length || shotVolume === 1) return '';
  const r = DUCK_RAMP;
  const w = spans.map(([a, b]) => `clip(min((t-${us(a)})/${r}+1,(${us(b)}-t)/${r}+1),0,1)`).reduce((x, y) => `max(${x},${y})`);
  return `${shotVolume < 1 ? `1-${us(1 - shotVolume)}` : `1+${us(shotVolume - 1)}`}*${w}`;
}

export type CutFormat = 'mp4' | 'webm';

/** Encoder je Ausgabe; die Vorschau ist immer ein schnelles MP4, WebM braucht Opus statt AAC. */
export function encodeArgs(format: CutFormat, preview = false): string[] {
  if (preview) return ['-c:v', 'libx264', '-crf', '28', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'];
  if (format === 'webm') {
    return ['-c:v', 'libvpx-vp9', '-crf', '31', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p',
      '-c:a', 'libopus', '-b:a', '160k'];
  }
  return ['-c:v', 'libx264', '-crf', String(MP4_CRF), '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'];
}

const round = (x: number) => Math.round(x * 1000) / 1000;
const us = (x: number) => Math.round(x * 1e6) / 1e6;
