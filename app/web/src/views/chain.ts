import { chainPrompt, type ChainRequest, type FieldSpec } from '@brennglas/shared';
import { shortDuration } from '../bench.ts';
import { h } from '../dom.ts';
import { lang, t, tx } from '../i18n.ts';

/** Prompt und Länge bis zum nächsten Bild; hängt am Bild, damit es beim Umsortieren und beim Modellwechsel mitzieht. */
export interface Piece {
  prompt: string;
  duration?: number;
}

export interface ChainEditor {
  el: HTMLElement;
  /** Die Bilder der Leiste haben sich geändert. */
  show(items: { url: string; next?: Piece }[]): void;
  clips(common: string): ChainRequest['clips'];
  /** Länge des Films in s. */
  seconds(): number;
  /** Zeile unter den Stücken; timeOf = Rechenzeit eines Stücks dieser Länge in ms. */
  sum(timeOf: (seconds: number) => number | null): void;
  /** Erstes Stück ohne Prompt, sonst null. */
  empty(common: string): HTMLTextAreaElement | null;
}

/** Bilderkette: zwischen je zwei Bildern ein Stück mit eigenem Prompt und eigener Länge. → plan_video_workflows Phase 3 */
export function chainEditor(length: FieldSpec | undefined, onChange: () => void, onSend: () => void): ChainEditor {
  const presets = length?.presets ?? [];
  const standard = Number(length?.default ?? 5);
  const rows = h('div', { class: 'chain-rows' });
  const total = h('p', { class: 'bar-hint' });
  interface Row { piece: Piece; el: HTMLElement; n: HTMLElement; area: HTMLTextAreaElement; len: HTMLSelectElement }
  let pieces: Row[] = [];
  /** Eine Zeile je Stück, solange es lebt: neu gebaut verlöre das Feld, in dem gerade getippt wird, den Fokus. */
  const made = new WeakMap<Piece, Row>();
  const secs = (p: Piece) => p.duration ?? standard;

  function row(piece: Piece): Row {
    const area = h('textarea', { rows: 2, class: 'chain-prompt' });
    area.addEventListener('input', () => { piece.prompt = area.value; });
    area.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSend(); });
    const len = h('select', { title: tx(length?.label) }, ...presets.map((p) => h('option', { value: String(p.value) }, tx(p.label) ?? String(p.value))));
    len.addEventListener('change', () => { piece.duration = Number(len.value); onChange(); });
    const n = h('span', { class: 'chain-n' });
    return { piece, area, len, n, el: h('div', { class: 'chain-row' }, h('div', { class: 'chain-head' }, n, len), area) };
  }

  return {
    el: h('div', { class: 'field' }, rows, total),
    show(items) {
      pieces = items.slice(0, -1).map((it, i) => {
        const piece = (it.next ??= { prompt: '' });
        const r = made.get(piece) ?? row(piece);
        made.set(piece, r);
        // Beim Modellwechsel kann die Länge fehlen (H3 kennt 4 s, LTX 3 s): dann gilt die Vorgabe
        if (!presets.some((p) => p.value === piece.duration)) delete piece.duration;
        r.n.textContent = `${i + 1} → ${i + 2}`;
        r.area.placeholder = t('chain.what', { a: i + 1, b: i + 2 });
        if (r.area.value !== piece.prompt) r.area.value = piece.prompt;
        r.len.value = String(secs(piece));
        return r;
      });
      for (const el of [...rows.children]) if (!pieces.some((r) => r.el === el)) el.remove();
      pieces.forEach((r, i) => { if (rows.children[i] !== r.el) rows.insertBefore(r.el, rows.children[i] ?? null); });
    },
    clips: (common) => pieces.map(({ piece }) => ({ prompt: chainPrompt(piece.prompt, common), duration: secs(piece) })),
    seconds: () => pieces.reduce((s, { piece }) => s + secs(piece), 0),
    sum(timeOf) {
      if (!pieces.length) { total.textContent = t('chain.need'); return; }
      const times = pieces.map(({ piece }) => timeOf(secs(piece)));
      const ms = times.every((x) => x !== null) ? times.reduce((a: number, b) => a + (b ?? 0), 0) : null;
      total.textContent = [t(pieces.length === 1 ? 'chain.one' : 'chain.sum', { n: pieces.length, s: pieces.reduce((s, { piece }) => s + secs(piece), 0) }),
        ms === null ? null : t('chain.time', { s: shortDuration(ms, lang) })].filter(Boolean).join(' · ');
    },
    empty: (common) => pieces.find(({ piece }) => !chainPrompt(piece.prompt, common))?.area ?? null,
  };
}
