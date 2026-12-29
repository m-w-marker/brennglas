import type { Generation, GenerationFilter, SseEvent } from '@brennglas/shared';
import { api, GEN_DRAG, GENS_DRAG, imageUrl, MUSIC_DRAG } from '../api.ts';
import { h } from '../dom.ts';
import { lang, t } from '../i18n.ts';
import type { Collections } from './collections.ts';

export interface Gallery {
  el: HTMLElement;
  load(): Promise<void>;
  onEvent(ev: SseEvent): void;
  select(id: string | null): void;
  /** Nach SSE-Wiederverbindung: offene Kacheln und verpasste neue Einträge nachholen. */
  resync(): void;
  /** Positionen im Schnitt je Video-ID, als Nummer auf der Kachel. */
  setMarks(marks: Map<string, string>): void;
}

/** Workflows je Art und Modell für die Filter; was nicht unter video oder music steht, gilt als Bild. */
export interface GalleryGroups {
  video: string[];
  music: string[];
  models: { id: string; label: string; workflows: string[] }[];
}

const FILTER_KEY = 'brennglas.galFilter';

function readFilter(): { kind: string; model: string } {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FILTER_KEY) ?? '{}');
    const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    return { kind: ['image', 'video', 'music'].includes(o.kind as string) ? (o.kind as string) : '', model: typeof o.model === 'string' ? o.model : '' };
  } catch {
    return { kind: '', model: '' };
  }
}

const FOLDER_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6h6l2 2h10v11H3z"/></svg>';

const menu = h('div', { class: 'ctx-menu hidden' });
document.addEventListener('click', () => menu.classList.add('hidden'));
/** Escape schließt nur das Menü, nicht zugleich die Auswahl. */
let menuWasOpen = false;
document.addEventListener('keydown', (e) => {
  menuWasOpen = !menu.classList.contains('hidden');
  if (e.key === 'Escape') menu.classList.add('hidden');
});
/** Kontextmenü an einer Stelle; ein Klick daneben oder auf einen Eintrag schließt es. */
export function openMenu(x: number, y: number, entries: (HTMLElement | null)[]): void {
  document.body.append(menu);
  menu.replaceChildren(...entries.filter((e) => e !== null));
  menu.classList.remove('hidden');
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
}

/** Laufend: abbrechen. Sonst löschen, mit zweitem Klick als Bestätigung statt Dialog. */
function tileX(g: Generation): HTMLElement {
  const open = g.status === 'queued' || g.status === 'running';
  const x = h('button', { type: 'button', class: 'tile-x', title: t(open ? 'gal.cancel' : 'gal.delete') }, '×');
  let armed: number | undefined;
  x.addEventListener('click', () => {
    if (open) return void api.cancel(g.id).catch((e: Error) => { x.title = e.message; });
    if (armed === undefined) {
      x.classList.add('arm');
      x.textContent = t('gal.deleteConfirm');
      armed = window.setTimeout(() => { armed = undefined; x.classList.remove('arm'); x.textContent = '×'; }, 3000);
      return;
    }
    clearTimeout(armed);
    x.disabled = true;
    // Ein Projekt nutzt den Eintrag: sagen wo, ein weiterer Klick löscht trotzdem
    const force = x.dataset.force === '1';
    api.remove(g.id, force).catch((e: Error & { inProject?: boolean; projects?: string[] }) => {
      x.disabled = false;
      if (e.inProject && !force) {
        x.dataset.force = '1';
        x.title = t('gal.inProject', { e: e.message });
        // die Namen sichtbar auf der Kachel, nicht nur im Tooltip (→ P-06)
        const names = (e.projects ?? []).map((n) => (lang === 'de' ? `„${n}“` : `“${n}”`)).join(', ');
        x.textContent = t('gal.usedIn', { names });
        armed = window.setTimeout(() => { armed = undefined; delete x.dataset.force; x.classList.remove('arm'); x.textContent = '×'; x.title = t('gal.delete'); }, 8000);
        return;
      }
      x.title = e.message;
      x.textContent = '!';
    });
  });
  return x;
}

interface GridOptions {
  filter(): GenerationFilter;
  /** Raster, in das der Eintrag gehört (im Projekt eins je Art). */
  into(g: Generation): HTMLElement;
  limit: number;
  badges: Map<string, string>;
  onPick(g: Generation): void;
  context(e: MouseEvent, g: Generation): void;
  /** Auswahl geändert (Strg- und Umschalt-Klick). */
  onChosen(ids: string[]): void;
  onCount(n: number): void;
}

/** Kacheln mit Nachladen, Meldungen und Mehrfachauswahl; Galerie und offenes Projekt haben je eins. */
function tileGrid(o: GridOptions) {
  const items = new Map<string, Generation>();
  const tiles = new Map<string, HTMLElement>();
  const chosen = new Set<string>();
  /** Ausgangspunkt für Umschalt-Klick. */
  let anchor: string | null = null;
  let marks = new Map<string, string>();
  let cursor: number | null = null;
  let selected: string | null = null;
  let loadToken = 0;
  const markEl = (id: string) => (marks.has(id) ? h('span', { class: 'cut-mark' }, marks.get(id) ?? '') : null);
  const empty = h('p', { class: 'empty-note hidden' }, t('gal.empty'));
  const more = h('button', { type: 'button', class: 'more hidden', onclick: () => {
    // Doppelklick holte sonst dieselbe Seite zweimal
    more.disabled = true;
    void page().catch(() => {}).finally(() => { more.disabled = false; });
  } }, t('gal.more'));

  const matches = (g: Generation) => {
    const f = o.filter();
    if (f.collection && !g.collections.includes(f.collection)) return false;
    if (f.workflows && !f.workflows.includes(g.workflow)) return false;
    if (f.notWorkflows?.includes(g.workflow)) return false;
    if (f.favorite && !g.favorite) return false;
    const q = f.q?.trim().toLowerCase();
    return !q || g.prompt.toLowerCase().includes(q) || (g.expandedPrompt ?? '').toLowerCase().includes(q);
  };

  function choose(ids: Iterable<string>) {
    chosen.clear();
    for (const id of ids) if (tiles.has(id)) chosen.add(id);
    for (const [id, el] of tiles) el.classList.toggle('chosen', chosen.has(id));
    o.onChosen([...chosen]);
  }
  /** Strg wählt dazu oder ab, Umschalt den Bereich; ein einfacher Klick hebt die Auswahl auf und öffnet wie immer. */
  function click(e: MouseEvent, g: Generation) {
    if (e.shiftKey && anchor && tiles.has(anchor)) {
      const order = [...tiles].sort(([, a], [, b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map(([id]) => id);
      const [a, b] = [order.indexOf(anchor), order.indexOf(g.id)].sort((x, y) => x - y) as [number, number];
      return choose([...(e.ctrlKey || e.metaKey ? chosen : []), ...order.slice(a, b + 1)]);
    }
    anchor = g.id;
    if (e.ctrlKey || e.metaKey || e.shiftKey) return choose(chosen.has(g.id) ? [...chosen].filter((x) => x !== g.id) : [...chosen, g.id]);
    if (chosen.size) choose([]);
    o.onPick(g);
  }

  function tile(g: Generation): HTMLElement {
    const inner = g.status === 'done'
      ? h('img', { src: imageUrl(g.id, 'thumb'), alt: g.prompt, loading: 'lazy' })
      : h('span', { class: `ph ${g.status}` }, g.status === 'error' ? t('gal.error') : g.status === 'cancelled' ? t('gal.cancelled') : '…');
    // Fertige Bilder lassen sich als Referenz in die Bildleiste ziehen
    // Serie: gemeinsamer Akzentstrich, Farbe aus der Serien-ID, damit zwei Serien nebeneinander unterscheidbar sind
    const hue = g.series ? [...g.series.id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 0) : 0;
    return h('div', {
      class: `tile${g.id === selected ? ' sel' : ''}${chosen.has(g.id) ? ' chosen' : ''}${g.series ? ' in-series' : ''}`, draggable: g.status === 'done',
      style: g.series ? `--series: hsl(${hue} 70% 60%)` : undefined,
      ondragstart: (e: Event) => {
        const d = (e as DragEvent).dataTransfer;
        d?.setData(GEN_DRAG, g.id);
        if (g.audio) d?.setData(MUSIC_DRAG, g.id);
        d?.setData(GENS_DRAG, JSON.stringify(chosen.has(g.id) ? [...chosen] : [g.id]));
      },
      oncontextmenu: (e: Event) => o.context(e as MouseEvent, items.get(g.id) ?? g),
    }, h('button', { type: 'button', class: 'tile-hit', title: g.prompt, onclick: (e: Event) => click(e as MouseEvent, items.get(g.id) ?? g) }, inner), markEl(g.id),
    g.favorite ? h('span', { class: 'badge' }, '★') : null,
    g.series ? h('span', { class: 'series', title: t('gal.series') }, `${g.series.index}/${g.series.size}`) : null, h('span', { class: 'kind' }, `${g.video ? '▶ ' : g.audio ? '♪ ' : ''}${o.badges.get(g.workflow) ?? g.workflow}`), tileX(g));
  }

  function counted() {
    o.onCount(items.size);
    empty.classList.toggle('hidden', items.size > 0);
  }

  function remove(id: string) {
    tiles.get(id)?.remove();
    tiles.delete(id);
    items.delete(id);
    if (chosen.has(id)) choose([...chosen]);
    counted();
  }

  function upsert(g: Generation, top: boolean) {
    if (!matches(g)) return remove(g.id);
    items.set(g.id, g);
    const fresh = tile(g);
    const old = tiles.get(g.id);
    if (old) old.replaceWith(fresh);
    else if (top) o.into(g).prepend(fresh);
    else o.into(g).append(fresh);
    tiles.set(g.id, fresh);
    counted();
  }

  /** Älteres (ins Projekt geholt) gehört an seine Stelle; was hinter dem Geladenen liegt, bringt „Mehr“. */
  async function place(id: string) {
    const token = loadToken;
    const g = await api.generation(id).catch(() => null);
    if (!g || token !== loadToken || tiles.has(id) || !matches(g)) return;
    const older = [...o.into(g).children].find((el) => { const x = [...tiles].find(([, y]) => y === el); return x && (items.get(x[0])?.createdAt ?? '') < g.createdAt; });
    if (!older && cursor !== null) return;
    upsert(g, false);
    older?.before(tiles.get(id) as HTMLElement);
  }

  function select(id: string | null) {
    if (selected) tiles.get(selected)?.classList.remove('sel');
    selected = id;
    if (id) tiles.get(id)?.classList.add('sel');
  }

  async function page() {
    const token = loadToken;
    const p = await api.generations(cursor, o.filter(), o.limit);
    if (token !== loadToken) return; // Filter hat sich inzwischen geändert
    for (const g of p.items) upsert(g, false);
    cursor = p.nextCursor;
    more.classList.toggle('hidden', cursor === null);
    counted();
  }

  function clear() {
    loadToken++;
    for (const el of tiles.values()) el.remove();
    items.clear();
    tiles.clear();
    choose([]);
    cursor = null;
    more.classList.add('hidden');
    o.onCount(0);
  }

  async function reload() {
    clear();
    await page();
  }

  async function refresh(id: string) {
    const token = loadToken;
    try {
      const g = await api.generation(id);
      if (token === loadToken) upsert(g, !tiles.has(id));
    } catch {
      // Eintrag weg oder Backend kurz aus – die nächste Meldung holt es nach
    }
  }

  function onEvent(ev: SseEvent) {
    if (ev.type === 'deleted') remove(ev.id);
    else if (ev.type === 'done') upsert(ev.generation, !tiles.has(ev.generation.id));
    else if (ev.type === 'status' || ev.type === 'error') void refresh(ev.id);
    else if (ev.type === 'favorite') {
      const g = items.get(ev.id);
      if (g) upsert({ ...g, favorite: ev.favorite }, false);
      else if (ev.favorite) void refresh(ev.id);
    } else if (ev.type === 'collections' && ev.members) {
      const here = o.filter().collection;
      for (const [id, collections] of Object.entries(ev.members)) {
        const g = items.get(id);
        if (g) items.set(id, { ...g, collections });
        if (!here) continue;
        if (g && !collections.includes(here)) remove(id);
        else if (!g && collections.includes(here)) void place(id);
      }
    }
  }

  function resync() {
    for (const g of items.values()) if (g.status === 'queued' || g.status === 'running') void refresh(g.id);
    const token = loadToken;
    void api.generations(null, o.filter(), 20).then((p) => {
      if (token === loadToken) for (const g of [...p.items].reverse()) if (!tiles.has(g.id)) upsert(g, true);
    }).catch(() => {});
  }

  function setMarks(m: Map<string, string>) {
    marks = m;
    for (const [id, el] of tiles) {
      el.querySelector('.cut-mark')?.remove();
      const n = markEl(id);
      if (n) el.append(n);
    }
  }

  return { empty, more, page, reload, clear, onEvent, resync, select, setMarks, choose, chosen: () => [...chosen], get: (id: string) => items.get(id) };
}

export function gallery(
  onPick: (g: Generation) => void, badges: Map<string, string>, figs: { el: HTMLElement; count: HTMLElement } | null = null,
  onCut: ((g: Generation) => void) | null = null,
  groups: GalleryGroups = { video: [], music: [], models: [] },
  colls: Collections | null = null,
): Gallery {
  let filter: GenerationFilter = {};
  type Grid = ReturnType<typeof tileGrid>;

  /** Rechtsklick: in den Schnitt oder zu einem Projekt; gehört die Kachel zur Auswahl, gilt es für alle gewählten. */
  function context(of: Grid, e: MouseEvent, g: Generation) {
    const cutBtn = onCut && g.status === 'done'
      ? h('button', { type: 'button', onclick: () => onCut(of.get(g.id) ?? g) }, t('cut.addTo')) : null;
    if (!colls && !cutBtn) return;
    e.preventDefault();
    const ids = of.chosen().includes(g.id) ? of.chosen() : [g.id];
    const list = ids.flatMap((id) => of.get(id) ?? []);
    openMenu(e.clientX, e.clientY, [cutBtn, ...(colls?.menu(list, () => { if (ids.length > 1) of.choose([]); }, of === inside) ?? [])]);
  }
  /** Leiste zur Auswahl; „Zum Projekt …“ öffnet dasselbe Menü wie der Rechtsklick. */
  function chosenBar() {
    const n = h('span', { class: 'chip on' });
    let grid: Grid | null = null;
    const el = h('div', { class: 'gal-chosen hidden' }, n,
      h('button', { type: 'button', class: 'chip', onclick: (e: Event) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        e.stopPropagation();
        if (grid && colls) openMenu(r.left, r.bottom + 2, colls.menu(grid.chosen().flatMap((id) => grid?.get(id) ?? []), () => grid?.choose([]), grid === inside));
      } }, t('coll.to')),
      h('button', { type: 'button', class: 'chip', title: t('gal.unchoose'), onclick: () => grid?.choose([]) }, '×'));
    return { el, bind: (g: Grid) => { grid = g; }, set: (ids: string[]) => {
      n.textContent = t('gal.chosen', { n: ids.length });
      el.classList.toggle('hidden', ids.length === 0);
    } };
  }

  const grid = h('div', { class: 'grid' });
  const count = h('span');
  const bar = chosenBar();
  const main: Grid = tileGrid({
    filter: () => filter, into: () => grid, limit: 40, badges, onPick, context: (e, g) => context(main, e, g),
    onChosen: bar.set, onCount: (n) => { count.textContent = String(n); },
  });
  bar.bind(main);
  const { reload } = main;
  let selected: string | null = null;
  const search = h('input', { type: 'search', placeholder: t('gal.search'), class: 'search' });
  const favBtn = h('button', { type: 'button', class: 'icon fav-filter', title: t('gal.favOnly') }, '★');
  const folderBtn = h('button', { type: 'button', class: 'icon folder', title: t('gal.folder') });
  folderBtn.innerHTML = FOLDER_SVG;
  folderBtn.addEventListener('click', () => void api.openFolder(selected ?? undefined).catch(() => {}));

  // Art und Modell: gemerkt über den Neustart, gefiltert im Backend (sonst blieben Seiten fast leer)
  const opt = (value: string, text: string) => h('option', { value }, text);
  const kindSel = h('select', { class: 'gal-select' }, opt('', t('gal.allKinds')), opt('image', t('gal.images')), opt('video', t('gal.videos')),
    ...(groups.music.length ? [opt('music', t('gal.music'))] : []));
  const modelSel = h('select', { class: 'gal-select' });
  const used = new Set<string>();
  const saved = readFilter();
  kindSel.value = saved.kind;
  let modelId = saved.model;
  function fillModels() {
    const list = groups.models.filter((m) => m.id === modelId || m.workflows.some((w) => used.has(w)));
    modelSel.replaceChildren(opt('', t('gal.allModels')), ...list.map((m) => opt(m.id, m.label)));
    modelSel.value = modelId;
  }
  function applyGroups() {
    const only = kindSel.value === 'video' ? groups.video : kindSel.value === 'music' ? groups.music : null;
    const noImage = [...groups.video, ...groups.music];
    let wf = groups.models.find((m) => m.id === modelId)?.workflows;
    let not: string[] | undefined;
    if (only) wf = wf ? wf.filter((w) => only.includes(w)) : only;
    if (kindSel.value === 'image') {
      if (wf) wf = wf.filter((w) => !noImage.includes(w));
      else not = noImage;
    }
    filter = { ...filter, workflows: wf, notWorkflows: not };
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify({ kind: kindSel.value, model: modelId }));
    } catch {
      // ohne Speicher gilt die Auswahl nur bis zum Neuladen
    }
  }
  fillModels();
  applyGroups();
  kindSel.addEventListener('change', () => { applyGroups(); void reload(); });
  modelSel.addEventListener('change', () => { modelId = modelSel.value; applyGroups(); void reload(); });
  void api.usedWorkflows().then((list) => { list.forEach((w) => used.add(w)); fillModels(); }).catch(() => {});

  let debounce = 0;
  search.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = window.setTimeout(() => {
      filter = { ...filter, q: search.value.trim() || undefined };
      void reload();
    }, 250);
  });
  favBtn.addEventListener('click', () => {
    filter = { ...filter, favorite: !filter.favorite || undefined };
    favBtn.classList.toggle('on', !!filter.favorite);
    void reload();
  });

  // Offenes Projekt: eigenes Raster je Art, damit die Galerie dahinter Filter und Stelle behält
  const section = (key: Parameters<typeof t>[0]) => {
    const g = h('div', { class: 'grid' });
    return { grid: g, el: h('div', { class: 'coll-section' }, h('h3', {}, t(key)), g) };
  };
  const parts = { video: section('coll.videos'), music: section('coll.music'), image: section('coll.images') };
  const kindOf = (wf: string): keyof typeof parts => (groups.video.includes(wf) ? 'video' : groups.music.includes(wf) ? 'music' : 'image');
  const collBar = chosenBar();
  const inside: Grid | null = colls && tileGrid({
    filter: () => {
      const k = colls.kind();
      const id = colls.openId() ?? '';
      if (k === 'image') return { collection: id, notWorkflows: [...groups.video, ...groups.music] };
      return k === 'video' || k === 'music' ? { collection: id, workflows: groups[k] } : { collection: id };
    },
    into: (g) => parts[kindOf(g.workflow)].grid, limit: 200, badges, onPick, context: (e, g) => { if (inside) context(inside, e, g); },
    onChosen: collBar.set, onCount: () => {},
  });
  if (colls && inside) {
    collBar.bind(inside);
    colls.body.append(collBar.el, parts.video.el, parts.music.el, parts.image.el, inside.empty, inside.more);
    inside.empty.textContent = t('coll.empty');
    colls.onOpen(() => {
      const works = colls.kind() === 'work';
      for (const p of [...Object.values(parts).map((x) => x.el), inside.empty, inside.more]) p.classList.toggle('off', works);
      if (colls.openId() === null || works) inside.clear();
      else void inside.reload().catch(() => {});
    });
  }

  function onEvent(ev: SseEvent) {
    if (ev.type === 'done' && !used.has(ev.generation.workflow)) {
      used.add(ev.generation.workflow);
      fillModels();
    }
    main.onEvent(ev);
    if (colls?.openId() && colls.kind() !== 'work') inside?.onEvent(ev);
    colls?.onEvent(ev);
  }

  const images = h('div', { class: 'gal-images' }, h('div', { class: 'gal-tools' }, search, favBtn, folderBtn),
    h('div', { class: 'gal-filters' }, kindSel, modelSel), bar.el, h('div', { class: 'gal-scroll' }, grid, main.empty, main.more));
  // Reiter „Galerie | Projekte | Figuren“; ohne die anderen bleibt die schlichte Überschrift
  const tabs = [{ el: images as HTMLElement, tab: h('button', { type: 'button', class: 'gal-tab on' }, t('gal.title'), count) },
    ...(colls ? [{ el: colls.el, tab: h('button', { type: 'button', class: 'gal-tab' }, t('coll.title'), colls.count) }] : []),
    ...(figs ? [{ el: figs.el, tab: h('button', { type: 'button', class: 'gal-tab' }, t('fig.title'), figs.count) }] : [])];
  const show = (el: HTMLElement) => {
    for (const x of tabs) {
      x.el.classList.toggle('hidden', x.el !== el);
      x.tab.classList.toggle('on', x.el === el);
    }
  };
  for (const x of tabs) {
    if (x.el !== images) x.el.classList.add('hidden');
    x.tab.addEventListener('click', () => {
      // im offenen Projekt führt der Reiter zurück zur Liste
      if (x.el === colls?.el && !x.el.classList.contains('hidden')) colls.close();
      show(x.el);
    });
  }
  // Ziehen aus der Galerie: über dem Reiter „Projekte“ klappt die Liste auf, dort nehmen die Karten es an
  const collTab = tabs.find((x) => x.el === colls?.el)?.tab;
  let hover: number | undefined;
  collTab?.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(GENS_DRAG)) return;
    e.preventDefault();
    hover ??= window.setTimeout(() => { colls?.close(); show((colls as Collections).el); }, 400);
  });
  for (const ev of ['dragleave', 'drop']) collTab?.addEventListener(ev, () => { clearTimeout(hover); hover = undefined; });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menuWasOpen && !(e.target instanceof HTMLInputElement)) for (const g of [main, inside]) if (g?.chosen().length) g.choose([]);
  });

  const el = h('aside', { class: 'panel gallery' }, colls?.target,
    tabs.length > 1 ? h('div', { class: 'gal-tabs' }, ...tabs.map((x) => x.tab)) : h('h2', {}, t('gal.title'), count), ...tabs.map((x) => x.el));
  return {
    el, load: main.page, onEvent,
    select: (id) => { selected = id; main.select(id); inside?.select(id); },
    resync: () => { main.resync(); if (colls?.openId() && colls.kind() !== 'work') void inside?.reload().catch(() => {}); void colls?.load(); },
    setMarks: (m) => { main.setMarks(m); inside?.setMarks(m); },
  };
}
