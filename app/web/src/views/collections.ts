import type { CollectionInfo, CollectionRef, Generation, ProjectInfo, SseEvent } from '@brennglas/shared';
import { api, GENS_DRAG, imageUrl, projectThumbUrl } from '../api.ts';
import { h } from '../dom.ts';
import { lang, t } from '../i18n.ts';
import { openMenu } from './gallery.ts';

/** Projekte in der rechten Spalte (→ 016-plan_projekte): Liste, offenes Projekt und „Neues kommt in“. Die Kacheln darin legt die Galerie an. */
export type CollFilter = '' | 'image' | 'video' | 'music' | 'work';
export interface Collections {
  el: HTMLElement;
  /** Platz für die Raster des offenen Projekts. */
  body: HTMLElement;
  /** Zeile „Neues kommt in“ über den Reitern. */
  target: HTMLElement;
  count: HTMLElement;
  openId(): string | null;
  kind(): CollFilter;
  /** Projekt geöffnet, gewechselt, geschlossen oder anders gefiltert. */
  onOpen(fn: () => void): void;
  close(): void;
  load(): Promise<void>;
  onEvent(ev: SseEvent): void;
  /** Einträge fürs Kontextmenü; done nach dem Hinzufügen, inOpen = aus dem offenen Projekt aufgerufen. */
  menu(gens: Generation[], done: () => void, inOpen: boolean): HTMLElement[];
  active(): CollectionInfo | null;
}

const DST_KEY = 'brennglas.copyDst';
const NEW = '+';

/** Datum wie „heute 18:20“ oder „22.12.“. */
function when(v: string | number): string {
  const d = new Date(v);
  const today = new Date().toDateString() === d.toDateString();
  return today ? `${t('coll.today')} ${d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleDateString(lang, { day: '2-digit', month: '2-digit', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}

export function collections(openWork: (p: ProjectInfo) => void): Collections {
  let list: CollectionInfo[] = [];
  let works: ProjectInfo[] = [];
  let cur: string | null = null;
  let kind: CollFilter = '';
  let opened: () => void = () => {};
  const active = () => list.find((c) => c.active) ?? null;
  const current = () => list.find((c) => c.id === cur) ?? null;

  const count = h('span');
  const err = h('p', { class: 'form-error coll-err' });
  const run = async (job: Promise<unknown>): Promise<boolean> => {
    err.textContent = '';
    try {
      await job;
      return true;
    } catch (e) {
      err.textContent = (e as Error).message;
      return false;
    }
  };
  const take = (r: { collections: CollectionInfo[] }) => { list = r.collections; draw(); };

  /** Namensfeld: Enter oder Verlassen übernimmt, Escape oder leer verwirft. */
  function nameField(value: string, put: (name: string) => void, cancel: () => void): HTMLInputElement {
    const input = h('input', { type: 'text', class: 'coll-name-input', maxlength: 80, placeholder: t('coll.namePh'), value });
    let over = false;
    const finish = (ok: boolean) => {
      if (over) return;
      over = true;
      const name = input.value.trim();
      if (ok && name && name !== value) put(name);
      else cancel();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    // im Kontextmenü auf ein anderes Projekt: das Menü bliebe sonst nicht bis zum Klick offen
    input.addEventListener('blur', (e) => { if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest('.ctx-menu'))) finish(true); });
    input.addEventListener('click', (e) => e.stopPropagation());
    return input;
  }
  /** Anlegen macht es zugleich aktiv; items kommen gleich hinein. */
  const create = (name: string, items: CollectionRef[] = []) => run(api.createCollection(name).then(async (r) => {
    take(r);
    if (items.length) take(await api.addToCollection(r.id, items));
  }));

  // Ziehen auf eine Karte oder auf „Neues kommt in“
  function dropTo(el: HTMLElement, id: () => string | null) {
    const ok = (e: DragEvent) => !!e.dataTransfer?.types.includes(GENS_DRAG) && id() !== null;
    el.addEventListener('dragover', (e) => {
      if (!ok(e)) return;
      e.preventDefault();
      el.classList.add('drop');
    });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove('drop'); });
    el.addEventListener('drop', (e) => {
      el.classList.remove('drop');
      const to = id();
      if (!ok(e) || to === null) return;
      e.preventDefault();
      let ids: unknown;
      try {
        ids = JSON.parse(e.dataTransfer?.getData(GENS_DRAG) ?? '');
      } catch {
        return;
      }
      if (Array.isArray(ids)) void run(api.addToCollection(to, ids.filter((x) => typeof x === 'string').map((x) => ({ kind: 'gen', id: x }))).then(take));
    });
  }

  const select = h('select', { class: 'coll-select' });
  const row = h('div', { class: 'coll-target' }, h('span', { class: 'lbl' }, t('coll.target')), select);
  // Fehler hier oben: der Reiter „Projekte“ ist beim Anlegen und Zuordnen oft zu
  const target = h('div', {}, row, err);
  dropTo(row, () => active()?.id ?? null);
  select.addEventListener('change', () => {
    if (select.value !== NEW) return void run(api.activateCollection(select.value || null).then(take)).then((ok) => { if (!ok) draw(); });
    const field = nameField('', (name) => { field.replaceWith(select); void create(name).then(drawTarget); }, () => { field.replaceWith(select); drawTarget(); });
    select.replaceWith(field);
    field.focus();
  });
  let drawn = '';
  function drawTarget() {
    const a = active();
    // unverändert nicht neu bauen, die Liste könnte gerade aufgeklappt sein
    const now = JSON.stringify(list.map((c) => [c.id, c.name, c.active]).sort());
    if (now === drawn && select.value === (a?.id ?? '')) return;
    drawn = now;
    select.replaceChildren(h('option', { value: '' }, t('coll.none')), ...list.map((c) => h('option', { value: c.id }, c.name)), h('option', { value: NEW }, `+ ${t('coll.new')}`));
    select.value = a?.id ?? '';
    select.classList.toggle('on', !!a);
  }

  const counts = (c: CollectionInfo) => (['image', 'video', 'music', 'cut', 'edit'] as const).filter((k) => c.counts[k])
    .map((k) => `${c.counts[k]} ${t(c.counts[k] === 1 ? `coll.one.${k}` : `coll.many.${k}`)}`).join(' · ') || t('coll.nothing');
  function card(c: CollectionInfo): HTMLElement {
    const el = h('button', { type: 'button', class: `coll-card${c.active ? ' on' : ''}`, onclick: () => open(c.id) },
      h('span', { class: `coll-covers n${c.covers.length}` }, ...c.covers.map((v) =>
        h('img', { src: v.kind === 'gen' ? imageUrl(v.id, 'thumb') : projectThumbUrl(v.id, v.updated ?? 0), alt: '', loading: 'lazy', draggable: 'false' }))),
      h('span', { class: 'coll-head' }, h('strong', {}, c.name), c.active ? h('em', {}, t('coll.active')) : null),
      h('span', { class: 'coll-info' }, counts(c)), h('span', { class: 'coll-date' }, when(c.updated)));
    dropTo(el, () => c.id);
    return el;
  }
  const cards = h('div', { class: 'coll-cards' });
  const newBtn = h('button', { type: 'button', class: 'coll-new', onclick: () => {
    const field = nameField('', (name) => { field.replaceWith(newBtn); void create(name); }, () => field.replaceWith(newBtn));
    newBtn.replaceWith(field);
    field.focus();
  } }, `+ ${t('coll.new')}`);
  const overview = h('div', { class: 'gal-col' }, newBtn, h('div', { class: 'gal-scroll' }, cards));

  // Offenes Projekt
  const title = h('strong', { class: 'coll-title' });
  const chips = h('div', { class: 'coll-chips' });
  const copyBox = h('div', { class: 'coll-copy hidden' });
  const workBox = h('div', { class: 'coll-works' });
  const body = h('div', {});
  const inside = h('div', { class: 'gal-col hidden' },
    h('div', { class: 'coll-bar' }, h('button', { type: 'button', class: 'icon', title: t('coll.back'), onclick: () => close() }, '←'), title,
      h('button', { type: 'button', class: 'icon', title: t('coll.more'), onclick: more }, '⋯')),
    copyBox, chips, h('div', { class: 'gal-scroll' }, workBox, body));
  const entry = (text: string, fn: () => void, cls = '') => h('button', { type: 'button', class: cls, onclick: fn }, text);

  function more(e: Event) {
    const c = current();
    if (!c) return;
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const del = entry(t('coll.delete'), () => {}, 'warn');
    del.addEventListener('click', (x) => {
      if (del.dataset.armed) return void run(api.deleteCollection(c.id).then(take));
      // zweiter Klick statt Dialog; das Menü bleibt dafür offen
      x.stopPropagation();
      del.dataset.armed = '1';
      del.textContent = t('coll.deleteConfirm');
    });
    openMenu(r.right - 220, r.bottom + 2, [
      entry(t(c.active ? 'coll.deactivate' : 'coll.activate'), () => void run(api.activateCollection(c.active ? null : c.id).then(take))),
      entry(t('coll.rename'), () => {
        const field = nameField(c.name, (name) => { field.replaceWith(title); void run(api.renameCollection(c.id, name).then(take)); }, () => field.replaceWith(title));
        title.replaceWith(field);
        field.focus();
        field.select();
      }),
      entry(t('coll.copy'), () => copyForm(c.id)), del,
    ]);
  }

  let copying: { id: string; line: HTMLElement } | null = null;
  /** Ein Formular je Projekt: läuft das Kopieren, übersteht es Schließen und Wechseln samt Ergebnis. */
  const copyForms = new Map<string, HTMLElement[]>();
  function showCopy(id: string) {
    const form = copyForms.get(id);
    copyBox.replaceChildren(...(form ?? []));
    copyBox.classList.toggle('hidden', !form);
  }
  function copyForm(id: string) {
    if (copying?.id === id) return showCopy(id);
    let last = '';
    try {
      last = localStorage.getItem(DST_KEY) ?? '';
    } catch {
      // nur Bequemlichkeit
    }
    const dst = h('input', { type: 'text', placeholder: t('coll.copyPh'), value: last, spellcheck: 'false' });
    const line = h('p', { class: 'cut-hint' }, t('coll.copyHint'));
    const go = h('button', { type: 'button', class: 'button ghost' }, t('coll.copyGo'));
    const start = () => {
      if (!dst.value.trim() || go.disabled) return;
      go.disabled = true;
      line.classList.remove('bad');
      line.textContent = t('coll.copying');
      copying ??= { id, line };
      void api.copyCollection(id, dst.value.trim(), lang).then((r) => {
        try {
          localStorage.setItem(DST_KEY, dst.value.trim());
        } catch {
          // nur Bequemlichkeit
        }
        line.replaceChildren(t('coll.copied', { n: r.copied, folder: r.folder }), r.kept ? ` ${t('coll.kept', { n: r.kept })}` : '',
          ...(r.missing.length ? [h('span', { class: 'bad' }, ` ${t('coll.missing', { n: r.missing.length, names: r.missing.join(', ') })}`)] : []));
      }, (e: Error) => {
        line.textContent = e.message;
        line.classList.add('bad');
      }).finally(() => { go.disabled = false; if (copying?.line === line) copying = null; if (cur === id) showCopy(id); });
    };
    go.addEventListener('click', start);
    dst.addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });
    copyForms.set(id, [h('div', { class: 'coll-copyrow' }, dst, go,
      h('button', { type: 'button', class: 'button ghost', title: t('coll.close'), onclick: () => { copyBox.classList.add('hidden'); if (copying?.line !== line) copyForms.delete(id); } }, '×')), line]);
    showCopy(id);
    dst.focus();
  }

  function drawChips() {
    const all: [CollFilter, string][] = [['', t('coll.all')], ['image', t('coll.images')], ['video', t('coll.videos')], ['music', t('coll.music')], ['work', t('coll.works')]];
    chips.replaceChildren(...all.map(([k, text]) => h('button', { type: 'button', class: `chip${k === kind ? ' on' : ''}`, onclick: () => {
      if (k === kind) return;
      kind = k;
      drawChips();
      drawWorks();
      opened();
    } }, text)));
  }
  function drawWorks() {
    const rows = (k: ProjectInfo['kind'], head: string) => {
      const own = works.filter((w) => w.kind === k);
      return own.length ? [h('h3', {}, head), ...own.map((w) => h('div', { class: 'coll-work' },
        w.thumb ? h('img', { src: projectThumbUrl(w.id, w.updated), alt: '' }) : h('span', { class: 'coll-nothumb' }),
        h('span', { class: 'coll-worktext' }, h('strong', { title: w.name }, w.name), h('span', { class: 'coll-info' }, w.broken ? t('proj.broken') : when(w.updated))),
        w.broken ? null : h('button', { type: 'button', class: 'button ghost', onclick: () => openWork(w) }, t('proj.open')),
        h('button', { type: 'button', class: 'button ghost', title: t('coll.takeOut'), onclick: () => {
          if (cur) void run(api.removeFromCollection(cur, [{ kind: 'work', id: w.id }]).then(take).then(loadWorks));
        } }, '×')))] : [];
    };
    workBox.classList.toggle('hidden', kind !== '' && kind !== 'work');
    const all = [...rows('cut', t('coll.cuts')), ...rows('image', t('coll.edits'))];
    workBox.replaceChildren(...(all.length || kind !== 'work' ? all : [h('p', { class: 'empty-note' }, t('coll.noWorks'))]));
  }
  async function loadWorks() {
    const id = cur;
    if (!id) return;
    const got = await api.collectionWorks(id).catch(() => null);
    if (id !== cur || !got) return;
    works = got;
    drawWorks();
  }

  function draw() {
    // offen und inzwischen gelöscht (auch von Claude oder in einem anderen Tab)
    if (cur && !current()) return close();
    count.textContent = String(list.length);
    drawTarget();
    cards.replaceChildren(...(list.length ? list.map(card) : [h('p', { class: 'cut-hint' }, t('coll.intro'))]));
    title.textContent = current()?.name ?? '';
  }
  function open(id: string) {
    cur = id;
    kind = '';
    works = [];
    err.textContent = '';
    showCopy(id);
    overview.classList.add('hidden');
    inside.classList.remove('hidden');
    title.textContent = current()?.name ?? '';
    drawChips();
    drawWorks();
    void loadWorks();
    opened();
  }
  function close() {
    if (cur === null) return;
    cur = null;
    overview.classList.remove('hidden');
    inside.classList.add('hidden');
    draw();
    opened();
  }
  async function load() {
    const got = await api.collections().catch(() => null);
    if (got) take({ collections: got });
    await loadWorks();
  }

  let wait: number | undefined;
  function onEvent(ev: SseEvent) {
    if (ev.type === 'copy' && copying?.id === ev.id) copying.line.textContent = t('coll.copyStep', { done: ev.done, total: ev.total });
    // Anzahl und Titelbilder ändern sich auch mit fertigen und gelöschten Einträgen; viele Meldungen auf einmal holen die Liste nur einmal
    if (ev.type !== 'collections' && !(list.length && (ev.type === 'done' || ev.type === 'deleted'))) return;
    wait ??= window.setTimeout(() => { wait = undefined; void load(); }, 200);
  }

  function menu(gens: Generation[], done: () => void, inOpen: boolean): HTMLElement[] {
    const items: CollectionRef[] = gens.map((g) => ({ kind: 'gen', id: g.id }));
    const act = (job: () => Promise<{ collections: CollectionInfo[] }>) => () => void run(job().then(take)).then((ok) => { if (ok) done(); });
    const add = entry(`+ ${t('coll.new')}`, () => {}, 'sub new');
    add.addEventListener('click', (e) => {
      e.stopPropagation();
      const shut = () => document.body.click();
      const field = nameField('', (name) => { void create(name, items).then((ok) => { if (ok) done(); }); shut(); }, shut);
      add.replaceWith(field);
      field.focus();
    });
    const here = inOpen && cur && gens.some((g) => g.collections.includes(cur as string)) ? cur : null;
    return [
      ...(here ? [entry(t('coll.takeOut'), act(() => api.removeFromCollection(here, items)))] : []),
      h('span', { class: 'ctx-head' }, t('coll.toHead')),
      // Haken = liegt schon darin; dann nimmt der Klick wieder heraus
      ...list.map((c) => {
        const all = gens.every((g) => g.collections.includes(c.id));
        return entry(`${all ? '✓ ' : ''}${c.name}`, act(() => (all ? api.removeFromCollection(c.id, items) : api.addToCollection(c.id, items))), 'sub');
      }), add,
    ];
  }

  drawTarget();
  drawChips();
  const el = h('div', { class: 'coll gal-col' }, overview, inside);
  return { el, body, target, count, openId: () => cur, kind: () => kind, onOpen: (fn) => { opened = fn; }, close, load, onEvent, menu, active };
}
