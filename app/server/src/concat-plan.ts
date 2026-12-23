import { cutFrames, cutSize, DUCK_RAMP, duckSpans, fitSoundCuts, FRAME_CENTER, FX_BLOCKS, FX_PUNCH_S, fxFrame, fxRandExpr, fxScanPeriod, fxSpan, fxStep, soundPlan, soundShot, frameWindow, gradeNumbers, MP4_CRF, parseClipGrade, STILL_MOTIONS, STILL_ZOOM, type CutAspect, type CutEffect, type CutFrame, type FxFrame, type Grade, type SoundShot, type StillMotion } from '@brennglas/shared';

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
  /** Werte der Effekte je Bild für sendcmd: der Aufrufer legt Stück k als fx<k>.cmd in den Ordner, in dem ffmpeg läuft. */
  fxCmds: string[];
  /** Lens Flare und Light Leak: je Effekt ein Zwischenvideo als weitere Eingabe, für die Filmbilder first ≤ N < end (clips.ts zeichnet sie). */
  lights: LightInput[];
}
export interface LightInput { input: number; effect: CutEffect; first: number; end: number }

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
  /** Ein- und Ausblende des eigenen Tons in Sekunden; soundStart/soundEnd = Ton beginnt später bzw. endet früher (Filmsekunden), negativ = J/L-Schnitt. */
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
  /** Effekt-Clips, die wirken (Spur nicht aus). */
  effects?: CutEffect[];
  /** Index der ersten Eingabe für Licht-Effekte, nach allen anderen. */
  lightInput?: number;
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

/** filter_complex für n Shots auf Größe/fps des ersten Videos (Standbilder und Endkarte richten sich danach); der Clip-Ton liegt
 *  auf Stille in Filmlänge (Shots ohne Ton fehlen darin). joins: eine Blende für alle Übergänge oder eine je Übergang (Zahl = Überblenden), 0 = harter Schnitt. */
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
    const speed = e.speed ?? 1;
    const cut = e.start !== undefined || e.end !== undefined;
    // grenze: reverse puffert den ganzen Shot im RAM (~1–2 GB bei 10 s 1080p), ab Shots über ~30 s in Stücken umdrehen
    const vPre = cut || speed !== 1 || e.reverse
      ? `${cut ? `trim=start=${us(e.start ?? 0)}:end=${us(e.end ?? c.duration)},` : ''}${e.reverse ? 'setpts=PTS-STARTPTS,reverse,' : ''}setpts=${speed === 1 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${speed}`},` : '';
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
  }
  const filmEnd = (grid.end[live[live.length - 1] as number] as number) / fps;
  const total = round(filmEnd);
  // Clip-Ton (→ plan_schnitt_ausbau Phase 7): je Shot sein Stück samt J/L an seine Filmzeit gesetzt und gemischt, Tonblenden mit konstanter
  // Leistung; Stille darunter so lang wie das Bild, auf das Sample genau. LTX-Ton ist ~30 ms kürzer als das Bild: der Rest bleibt still
  const voices: SoundShot[] = clips.map((c, i) => {
    const e = cuts[i] ?? {};
    const card = extras.endcard && i === clips.length - 1;
    return soundShot(card ? null : e, (grid.first[i] as number) / fps, (frames[i] as number) / fps, c.duration);
  });
  // J/L wie im Schnittplatz nach dem Sichern: einseitig zum Rollen ergänzt, Überlappung an der Bildkante, am Anschlag der Quelle gekappt
  const fitted = fitSoundCuts(voices, filmEnd);
  const sound = soundPlan(voices.map((v, i) => (v.cut ? { ...v, cut: { ...v.cut, ...fitted[i] } } : v)), filmEnd);
  const smp = (t: number) => Math.round(t * 48000);
  const mix: string[] = [];
  for (const i of live) {
    const s = sound[i];
    const c = clips[i] as ClipInfo;
    const e = cuts[i] ?? {};
    const volume = e.volume ?? 1;
    if (!s || !c.hasAudio || volume === 0) continue;
    const at = (grid.first[i] as number) / fps;
    const speed = e.speed ?? 1;
    const start = e.start ?? 0;
    // Quelle für from–to; was vor bzw. hinter der Datei läge, bleibt still
    const lo = Math.max(0, start + (s.from - at) * speed);
    const hi = Math.min(c.duration, start + (s.to - at) * speed);
    if (hi - lo < 0.001) continue;
    const fades = [
      s.fi > 0 && `afade=t=in:st=${us(s.a)}:d=${us(s.fi)}`,
      s.fo > 0 && `afade=t=out:st=${us(s.b - s.fo)}:d=${us(s.fo)}`,
      s.head && `afade=t=in:st=${us(s.head.at - s.head.len / 2)}:d=${us(s.head.len)}:curve=qsin`,
      s.tail && `afade=t=out:st=${us(s.tail.at - s.tail.len / 2)}:d=${us(s.tail.len)}:curve=qsin`,
    ].filter(Boolean).map((f) => `,${f}`).join('');
    parts.push(`[${i}:a]atrim=start=${us(lo)}:end=${us(hi)},asetpts=PTS-STARTPTS,${speed !== 1 ? `atempo=${speed},` : ''}${volume !== 1 ? `volume=${round(volume)},` : ''}`
      + `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end_sample=${smp((hi - lo) / speed)},`
      + `adelay=delays=${smp(at + (lo - start) / speed)}S:all=1,apad=whole_len=${smp(filmEnd)}${fades}[a${i}]`);
    mix.push(`[a${i}]`);
  }
  // auf µs: JS schriebe 1e-7, das ffmpeg als Dauer ablehnt (wie trim oben)
  const fadeIn = us(extras.fadeIn ?? 0);
  const fadeOut = us(extras.fadeOut ?? 0);
  if (fadeIn < 0 || fadeOut < 0 || fadeIn + fadeOut > total) throw new PlanError(`Fade-in and fade-out together longer than the cut (${total} s)`);

  // Nach dem Schnitt: je Spur eine Kette von Schritten, der letzte schreibt [v] bzw. [a]
  type Step = (src: string, dst: string) => string;
  const vSteps: Step[] = [];
  const aSteps: Step[] = [];
  // Effekte aufs Filmbild samt Lücken und Endkarte, vor Text, Logo und Abblende
  const fx = effectSection(extras.effects ?? [], w, h, fps, grid.end[live[live.length - 1] as number] as number, extras.lightInput ?? clips.length);
  if (fx) vSteps.push(fx.step);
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
  // amix ohne normalize: reine Summe; die Stille vorn gibt die Länge vor
  parts.push(`anullsrc=r=48000:cl=stereo,atrim=end_sample=${smp(filmEnd)},aformat=sample_fmts=fltp:channel_layouts=stereo`
    + `${mix.length ? `[asil];[asil]${mix.join('')}amix=inputs=${mix.length + 1}:duration=first:normalize=0` : ''}[${aEnd}]`);
  const finish = (): ConcatPlan => {
    const chain = (list: Step[], start: string, final: string, tag: string) =>
      list.forEach((s, i) => parts.push(s(i ? `${tag}${i}` : start, i === list.length - 1 ? final : `${tag}${i + 1}`)));
    chain(vSteps, 'vc', 'v', 'vp');
    chain(aSteps, 'ac', 'a', 'ap');
    const shots = clips.map((_, i) => ({ at: (grid.first[i] as number) / fps, len: (frames[i] as number) / fps }));
    return { filter: parts.join(';'), duration: total, width: w, height: h, fps, shots, lights: fx?.lights ?? [], fxCmds: fx?.cmds ?? [] };
  };
  // ein einziger Shot mit Bild (der Rest Lücken unter einem Bild) bekäme in der xfade-Kette nie das Ausgangs-Label
  if (live.length === 1 || steps.every((s) => s.duration === 0)) {
    // concat schätzt die Länge eines Stücks aus seinen Bildern, eins aus einem Bild hätte 0 s (Bild verloren): Stille in Bildlänge gibt sie vor
    for (const i of live) parts.push(`anullsrc=r=48000:cl=stereo,atrim=end_sample=${smp((frames[i] as number) / fps)}[t${i}]`);
    parts.push(`${live.map((i) => `[v${i}][t${i}]`).join('')}concat=n=${live.length}:v=1:a=1[${vEnd}][tcat];[tcat]anullsink`);
    return finish();
  }
  // Kette: Shot k setzt an seinem ersten Bild an; überlappt er das bisher Zusammengesetzte (b Bilder), ist das die Blende, sonst hängt er hart an
  let vPrev = `v${live[0]}`;
  for (let p = 1; p < live.length; p++) {
    const k = live[p] as number;
    const vOut = p === live.length - 1 ? vEnd : `vx${k}`;
    const s = steps[k - 1] as Join;
    const b = (grid.end[live[p - 1] as number] as number) - (grid.first[k] as number);
    // Offset aufs µs abgerundet: läge er hinter dem Bild, begänne xfade ein Bild später und alles danach rutschte
    if (b > 0) parts.push(`[${vPrev}][v${k}]xfade=transition=${s.type ?? 'fade'}:duration=${us(b / fps)}:offset=${us(Math.max(0, (grid.first[k] as number) / fps - 0.0005))}[${vOut}]`);
    else {
      // Stille als Zeitgeber wie bei den harten Schnitten: ein Bild allein vorn hätte 0 s, alles danach käme ein Bild zu früh
      for (const [tag, n] of [['p', grid.first[k]], ['n', frames[k]]] as [string, number][]) parts.push(`anullsrc=r=48000:cl=stereo,atrim=end_sample=${smp(n / fps)}[t${tag}${k}]`);
      parts.push(`[${vPrev}][tp${k}][v${k}][tn${k}]concat=n=2:v=1:a=1[${vOut}][tc${k}];[tc${k}]anullsink`);
    }
    vPrev = vOut;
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

/** Wackeln und Zoom-Punch als Ausdrücke über die Bildnummer n (perspective nimmt kein sendcmd): Rechenfolge wie fxFrame, der Harness vergleicht. */
export function fxMotionExpr(e: CutEffect, fps: number, n: string): { pre: string; dx: string; dy: string; zoom: string } {
  const u = `(${n})/${fps}-${e.at}`;
  const lv = `st(5,${e.strength}*max(0,${[e.fadeIn > 0 && `(${u})/${e.fadeIn}`, e.fadeOut > 0 && `(${e.len}-(${u}))/${e.fadeOut}`].reduce<string>((a, t) => (t ? `min(${a},${t})` : a), '1')}))`;
  if (e.kind === 'punch') return { pre: `${lv};st(6,max(0,1-((${n})/${fps}-(${e.at - e.start}))/${FX_PUNCH_S}))`, dx: '0', dy: '0', zoom: `1+${0.05 + 0.45 * e.amount}*ld(5)*ld(6)*ld(6)` };
  const step = fxStep(e, fps);
  const R = (q: string, k: number) => fxRandExpr(q, e.seed, k);
  const noise = (k: number) => `((${R('ld(2)', k)}*(1-ld(4))+${R('ld(2)+1', k)}*ld(4))*2-1)`;
  const pre = `${lv};st(1,(${n})-(${fxSpan(e, fps).origin}));st(2,floor(ld(1)/${step}));st(3,(ld(1)-ld(2)*${step})/${step});st(4,ld(3)*ld(3)*(3-2*ld(3)))`;
  return { pre, dx: `0.03*ld(5)*${noise(3)}`, dy: `0.03*ld(5)*${noise(4)}`, zoom: '1+2.5*(0.03*ld(5))' };
}

const isLight = (e: CutEffect) => e.kind === 'flare' || e.kind === 'leak';

/** Effekt-Abschnitt (→ plan_schnitt_ausbau Phase 6): in RGB nach BT.709 wie Chrome, FX 1 vor FX 2; Werte je Bild aus fxFrame per sendcmd. */
function effectSection(effects: readonly CutEffect[], w: number, h: number, fps: number, frames: number, lightInput: number): { step: (src: string, dst: string) => string; cmds: string[]; lights: LightInput[] } | null {
  // was hinter dem Filmende läge, fällt weg
  const list = effects.map((e) => ({ e, ...fxSpan(e, fps) })).map((x) => ({ ...x, end: Math.min(x.end, frames) })).filter((x) => x.end > x.first && !(isLight(x.e) && x.e.strength === 0))
    .sort((a, b) => a.e.track - b.e.track || a.first - b.first);
  if (!list.length) return null;
  // je Stück zwischen zwei Licht-Effekten eine Tabelle: blend hält Bilder zurück, ein sendcmd davor käme dahinter zu früh an
  const tables: Map<number, string[]>[] = [];
  let open = false;
  const table = () => {
    if (open) return;
    chain += `,sendcmd=f=fx${tables.length}.cmd`;
    tables.push(new Map());
    open = true;
  };
  const send = (N: number, target: string, cmd: string, arg: number | string) => {
    const cmds = tables[tables.length - 1] as Map<number, string[]>;
    const l = cmds.get(N) ?? [];
    l.push(`[enter] ${target} ${cmd} ${arg}`);
    cmds.set(N, l);
  };
  const t6 = (x: number) => Math.max(0, x).toFixed(6);
  const px = (v: number, size: number) => Math.round(v * size);
  const parts: string[] = [];
  const lights: LightInput[] = [];
  // format=yuv420p vorn hält gbrp hinter setparams: sonst gab ffmpeg gbrp schon an xfade weiter und wandelte dort mit BT.601 (Ø 9 statt 1)
  let chain = `format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv,format=gbrp`;
  for (const [j, { e, first, end }] of list.entries()) {
    const id = `fx${j}`;
    const on = `enable='between(t,${t6((first - 0.5) / fps)},${t6((end - 0.5) / fps)})'`;
    const f0 = fxFrame(e, first, fps) as FxFrame;
    const each = (fn: (f: FxFrame, N: number) => void) => {
      for (let N = first; N < end; N++) fn(fxFrame(e, N, fps) as FxFrame, N);
    };
    // Wackeln und Zoom-Punch rechnen per Ausdruck, Licht ist ein Zwischenvideo: beide ohne Tabelle
    if (e.kind !== 'shake' && e.kind !== 'punch' && !isLight(e)) table();
    if (e.kind === 'shake' || e.kind === 'punch') {
      const m = fxMotionExpr(e, fps, 'in-1');
      // perspective (sense=source): Quellpunkt je Ecke des Ausgabebilds, Pixelmitten bei +0,5
      const X = (i: number) => `'${m.pre};(${i}+0.5-(${m.dx})*${w}-${w / 2})/(${m.zoom})+${w / 2 - 0.5}'`;
      const Y = (i: number) => `'${m.pre};(${i}+0.5-(${m.dy})*${h}-${h / 2})/(${m.zoom})+${h / 2 - 0.5}'`;
      chain += `,perspective=x0=${X(0)}:y0=${Y(0)}:x1=${X(w)}:y1=${Y(0)}:x2=${X(0)}:y2=${Y(h)}:x3=${X(w)}:y3=${Y(h)}:interpolation=linear:eval=frame:${on}`;
    }
    if (e.kind === 'glitch') {
      // ein crop je Platz mit fester Größe, Lage und Versatz je Bild
      const size = f0.blocks.map((b) => ({ w: Math.min(w, Math.max(1, px(b.w, w))), h: Math.min(h, Math.max(1, px(b.h, h))) }));
      parts.push(`${chain},split=${FX_BLOCKS + 1}[${id}m]${size.map((_, i) => `[${id}c${i}]`).join('')}`);
      let prev = `${id}m`;
      for (const [i, s] of size.entries()) {
        parts.push(`[${id}c${i}]crop@${id}b${i}=w=${s.w}:h=${s.h}:x=0:y=0[${id}k${i}]`);
        parts.push(`[${prev}][${id}k${i}]overlay@${id}b${i}=x=0:y=0:format=gbrp:${on}[${id}o${i}]`);
        prev = `${id}o${i}`;
      }
      chain = `[${prev}]null`;
      each((f, N) => f.blocks.forEach((b, i) => {
        const s = size[i] as { w: number; h: number };
        const x = Math.min(w - s.w, Math.max(0, px(b.x, w)));
        const y = Math.min(h - s.h, Math.max(0, px(b.y, h)));
        send(N, `crop@${id}b${i}`, 'x', x);
        send(N, `crop@${id}b${i}`, 'y', y);
        send(N, `overlay@${id}b${i}`, 'x', x + px(b.dx, w));
        send(N, `overlay@${id}b${i}`, 'y', y + px(b.dy, h));
      }));
    }
    if (e.kind === 'glitch' || e.kind === 'rgb') {
      // rgbashift nimmt nur ganze Pixel; Blau genau gegenüber
      chain += `,rgbashift@${id}=${on}`;
      each((f, N) => {
        const rh = Math.max(-255, Math.min(255, px(f.rx, w)));
        const rv = Math.max(-255, Math.min(255, px(f.ry, h)));
        for (const [c, v] of [['rh', rh], ['rv', rv], ['bh', -rh], ['bv', -rv]] as const) send(N, `rgbashift@${id}`, c, v);
      });
    }
    if (e.kind === 'flicker' || e.kind === 'flash') {
      // Fläche mit Deckkraft a: Ausgabe = a·Farbe + (1 − a)·Bild
      chain += `,colorlevels@${id}=${on}`;
      each((f, N) => {
        const a = f.fill?.alpha ?? 0;
        const col = f.fill?.color ?? '#000000';
        for (const [k, c] of (['r', 'g', 'b'] as const).entries()) {
          const v = parseInt(col.slice(1 + 2 * k, 3 + 2 * k), 16) / 255;
          send(N, `colorlevels@${id}`, `${c}omin`, (a * v).toFixed(6));
          send(N, `colorlevels@${id}`, `${c}omax`, (1 - a + a * v).toFixed(6));
        }
      });
    }
    if (e.kind === 'scanlines') {
      // dunkel ist die untere Hälfte jeder Periode; w doppelt so breit wie das Bild, damit drawgrid keine senkrechten Linien zieht
      const p = fxScanPeriod(f0.scan?.gap ?? 0, h);
      // drawgrid kann kein gbrp: ohne die Rückwandlung rechneten blend und noise dahinter in YUV (Bild magenta)
      chain += `,drawgrid@${id}=w=iw*2:h=${p}:t=${p / 2}:x=iw:y=${p / 2}:c=black@0:${on},format=gbrp`;
      each((f, N) => send(N, `drawgrid@${id}`, 'c', `black@${(f.scan?.alpha ?? 0).toFixed(4)}`));
    }
    if (e.kind === 'blur') {
      const dir = f0.blur?.dir ?? 'x';
      chain += `,gblur@${id}=sigma=0:sigmaV=0:steps=6:${on}`;
      each((f, N) => send(N, `gblur@${id}`, dir === 'x' ? 'sigma' : 'sigmaV', ((f.blur?.sigma ?? 0) * (dir === 'x' ? w : h)).toFixed(4)));
    }
    if (isLight(e)) {
      const input = lightInput + lights.length;
      lights.push({ input, effect: e, first, end });
      // die Kette zuerst: [src] steht vor dem ersten Stück
      parts.push(`${chain}[${id}m]`);
      // Bild k der Folge gehört zu Filmbild first + k; ein halbes Bild früher gesetzt, damit blend es dort sicher schon hat
      parts.push(`[${input}:v]scale=${w}:${h}:flags=bicubic,format=gbrp,setsar=1,settb=AVTB,setpts='max(0,N+${first}-0.5)/${fps}/TB'[${id}l]`);
      chain = `[${id}m][${id}l]blend=all_mode=screen:${on}`;
      open = false;
    }
  }
  // leichtes Rauschen, einmal für alle: librsvg streut Verläufe nicht wie Chrome, auf ruhigem Bild stünden sonst Ringe
  if (lights.length) chain += `,noise=alls=4:allf=t+u:enable='${sumTree(lights.map((l) => `between(t,${t6((l.first - 0.5) / fps)},${t6((l.end - 0.5) / fps)})`))}'`;
  const text = tables.map((cmds) => `${[...cmds.entries()].sort((a, b) => a[0] - b[0]).map(([N, l]) => `${t6((N - 0.5) / fps)}-${t6((N + 0.5) / fps)} ${l.join(', ')};`).join('\n')}\n`);
  // das erste Stück beginnt mit der Umwandlung nach RGB; zurück mit area: bicubic zog die Farbe über Scanlines und Blockkanten (Ø 15 statt 1)
  return { step: (src, dst) => `[${src}]${[...parts, `${chain},scale=flags=area,format=yuv420p[${dst}]`].join(';')}`, cmds: text, lights };
}

/** Summe als Baum geklammert: ffmpeg lehnt flache Ausdrücke mit über 100 Gliedern ab. */
function sumTree(a: readonly string[]): string {
  const m = a.length >> 1;
  return a.length < 2 ? a[0] ?? '0' : `(${sumTree(a.slice(0, m))}+${sumTree(a.slice(m))})`;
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
