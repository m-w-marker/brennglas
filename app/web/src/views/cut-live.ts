import { cutPlayAt, duckGain, duckSpans, frameTransform, soundGain, stillView, textSvg, type CutFrame, type CutText, type Grade, type StillMotion } from '@brennglas/shared';
import { h } from '../dom.ts';
import { clipColor, gradeLive } from './grade-live.ts';

/** Live-Wiedergabe über alle Shots → plan_bedienung Phase 4: eigene Uhr, drei Video-Elemente im Wechsel, Übergänge per CSS. */
export type LiveKind = 'cut' | 'fade' | 'fadeblack' | 'fadewhite' | 'wipeleft' | 'slideleft';
/** start/end: Ausschnitt der Quelle in Sekunden (end aufgelöst); still: url ist ein Bild, Bewegung nach stillView. */
export interface LiveShot { url: string; start: number; end: number; speed: number; reverse: boolean; color: Grade | null; still: StillMotion | null; frame: CutFrame | null; volume: number; gap?: boolean; fadeIn?: number; fadeOut?: number; soundStart?: number; soundEnd?: number }
/** Audioclip live: url null = Datei ohne Live-Wiedergabe (fremder Pfad); len schon aufs Filmende gekürzt. */
export interface LiveAudio { url: string | null; at: number; start: number; len: number; volume: number; fadeIn: number; fadeOut: number }
export interface LiveFilm {
  shots: LiveShot[];
  /** Lage aller Clips samt Endkarte, aus cutTimeline. */
  starts: number[];
  lens: number[];
  /** kinds[k] = Übergang zwischen Clip k und k + 1, der zur Endkarte eingeschlossen. */
  kinds: LiveKind[];
  total: number;
  endcard: string | null;
  logo: { url: string; position: 'tl' | 'tr' | 'bl' | 'br'; scale: number } | null;
  audio: LiveAudio[];
  /** Audioclips wie im Ergebnis gemischt (M zählt, Solo nicht), nur fürs Absenken. */
  duck: readonly { at: number; len: number; volume: number }[];
  /** Lautstärke des Shot-Tons unter der Audiospur. */
  shotVolume: number;
  texts: CutText[];
  fadeIn: number;
  fadeOut: number;
  grade: Grade;
  /** Festes Seitenverhältnis (Breite/Höhe), sonst das des ersten Videos. */
  aspect: number | null;
}
export interface Live {
  el: HTMLElement;
  time(): number;
  playing(): boolean;
  play(): void;
  pause(): void;
  /** solo: im Stand nur diesen Clip zeigen (Kürzen, Wählen), auch wenn dort eine Blende liegt. */
  seek(t: number, solo?: number): void;
  /** Nach jeder Änderung am Schnitt: Bild an der Stelle neu zusammensetzen. */
  refresh(): void;
  /** Größe der Quelle von Clip i und der Bildfläche in Pixeln, solange er gezeigt wird (Ausschnitt ziehen). */
  sizes(i: number): { sw: number; sh: number; w: number; h: number } | null;
}

/** Shot-Ton bleibt bis hierher synchron, darüber wird nachgezogen; Musik ab 100 ms (Nutzer: kleiner Versatz ist in Ordnung). */
const VIDEO_DRIFT = 0.25;
const MUSIC_DRIFT = 0.1;

/** Schwarz-/Weißblende wie ffmpegs xfade fadeblack/fadewhite (vf_xfade.c, nachgemessen ≤ 3/255): Anteile von a und b, der Rest ist Blendfarbe. */
function dipWeights(p: number): [number, number] {
  const q = 1 - p;
  const smooth = (from: number) => {
    const x = Math.min(1, Math.max(0, (q - from) / (1 - from)));
    return x * x * (3 - 2 * x);
  };
  return [smooth(0.8) * q, (1 - smooth(0.2)) * (1 - q)];
}
/** ffmpeg blendet im begrenzten YUV nach Y = 0 bzw. 255, in RGB also unter Schwarz bzw. über Weiß hinaus. */
const DIP_RGB = { fadeblack: -16 / 219, fadewhite: 239 / 219 };
const SVG = 'http://www.w3.org/2000/svg';
let dips = 0;

export function cutLive(film: () => LiveFilm, onTick: () => void, reverseText: string): Live {
  const box = h('div', { class: 'cut-livebox hidden' });
  const frame = h('div', { class: 'cut-liveframe' });
  const pics = h('div', { class: 'cut-livepics' });
  // je Clip eine Fläche in Filmgröße mit schwarzem Rand wie das pad im Server: Übergang außen, Ausschnitt und Zoom/Schwenk innen → L-01
  const layer = (media: HTMLElement) => {
    media.style.opacity = '1';
    return h('div', { style: 'position:absolute;inset:0;overflow:hidden;background:#000;opacity:0' }, media);
  };
  const pool = [0, 1, 2].map(() => {
    const v = h('video', { preload: 'auto', playsinline: true });
    const el = layer(v);
    // Korrektur des Clips auch auf dem Rand, wie im Server nach dem pad
    return { v, layer: el, key: '', i: -1, colorKey: '', color: clipColor(el, box), pending: false };
  });
  // zwei Bilder reichen: höchstens zwei Standbilder liegen in einer Blende übereinander
  const imgs = [0, 1].map(() => {
    const el = h('img', { alt: '' });
    const outer = layer(el);
    return { el, layer: outer, key: '', i: -1, colorKey: '', color: clipColor(outer, box) };
  });
  pics.append(...pool.map((p) => p.layer), ...imgs.map((p) => p.layer));
  // Lücke als oberer Clip einer Blende: schwarz ohne Film-Grading, darum außerhalb von pics
  const cover = h('div', { style: 'position:absolute;inset:0;background:#000;opacity:0' });
  const card = h('img', { class: 'cut-card', alt: '' });
  card.style.background = '#000';
  // Bilder, Endkarte und Lücke gehen gemeinsam durch die Schwarz-/Weißblende (Filter auf mix)
  const mix = h('div', { style: 'position:absolute;inset:0;z-index:0;background:#000' }, pics, cover, card);
  frame.append(mix);
  const grade = gradeLive(pics);
  const dipId = `cut-live-dip-${++dips}`;
  const dipSvg = document.createElementNS(SVG, 'svg');
  dipSvg.setAttribute('style', 'position:absolute;width:0;height:0');
  dipSvg.innerHTML = `<filter id="${dipId}" color-interpolation-filters="sRGB"><feComponentTransfer>${['R', 'G', 'B'].map((c) => `<feFunc${c} type="linear"/>`).join('')}</feComponentTransfer></filter>`;
  const dipFuncs = [...dipSvg.getElementsByTagNameNS(SVG, '*')].filter((e) => e.localName.startsWith('feFunc'));
  const logo = h('img', { class: 'cut-logo', alt: '' });
  const black = h('div', { class: 'cut-black' });
  const flag = h('div', { class: 'cut-flag hidden' }, reverseText);
  const textLayer = h('div', { class: 'cut-texts' });
  frame.append(textLayer, logo, black, flag);
  box.append(frame, dipSvg);
  /** Ein audio-Element je Audioclip (Schlüssel = Lage in der Liste und Datei). */
  const tracks = new Map<string, HTMLAudioElement>();
  const textEls: { el: HTMLImageElement; key: string }[] = [];

  let t = 0;
  let running = false;
  let last = 0;
  const lastAudio = new Map<string, number>();
  let gradeKey = '';
  /** Spannen des Absenkens, neu nur wenn sich Audiospur oder Filmlänge ändern. */
  let duckKey = '';
  let ducks: [number, number][] = [];
  let aspect = 16 / 9;
  let solo: number | null = null;
  let raf = 0;

  function fit() {
    const a = film().aspect ?? aspect;
    const w = Math.min(box.clientWidth, box.clientHeight * a);
    if (!w) return;
    frame.style.width = `${w}px`;
    frame.style.height = `${w / a}px`;
  }
  new ResizeObserver(fit).observe(box);
  for (const p of pool) {
    // Format des Films = erstes Video, wie im Server (scale + pad auf dessen Größe)
    p.v.addEventListener('loadedmetadata', () => {
      if (p.i === firstVideo(film()) && p.v.videoWidth && p.v.videoHeight) {
        aspect = p.v.videoWidth / p.v.videoHeight;
        fit();
      }
    });
    // ein nachgeladenes Bild zeigen, auch wenn die Uhr steht; ein während des Suchens verworfenes Ziel nachholen → L-05
    p.v.addEventListener('seeked', () => {
      if (running) return;
      if (p.pending) {
        p.pending = false;
        assign(film());
      }
      compose(film());
    });
  }
  for (const p of imgs) {
    p.el.addEventListener('load', () => {
      // nur Standbilder im Schnitt: dann gibt das erste das Format
      if (firstVideo(film()) < 0 && p.i === film().shots.findIndex((s) => !s.gap) && p.el.naturalWidth && p.el.naturalHeight) {
        aspect = p.el.naturalWidth / p.el.naturalHeight;
        fit();
      }
      // Ausschnitt braucht die Bildgröße: im Stand sonst eingepasst bis zum nächsten Aufbau
      if (!running) compose(film());
    });
  }
  const firstVideo = (f: LiveFilm) => f.shots.findIndex((s) => !s.still);

  /** Elemente den Clips zuteilen, die jetzt laufen oder gleich drankommen; Stellen nachziehen. */
  function assign(f: LiveFilm) {
    const { slots } = cutPlayAt(f.starts, f.lens, t);
    const all = slots.filter((s) => s.i < f.shots.length).map((s) => ({ ...s, shot: f.shots[s.i] as LiveShot }))
      .map((s) => ({ ...s, key: `${s.i}|${s.shot.url}` }));
    const want = all.filter((s) => !s.shot.still);
    // Lücken bleiben ungezeichnet: dahinter liegt Schwarz ohne Film-Grading wie im Server → L-04
    const pictures = all.filter((s) => s.shot.still && !s.shot.gap);
    for (const p of imgs) {
      if (p.key && !pictures.some((w) => w.key === p.key)) {
        p.key = '';
        p.i = -1;
      }
    }
    for (const w of pictures) {
      const p = imgs.find((x) => x.key === w.key) ?? imgs.find((x) => !x.key);
      if (!p) continue;
      if (p.key !== w.key) {
        p.key = w.key;
        p.i = w.i;
        if (p.el.getAttribute('src') !== w.shot.url) p.el.src = w.shot.url;
      }
      const ck = JSON.stringify(w.shot.color);
      if (ck !== p.colorKey) {
        p.colorKey = ck;
        p.color.set(w.shot.color);
      }
    }
    for (const p of pool) {
      if (p.key && !want.some((w) => w.key === p.key)) {
        p.key = '';
        p.i = -1;
        p.v.pause();
      }
    }
    let stalled = false;
    for (const w of want) {
      const p = pool.find((x) => x.key === w.key) ?? pool.find((x) => !x.key);
      // grenze: drei Elemente, bei mehr als einem Clip je Blende in 1,5 s (sehr kurze Shots) fehlt der übernächste kurz
      if (!p) continue;
      // rückwärts läuft live vorwärts (Schild), im Stand zeigt es das echte Bild der Stelle, wichtig beim Kürzen
      const fwd = w.shot.start + (w.live ? w.local : 0) * w.shot.speed;
      const at = running || !w.shot.reverse ? fwd : w.shot.end - w.local * w.shot.speed;
      if (p.key !== w.key) {
        p.key = w.key;
        p.i = w.i;
        if (p.v.getAttribute('src') !== w.shot.url) p.v.src = w.shot.url;
        p.v.currentTime = at;
      }
      const ck = JSON.stringify(w.shot.color);
      if (ck !== p.colorKey) {
        p.colorKey = ck;
        p.color.set(w.shot.color);
      }
      p.v.playbackRate = w.shot.speed;
      const off = Math.abs(p.v.currentTime - at);
      if (!w.live || !running) {
        if (!p.v.paused) p.v.pause();
        if (off > 0.02 && p.v.seeking) p.pending = true;
        else if (off > 0.02) p.v.currentTime = at;
        continue;
      }
      if (off > VIDEO_DRIFT && !p.v.seeking) p.v.currentTime = at;
      // Laufender Clip noch nicht bereit: die Uhr wartet (Nutzer: lieber kurz hängen als gar nicht)
      if (!p.v.error && !p.v.ended && (p.v.readyState < 3 || p.v.seeking)) stalled = true;
    }
    for (const p of pool) {
      const w = want.find((x) => x.key === p.key);
      if (!w?.live || !running) continue;
      if (stalled) p.v.pause();
      else if (p.v.paused) void p.v.play().catch(() => {});
    }
    return stalled;
  }

  /** Sichtbarkeit, Übergang, Endkarte, Logo, Auf-/Abblende und Lautstärken zur Zeit t. */
  function compose(f: LiveFilm) {
    const { slots, blend } = cutPlayAt(f.starts, f.lens, t);
    const n = f.shots.length;
    /** outer trägt den Übergang, inner Ausschnitt und Zoom/Schwenk; eine Lücke zeigt nur als oberer Clip einer Blende etwas (Schwarz). */
    const elOf = (i: number, z: number): { outer: HTMLElement; inner: HTMLVideoElement | HTMLImageElement | null } | null => {
      if (i >= n) return f.endcard ? { outer: card, inner: null } : null;
      const s = f.shots[i];
      if (s?.gap) return z > 1 ? { outer: cover, inner: null } : null;
      const im = s?.still ? imgs.find((p) => p.i === i) : undefined;
      const vp = s?.still ? undefined : pool.find((p) => p.i === i);
      return im ? { outer: im.layer, inner: im.el } : vp ? { outer: vp.layer, inner: vp.v } : null;
    };
    for (const e of [...pool.map((p) => p.layer), ...imgs.map((p) => p.layer), card, cover]) {
      e.style.opacity = '0';
      e.style.transform = '';
      e.style.clipPath = '';
      e.style.zIndex = '';
    }
    for (const e of [...pool.map((p) => p.v), ...imgs.map((p) => p.el)]) {
      e.style.transform = '';
      e.style.objectFit = '';
      e.style.objectPosition = '';
    }
    mix.style.filter = '';
    const show = (i: number, z: number, extra: Partial<CSSStyleDeclaration> = {}) => {
      const e = elOf(i, z);
      if (!e) return;
      Object.assign(e.outer.style, { opacity: '1', zIndex: String(z), ...extra });
      const el = e.inner;
      if (!el) return;
      // Reihenfolge wie im Server: erst der Ausschnitt, dann Zoom/Schwenk, beides innen; außen der Übergang
      const m = f.shots[i]?.still;
      const v = m ? stillView(m, (t - (f.starts[i] ?? 0)) / (f.lens[i] || 1)) : null;
      const kb = v && m !== 'none' ? `translateX(${(v.z - 1) * (0.5 - v.x) * 100}%) scale(${v.z})` : '';
      const fr = f.shots[i]?.frame;
      // Ausschnitt: Element in Flächengröße, Clip eingepasst, dann wie im Server skaliert und verschoben (auch kleiner als die Fläche)
      const sw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
      const sh = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
      const ft = fr && sw && sh && frame.clientWidth ? frameTransform(sw, sh, frame.clientWidth, frame.clientHeight, fr) : '';
      if (fr) el.style.objectFit = 'contain';
      el.style.transform = [kb, ft].join(' ').trim();
    };
    const vol = new Map<number, number>();
    const alone = !running && solo !== null && slots.some((s) => s.i === solo && s.live) ? solo : null;
    if (alone !== null) {
      show(alone, 1);
      vol.set(alone, 1);
    } else if (blend) {
      const { a, b, p } = blend;
      const kind = f.kinds[a] ?? 'fade';
      if (kind === 'fadeblack' || kind === 'fadewhite') {
        // a und b mit ihren Anteilen über Schwarz, dann die Blendfarbe für den Rest dazu (Filter auf mix)
        const [wa, wb] = dipWeights(p);
        show(a, 1, { opacity: String(wb < 1 ? wa / (1 - wb) : 0) });
        show(b, 2, { opacity: String(wb) });
        for (const fn of dipFuncs) fn.setAttribute('intercept', String(DIP_RGB[kind] * (1 - wa - wb)));
        mix.style.filter = `url(#${dipId})`;
      } else if (kind === 'wipeleft') {
        show(a, 1);
        show(b, 2, { clipPath: `inset(0 0 0 ${(1 - p) * 100}%)` });
      } else if (kind === 'slideleft') {
        show(a, 1, { transform: `translateX(${-p * 100}%)` });
        show(b, 2, { transform: `translateX(${(1 - p) * 100}%)` });
      } else {
        show(a, 1);
        show(b, 2, { opacity: String(p) });
      }
      vol.set(a, 1 - p);
      vol.set(b, p);
    } else {
      const top = slots.filter((s) => s.live).pop();
      if (top) {
        show(top.i, 1);
        vol.set(top.i, 1);
      }
    }
    if (f.endcard && card.getAttribute('src') !== f.endcard) card.src = f.endcard;
    logo.classList.toggle('hidden', !f.logo);
    if (f.logo) {
      if (logo.getAttribute('src') !== f.logo.url) logo.src = f.logo.url;
      // Rand 3 % der Breite in beide Richtungen, wie im Server
      const m = `${frame.clientWidth * 0.03}px`;
      Object.assign(logo.style, { width: `${f.logo.scale * 100}%`, left: '', right: '', top: '', bottom: '' });
      logo.style[f.logo.position.endsWith('l') ? 'left' : 'right'] = m;
      logo.style[f.logo.position.startsWith('t') ? 'top' : 'bottom'] = m;
    }
    const fade = Math.max(f.fadeIn && t < f.fadeIn ? 1 - t / f.fadeIn : 0, f.fadeOut && t > f.total - f.fadeOut ? (t - (f.total - f.fadeOut)) / f.fadeOut : 0);
    black.style.opacity = String(Math.min(1, fade));
    const shown = alone ?? (blend ? (blend.p < 0.5 ? blend.a : blend.b) : slots.filter((s) => s.live).pop()?.i ?? -1);
    flag.classList.toggle('hidden', !f.shots[shown]?.reverse);
    // Ton wie im Ergebnis: Shot-Ton nur unter hörbarer Musik abgesenkt (auch bei Solo), in Blenden gekreuzt, rückwärts stumm
    const dk = `${f.total}|${f.duck.map((a) => `${a.at},${a.len},${a.volume}`).join(';')}`;
    if (dk !== duckKey) {
      duckKey = dk;
      ducks = duckSpans(f.duck, f.total);
    }
    const duck = duckGain(t, ducks, f.shotVolume);
    for (const p of pool) {
      const s = f.shots[p.i];
      const share = vol.get(p.i) ?? 0;
      p.v.muted = !s || s.reverse || share === 0 || s.volume === 0;
      // grenze: der Browser kann nicht über 100 %, lauter gestellte Shots klingen erst im Ergebnis lauter
      // hörbarer Teil und Blenden des Shot-Tons aus derselben Rechnung wie im Server
      const ramp = s ? soundGain(t - (f.starts[p.i] ?? 0), f.lens[p.i] ?? 0, s) : 1;
      p.v.volume = Math.min(1, Math.max(0, share * (s?.volume ?? 1) * ramp * duck * (1 - fade)));
    }
    const gk = JSON.stringify(f.grade);
    if (gk !== gradeKey) {
      gradeKey = gk;
      grade.set(f.grade);
    }
    // Texte als SVG in der Form des Films; alle Maße sind Anteile der Filmgröße, darum reicht eine feste Höhe
    const H = 1000;
    const W = Math.round((frame.clientWidth / (frame.clientHeight || 1)) * H) || Math.round(aspect * H);
    while (textEls.length < f.texts.length) {
      const el = h('img', { class: 'cut-text', alt: '' });
      textLayer.append(el);
      textEls.push({ el, key: '' });
    }
    textEls.forEach((x, k) => {
      const c = f.texts[k];
      const on = c && c.text.trim() && t >= c.at && t < c.at + c.len;
      x.el.style.opacity = '0';
      if (!c || !on) return;
      const key = `${W}|${JSON.stringify(c)}`;
      if (x.key !== key) {
        x.key = key;
        x.el.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(textSvg(c, W, H))}`;
      }
      const into = t - c.at;
      x.el.style.opacity = String(Math.min(1, c.fadeIn ? into / c.fadeIn : 1, c.fadeOut ? (c.len - into) / c.fadeOut : 1));
    });
  }

  /** Lautstärke eines Audioclips zur Zeit t mit seinen Blenden, wie afade im Server. */
  const gain = (a: LiveAudio, fade: number) => {
    const into = t - a.at;
    return Math.min(1, Math.max(0, a.volume * Math.min(1, a.fadeIn ? into / a.fadeIn : 1, a.fadeOut ? (a.len - into) / a.fadeOut : 1) * (1 - fade)));
  };
  function syncMusic(f: LiveFilm, force: boolean) {
    const fade = Math.max(f.fadeIn && t < f.fadeIn ? 1 - t / f.fadeIn : 0, f.fadeOut && t > f.total - f.fadeOut ? (t - (f.total - f.fadeOut)) / f.fadeOut : 0);
    const keep = new Set<string>();
    f.audio.forEach((a, k) => {
      if (!a.url) return;
      const key = `${k}|${a.url}`;
      keep.add(key);
      let el = tracks.get(key);
      if (!el) {
        el = h('audio', { preload: 'auto' });
        el.src = a.url;
        tracks.set(key, el);
      }
      const inside = t >= a.at && t < a.at + a.len;
      const at = a.start + (t - a.at);
      if (!running || !inside) {
        if (!el.paused) el.pause();
        // kurz vor dem Einsatz schon an die Stelle, damit er pünktlich anfängt
        if (!inside && t < a.at && Math.abs(el.currentTime - a.start) > 0.05) el.currentTime = a.start;
        return;
      }
      el.volume = Math.min(1, gain(a, Math.min(1, fade)));
      if (el.paused) void el.play().catch(() => {});
      const checked = lastAudio.get(key) ?? 0;
      if ((force || performance.now() - checked > 500) && Math.abs(el.currentTime - at) > MUSIC_DRIFT) el.currentTime = at;
      if (!force) lastAudio.set(key, performance.now());
    });
    for (const [key, el] of tracks) {
      if (keep.has(key)) continue;
      el.pause();
      el.removeAttribute('src');
      tracks.delete(key);
      lastAudio.delete(key);
    }
  }

  function render(force = false) {
    const f = film();
    const stalled = assign(f);
    compose(f);
    syncMusic(f, force);
    if (stalled) for (const el of tracks.values()) if (!el.paused) el.pause();
    return stalled;
  }

  function loop(now: number) {
    if (!running) return;
    const f = film();
    const stalled = render();
    if (!stalled) t = Math.min(f.total, t + Math.max(0, now - last) / 1000);
    last = now;
    if (t >= f.total) {
      t = f.total;
      pause();
    }
    onTick();
    if (running) raf = requestAnimationFrame(loop);
  }

  function pause() {
    running = false;
    cancelAnimationFrame(raf);
    grade.playing(false);
    render(true);
    onTick();
  }

  return {
    el: box,
    time: () => t,
    playing: () => running,
    play() {
      if (running) return;
      const f = film();
      if (t >= f.total - 0.01) t = 0;
      running = true;
      solo = null;
      grade.playing(true);
      last = performance.now();
      render(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    },
    pause,
    seek(x, only) {
      solo = only ?? null;
      t = Math.min(Math.max(0, x), film().total);
      last = performance.now();
      render(true);
      onTick();
    },
    refresh() {
      t = Math.min(t, film().total);
      fit();
      render(true);
    },
    sizes(i) {
      const v = pool.find((p) => p.i === i)?.v;
      const im = imgs.find((p) => p.i === i)?.el;
      const sw = v ? v.videoWidth : im?.naturalWidth ?? 0;
      const sh = v ? v.videoHeight : im?.naturalHeight ?? 0;
      return sw && sh && frame.clientWidth ? { sw, sh, w: frame.clientWidth, h: frame.clientHeight } : null;
    },
  };
}
