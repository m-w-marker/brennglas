import { cutPlayAt, type Grade } from '@brennglas/shared';
import { h } from '../dom.ts';
import { clipColor, gradeLive } from './grade-live.ts';

/** Live-Wiedergabe über alle Shots → plan_bedienung Phase 4: eigene Uhr, drei Video-Elemente im Wechsel, Übergänge per CSS. */
export type LiveKind = 'cut' | 'fade' | 'fadeblack' | 'fadewhite' | 'wipeleft' | 'slideleft';
/** start/end: Ausschnitt der Quelle in Sekunden (end aufgelöst). */
export interface LiveShot { url: string; start: number; end: number; speed: number; reverse: boolean; color: Grade | null }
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
  music: { url: string; volume: number } | null;
  /** Lautstärke des Shot-Tons (unter der Musik abgesenkt). */
  shotVolume: number;
  fadeIn: number;
  fadeOut: number;
  grade: Grade;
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
}

/** Shot-Ton bleibt bis hierher synchron, darüber wird nachgezogen; Musik ab 100 ms (Nutzer: kleiner Versatz ist in Ordnung). */
const VIDEO_DRIFT = 0.25;
const MUSIC_DRIFT = 0.1;

export function cutLive(film: () => LiveFilm, onTick: () => void, reverseText: string): Live {
  const box = h('div', { class: 'cut-livebox hidden' });
  const frame = h('div', { class: 'cut-liveframe' });
  const pics = h('div', { class: 'cut-livepics' });
  const pool = [0, 1, 2].map(() => {
    const v = h('video', { preload: 'auto', playsinline: true });
    return { v, key: '', i: -1, colorKey: '', color: clipColor(v, box) };
  });
  pics.append(...pool.map((p) => p.v));
  frame.append(pics);
  const grade = gradeLive(pics);
  const dip = h('div', { class: 'cut-dip' });
  const card = h('img', { class: 'cut-card', alt: '' });
  const logo = h('img', { class: 'cut-logo', alt: '' });
  const black = h('div', { class: 'cut-black' });
  const flag = h('div', { class: 'cut-flag hidden' }, reverseText);
  frame.append(dip, card, logo, black, flag);
  box.append(frame);
  const music = h('audio', { preload: 'auto' });

  let t = 0;
  let running = false;
  let last = 0;
  let musicChecked = 0;
  let gradeKey = '';
  let aspect = 16 / 9;
  let solo: number | null = null;
  let raf = 0;

  function fit() {
    const w = Math.min(box.clientWidth, box.clientHeight * aspect);
    if (!w) return;
    frame.style.width = `${w}px`;
    frame.style.height = `${w / aspect}px`;
  }
  new ResizeObserver(fit).observe(box);
  for (const p of pool) {
    // Format des Films = erster Shot, wie im Server (scale + pad auf dessen Größe)
    p.v.addEventListener('loadedmetadata', () => {
      if (p.i === 0 && p.v.videoWidth && p.v.videoHeight) {
        aspect = p.v.videoWidth / p.v.videoHeight;
        fit();
      }
    });
    // ein nachgeladenes Bild zeigen, auch wenn die Uhr steht
    p.v.addEventListener('seeked', () => { if (!running) compose(film()); });
  }

  /** Elemente den Clips zuteilen, die jetzt laufen oder gleich drankommen; Stellen nachziehen. */
  function assign(f: LiveFilm) {
    const { slots } = cutPlayAt(f.starts, f.lens, t);
    const want = slots.filter((s) => s.i < f.shots.length).map((s) => ({ ...s, shot: f.shots[s.i] as LiveShot }))
      .map((s) => ({ ...s, key: `${s.i}|${s.shot.url}` }));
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
        if (off > 0.02 && !p.v.seeking) p.v.currentTime = at;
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
    const elOf = (i: number): HTMLElement | null => (i >= n ? (f.endcard ? card : null) : pool.find((p) => p.i === i)?.v ?? null);
    for (const e of [...pool.map((p) => p.v), card]) {
      e.style.opacity = '0';
      e.style.transform = '';
      e.style.clipPath = '';
      e.style.zIndex = '';
    }
    dip.style.opacity = '0';
    const show = (i: number, z: number, extra: Partial<CSSStyleDeclaration> = {}) => {
      const e = elOf(i);
      if (!e) return;
      Object.assign(e.style, { opacity: '1', zIndex: String(z), ...extra });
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
        show(p < 0.5 ? a : b, 1);
        dip.style.background = kind === 'fadeblack' ? '#000' : '#fff';
        dip.style.opacity = String(1 - Math.abs(2 * p - 1));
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
    // Ton wie im Ergebnis: Shot-Ton unter der Musik, in Blenden gekreuzt, rückwärts stumm
    for (const p of pool) {
      const s = f.shots[p.i];
      const share = vol.get(p.i) ?? 0;
      p.v.muted = !s || s.reverse || share === 0;
      p.v.volume = Math.min(1, Math.max(0, share * (f.music ? f.shotVolume : 1) * (1 - fade)));
    }
    const gk = JSON.stringify(f.grade);
    if (gk !== gradeKey) {
      gradeKey = gk;
      grade.set(f.grade);
    }
    music.volume = f.music ? Math.min(1, Math.max(0, f.music.volume * Math.min(1, t / 0.3, (f.total - t) / 1.5) * (1 - fade))) : 0;
  }

  function syncMusic(f: LiveFilm, force: boolean) {
    if (!f.music) {
      if (!music.paused) music.pause();
      return;
    }
    if (music.getAttribute('src') !== f.music.url) music.src = f.music.url;
    const play = running && t < f.total && (!Number.isFinite(music.duration) || t < music.duration);
    if (!play) {
      if (!music.paused) music.pause();
    } else if (music.paused) void music.play().catch(() => {});
    if ((force || performance.now() - musicChecked > 500) && Math.abs(music.currentTime - t) > MUSIC_DRIFT) music.currentTime = t;
    if (!force) musicChecked = performance.now();
  }

  function render(force = false) {
    const f = film();
    const stalled = assign(f);
    compose(f);
    syncMusic(f, force);
    if (stalled && !music.paused) music.pause();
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
      render(true);
    },
  };
}
