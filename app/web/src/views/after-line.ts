import type { GenStatus, Generation, SseEvent } from '@brennglas/shared';
import { api } from '../api.ts';
import { h } from '../dom.ts';
import { t } from '../i18n.ts';

export interface AfterLine {
  el: HTMLElement;
  /** Zum gezeigten Ergebnis; null räumt die Zeile. running: der Eintrag läuft noch, dann zählt nur der Film einer Kette. */
  show(g: Generation | null, running?: boolean): void;
  /** true = der eben fertige Film wurde geöffnet, das Ereignis ist damit erledigt. */
  onEvent(ev: SseEvent): boolean;
  /** Nach SSE-Wiederverbindung: Verpasstes nachholen. */
  resync(): void;
}

/** Zeile am fertigen Ergebnis: wie weit „Danach“ oder der Film aus Stücken ist, Abbrechen, das Fertige ansehen. */
export function afterLine(nameOf: (workflow: string) => string, open: (g: Generation) => void): AfterLine {
  const text = h('span', {});
  const cancel = h('button', { type: 'button', class: 'button ghost danger' }, t('res.cancel'));
  const view = h('button', { type: 'button', class: 'button' }, t('after.open'));
  const el = h('div', { class: 'after-line hidden' }, text, cancel, view);
  /** Der Folge-Eintrag: die Fassung aus „Danach“ oder der Film. */
  let id: string | null = null;
  let what = '';
  let result: Generation | null = null;
  /** Stücke des Films (Weiterführen, Bilderkette) in ihrer Reihenfolge; null = die Zeile gehört zu „Danach“. */
  let pieces: Map<string, GenStatus> | null = null;
  let following = false;

  /** busy: gescheitert, aber die übrigen Stücke rechnen noch und lassen sich abbrechen. */
  function set(line: string, state: 'open' | 'done' | 'failed', busy = state === 'open') {
    text.textContent = line;
    el.classList.remove('hidden');
    el.classList.toggle('err', state === 'failed');
    // Läuft das gezeigte Stück selbst, steht Abbrechen schon darunter
    cancel.classList.toggle('hidden', !busy || following);
    view.classList.toggle('hidden', state !== 'done');
  }

  function failed(text: string) {
    const msg = /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;
    set(pieces ? t('film.failed', { msg }) : t('after.failed', { what, msg }), 'failed');
  }

  function status(s: GenStatus) {
    if (s === 'cancelled') return pieces ? failed(t('res.cancelled')) : set(t('after.cancelled', { what }), 'failed');
    if (s === 'queued' || s === 'running') set(pieces ? t('film.joining') : t(s === 'queued' ? 'after.waiting' : 'after.running', { what }), 'open');
  }

  function draw(g: Generation) {
    result = g;
    const size = { w: g.width ?? 0, h: g.height ?? 0 };
    if (g.status === 'done') set(pieces ? t('film.done', size) : t('after.done', { what, ...size }), 'done');
    else if (g.status === 'error') failed(g.error ?? t('res.unknown'));
    else status(g.status);
  }

  /** Stand der Stücke, solange es den Film noch nicht gibt. */
  function drawPieces(step?: string, piece = '') {
    if (!pieces || result) return;
    const list = [...pieces.values()];
    const bad = list.findIndex((s) => s === 'error' || s === 'cancelled');
    const busy = list.some((s) => s === 'queued' || s === 'running');
    if (bad >= 0) return set(t(busy ? 'film.missingBusy' : 'film.missing', { v: bad + 1, n: list.length }), 'failed', busy);
    const v = list.filter((s) => s === 'done').length;
    if (v === list.length) return void el.classList.add('hidden'); // fertig ohne Film: er entsteht gleich oder ist gelöscht
    set(step ? t('film.step', { v: [...pieces.keys()].indexOf(piece) + 1, n: list.length, step }) : t('film.pieces', { v, n: list.length }), 'open');
  }

  function load() {
    const [mine, list] = [id, pieces];
    if (!mine) return;
    // 404: noch nicht angelegt (dann meldet sich gleich das Ereignis) oder schon gelöscht
    void api.generation(mine).then((g) => { if (id === mine && pieces === list) draw(g); }).catch(() => {
      if (!list) return;
      void Promise.all([...list.keys()].map((x) => api.generation(x).then((g) => list.set(x, g.status), () => {}))).then(() => { if (pieces === list) drawPieces(); });
    });
  }

  cancel.addEventListener('click', () => {
    // Der Server bricht mit einem Stück die ganze Kette ab
    const target = (pieces && !result ? [...pieces].find(([, s]) => s === 'queued' || s === 'running')?.[0] : null) ?? id;
    if (!target) return;
    cancel.disabled = true;
    api.cancel(target).catch((e: Error) => { text.textContent = t('res.cancelFail', { msg: e.message }); }).finally(() => { cancel.disabled = false; });
  });
  view.addEventListener('click', () => { if (result) open(result); });

  function onPiece(ev: SseEvent, piece: string): void {
    if (ev.type === 'done') pieces?.set(piece, 'done');
    else if (ev.type === 'error') pieces?.set(piece, 'error');
    else if (ev.type === 'status') pieces?.set(piece, ev.status);
    else if (ev.type === 'progress') return ev.max > 0 && ev.value > 0 ? drawPieces(t('res.step', { v: ev.value, max: ev.max }), piece) : undefined;
    else return;
    drawPieces();
  }

  return {
    el,
    show(g, running = false) {
      following = running;
      const film = g && typeof g.params.filmId === 'string' ? g.params.filmId : null;
      const next = film ?? (g && !running && typeof g.params.afterId === 'string' ? g.params.afterId : null);
      if (next !== null && next === id) return load();
      id = next;
      result = null;
      pieces = null;
      el.classList.add('hidden');
      if (!g || !id) return;
      if (film) {
        const ids = String(g.params.filmShots).split(',');
        // Beim Weiterführen läuft nur ein Stück, dessen Stand steht schon groß darüber; nur eine Kette ist eine Serie unter der ID des Films
        if (running && g.series?.id !== film) { id = null; return; }
        pieces = new Map(ids.map((x): [string, GenStatus] => [x, 'done']));
      } else {
        const { afterUpscale: up, afterInterp: interp } = g.params;
        what = [typeof up === 'string' ? `${t('after.upscale')} (${nameOf(up)})` : null, interp === undefined ? null : t('after.stepSmooth')].filter(Boolean).join(' + ');
      }
      load();
    },
    onEvent(ev) {
      const from = ev.type === 'done' ? ev.generation.id : 'id' in ev ? ev.id : null;
      if (!id || !from) return false;
      if (pieces?.has(from)) { onPiece(ev, from); return false; }
      if (from !== id) return false;
      if (ev.type === 'done') {
        // Der Film ist das Ziel der ganzen Kette: wer noch ein Stück ansieht, bekommt ihn gleich gezeigt
        if (pieces) { open(ev.generation); return true; }
        draw(ev.generation);
      } else if (ev.type === 'error') failed(ev.error);
      else if (ev.type === 'deleted') el.classList.add('hidden');
      else if (ev.type === 'status') status(ev.status);
      else if (ev.type === 'progress') {
        const pass = ev.passes ? ` · ${t('res.pass', { v: ev.pass ?? 1, max: ev.passes })}` : '';
        const step = ev.stage === 'video' ? t('res.frames', { v: ev.value, max: ev.max }) + pass
          : ev.stage === 'encode' ? `${t('res.encoding')} …`
          : ev.stage === 'upscaleTiles' && ev.value < ev.max ? t('res.tile', { v: ev.value + 1, max: ev.max }) : null;
        set(step ? `${what}: ${step}` : t('after.running', { what }), 'open');
      }
      return false;
    },
    resync: load,
  };
}
