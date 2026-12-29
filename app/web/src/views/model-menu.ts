import type { Mode, ModelInfo } from '@brennglas/shared';
import { h } from '../dom.ts';
import { t, tx } from '../i18n.ts';
import { installed, KIND_LIST, kindOf, KINDS, type Kind } from '../menu.ts';
import { commercialLabel } from './license.ts';

/** Strichzeichnungen 24×16 je Art. */
const ICON: Partial<Record<Mode, string>> = {
  t2i: '<path d="M4 4h16M4 8h16M4 12h9"/>',
  t2v: '<path d="M4 4h16M4 8h16M4 12h9"/>',
  edit: '<rect x="4" y="2" width="16" height="12"/><path d="M9 11l6-6 2 2-6 6H9z"/>',
  i2v: '<rect x="3" y="3" width="8" height="10"/><path d="M14 8h6M17 5l3 3-3 3"/>',
  flf2v: '<rect x="2" y="3" width="6" height="10"/><rect x="16" y="3" width="6" height="10"/><path d="M10 8h4"/>',
  chain: '<rect x="1" y="4" width="5" height="8"/><rect x="9.500" y="4" width="5" height="8"/><rect x="18" y="4" width="5" height="8"/><path d="M6.500 8h2.500M15 8h2.500"/>',
  extend: '<rect x="3" y="3" width="11" height="10"/><path d="M14 8h7M18 5l3 3-3 3"/><path d="M7 6v4l3-2z"/>',
  l2v: '<path d="M12 1l7 4v6l-7 4-7-4V5z"/><path d="M5 5l7 4 7-4M12 9v6"/>',
  v2v: '<rect x="2" y="3" width="8" height="10"/><rect x="14" y="3" width="8" height="10"/><path d="M5 6v4l3-2zM17 6v4l3-2z"/>',
  r2v: '<circle cx="8" cy="5" r="3"/><path d="M2.500 14c0-4 11-4 11 0"/><path d="M18 5v6M15 8h6"/>',
  music: '<path d="M4 4h16M4 8h16M4 12h9"/>',
  cover: '<path d="M2 6v4M5 4v8M8 6v4M11 8h4M13 5.500l2.500 2.500-2.500 2.500"/><path d="M18 6v4M21 3v10"/>',
  upscale: '<rect x="4" y="2" width="16" height="12"/><path d="M4 12l5-5 4 4 3-3 4 4"/>',
  video: '<rect x="4" y="2" width="16" height="12"/><path d="M10 5.500v5l4-2.500z"/>',
  interp: '<path d="M2 11c3-8 5 4 8-2s5 4 8-2 3 0 4-1"/>',
};
const KIND_KEY = { image: 'menu.image', video: 'menu.video', music: 'menu.music', upscale: 'menu.upscale', cutout: 'menu.cutout' } as const;
const MODE_KEY = {
  t2i: 'mode.t2i', edit: 'mode.edit', t2v: 'mode.t2v', i2v: 'mode.i2v', flf2v: 'mode.flf2v', chain: 'mode.chain', extend: 'mode.extend', l2v: 'mode.l2v', v2v: 'mode.v2v',
  r2v: 'mode.r2v', upscale: 'mode.upscale', video: 'mode.video', interp: 'mode.interp', cutout: 'mode.cutout', prompt: 'mode.prompt',
  music: 'mode.music', cover: 'mode.cover',
} as const satisfies Record<Mode, string>;

/** Neu dazugekommen: grüner Punkt, bis die Art einmal gewählt war. */
const FRESH: readonly Mode[] = ['chain', 'extend', 'r2v', 'music', 'cover'];
const SEEN = 'brennglas.menu.seen';

function icon(mode: Mode): HTMLElement {
  const el = h('span', { class: 'mm-icon' });
  el.innerHTML = `<svg viewBox="0 0 24 16" aria-hidden="true">${ICON[mode] ?? ''}</svg>`;
  return el;
}

export interface ModelMenu {
  /** Was (Reiter) und Art (Kacheln). */
  head: HTMLElement;
  /** Gewähltes Modell als Karte, aufklappbar zur Liste. */
  card: HTMLElement;
  /** from: im Prompt-Assistenten bleibt der Bereich markiert, aus dem man kam. */
  show(mode: Mode, model: ModelInfo, from?: Mode): void;
  /** Zeiten oder fehlende Dateien haben sich geändert; neue Zeiten tauschen nur den Text, sonst ginge ein Klick oder der Fokus verloren. */
  refresh(): void;
}

export function modelMenu(models: ModelInfo[], onKind: (kind: Kind) => void, onMode: (mode: Mode) => void, onModel: (id: string) => void, timeOf: (m: ModelInfo, mode: Mode) => string | null): ModelMenu {
  const can = (md: Mode) => models.filter((m) => m.modes[md]);
  const kinds = KIND_LIST.filter((k) => KINDS[k].some((md) => can(md).length));
  let mode: Mode = 't2i';
  let model: ModelInfo | null = null;
  let seen: string[] = [];
  try {
    seen = (localStorage.getItem(SEEN) ?? '').split(',').filter(Boolean);
  } catch {
    // nur Bequemlichkeit
  }

  const tabs = kinds.map((k) => h('button', { type: 'button', class: 'tab', onclick: () => onKind(k) }, t(KIND_KEY[k])));
  const tiles = h('div', { class: 'mm-tiles' });
  const kindRow = h('div', { class: 'field' }, h('span', { class: 'lbl' }, t('menu.type')), tiles);
  const head = h('div', { class: 'mm-head' }, h('div', { class: 'tabs mm-kinds' }, ...tabs), kindRow);

  const current = h('button', { type: 'button', class: 'mm-card mm-current', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
  const list = h('div', { class: 'mm-list hidden' });
  const card = h('div', { class: 'field mm-model' }, h('span', { class: 'lbl' }, t('model.label')), current, list);

  function brief(m: ModelInfo): string {
    const text = tx(m.brief) ?? [tx(m.hint), tx(m.note)?.replace(/\.$/, '')].filter(Boolean).join(' · ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  /** Zeitfelder der gezeichneten Karten. */
  const stamps = new Map<HTMLElement, ModelInfo>();
  const stamp = (m: ModelInfo) => (installed(m) ? timeOf(m, mode) ?? '' : t('model.notInstalled'));
  let drawn = '';
  function lines(m: ModelInfo): HTMLElement[] {
    const time = h('em', {}, stamp(m));
    stamps.set(time, m);
    return [
      h('span', { class: 'mm-top' }, h('b', {}, tx(m.name) ?? m.id), time),
      h('span', { class: 'mm-brief' }, brief(m)),
      h('span', { class: 'mm-lic' }, commercialLabel(m) + (m.license.request ? ` · ${t('menu.approval')}` : '')),
    ];
  }

  function open(on: boolean) {
    list.classList.toggle('hidden', !on);
    current.setAttribute('aria-expanded', String(on));
    if (on) drawList();
  }
  const isOpen = () => !list.classList.contains('hidden');

  function drawList() {
    const row = (m: ModelInfo) => h('button', { type: 'button', class: m === model ? 'mm-card on' : 'mm-card', onclick: () => { open(false); current.focus(); onModel(m.id); } }, ...lines(m));
    const all = can(mode);
    const [here, gone] = [all.filter(installed), all.filter((m) => !installed(m))];
    list.replaceChildren(...here.map(row), ...(gone.length
      ? [h('details', { class: 'mm-gone', open: here.length === 0 || (!!model && gone.includes(model)) }, h('summary', {}, t('menu.notInstalled', { n: gone.length })), ...gone.map(row))] : []));
  }

  function drawTiles() {
    const kind = kindOf(mode);
    const modes = kind ? KINDS[kind].filter((md) => can(md).length) : [];
    kindRow.classList.toggle('hidden', modes.length < 2);
    tiles.style.setProperty('--n', String(Math.min(4, modes.length)));
    // Neu gezeichnet verlöre die gerade gedrückte Kachel den Tastaturfokus
    const focus = [...tiles.children].indexOf(document.activeElement as Element) >= 0;
    tiles.replaceChildren(...modes.map((md) => {
      const off = !can(md).some(installed);
      return h('button', { type: 'button', class: `mm-tile${md === mode ? ' on' : ''}${off ? ' off' : ''}`, title: off ? t('model.notInstalled') : undefined, onclick: () => onMode(md) },
        icon(md), h('span', {}, t(MODE_KEY[md])), FRESH.includes(md) && !seen.includes(md) ? h('i', { title: t('menu.new') }) : null);
    }));
    if (focus) tiles.querySelector<HTMLElement>('.on')?.focus();
  }

  current.addEventListener('click', () => open(!isOpen()));
  card.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); open(false); return current.focus(); }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const stops = [current, ...list.querySelectorAll<HTMLElement>('button, summary')].filter((x) => x.offsetParent !== null);
    const i = stops.indexOf(document.activeElement as HTMLElement);
    stops[Math.min(stops.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  });
  card.addEventListener('focusout', (e) => { if (isOpen() && e.relatedTarget && !card.contains(e.relatedTarget as Node)) open(false); });
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !card.contains(e.target as Node)) open(false); });

  function draw() {
    if (!model) return;
    const state = JSON.stringify([mode, model.id, seen, models.map(installed)]);
    if (state !== drawn) {
      drawn = state;
      drawTiles();
      current.replaceChildren(...lines(model));
      if (isOpen()) drawList();
    }
    for (const [el, m] of stamps) {
      if (!card.contains(el)) stamps.delete(el);
      else el.textContent = stamp(m);
    }
  }

  return {
    head, card,
    show(md, m, from) {
      if (md !== mode || m !== model) open(false);
      mode = md;
      model = m;
      if (FRESH.includes(md) && !seen.includes(md)) {
        seen.push(md);
        try {
          localStorage.setItem(SEEN, seen.join(','));
        } catch {
          // nur Bequemlichkeit
        }
      }
      const kind = kindOf(md === 'prompt' ? from ?? md : md);
      tabs.forEach((b, i) => b.classList.toggle('on', kinds[i] === kind));
      card.classList.toggle('hidden', md === 'prompt');
      draw();
    },
    refresh: draw,
  };
}
