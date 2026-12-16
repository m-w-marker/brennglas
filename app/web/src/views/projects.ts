import type { ProjectInfo, ProjectKind } from '@brennglas/shared';
import { api, projectExportUrl, projectThumbUrl } from '../api.ts';
import { h } from '../dom.ts';
import { lang, t } from '../i18n.ts';

/** Projektleiste für Schnitt und Bildbearbeitung (→ plan_projekte Phase 1): Name, Neu, Öffnen, Speichern, Speichern unter, automatisch sichern. */
export interface ProjectHost {
  kind: ProjectKind;
  /** Stand zum Sichern; state null = leere Fläche, wird nicht gesichert. id = Projekt, in dessen Ordner Ebenen-Pixel gehen. */
  snapshot(id: string): Promise<{ state: unknown; thumb?: string; thumbFrom?: string }>;
  load(id: string, state: unknown): Promise<void>;
  reset(): void;
  isEmpty(): boolean;
  /** Der Server vermisst genannte Dateien: beim nächsten Sichern neu hochladen. */
  missing?(names: string[]): void;
  defaultName(): string;
  /** Wartezeit nach der letzten Änderung, bis gesichert wird. */
  delay: number;
  visible(): boolean;
  /** Tastenkürzel dieses Arbeitsplatzes: Zeilen „Taste\tWirkung“, gezeigt über ⌨ ganz rechts. */
  keys?: string;
}
export interface ProjectBar {
  el: HTMLElement;
  /** Jede Änderung am Stand. */
  changed(): void;
  /** Offenes Projekt sichern und lösen: was danach kommt (aus der Galerie geöffnet), wird ein neues Projekt. false = Sichern schlug fehl, nichts ersetzen. */
  detach(): Promise<boolean>;
  /** Beim Start: zuletzt offenes Projekt laden. */
  start(): Promise<void>;
  dirty(): boolean;
  flush(): Promise<void>;
}

export function projectBar(host: ProjectHost): ProjectBar {
  const LAST = `brennglas.project.${host.kind}`;
  let cur: { id: string; name: string; stored: boolean } | null = null;
  let dirty = false;
  let timer: number | undefined;
  let chain: Promise<void> = Promise.resolve();
  let savedAt = 0;
  /** Letztes Sichern schlug fehl: Neu, Öffnen und Lösen ersetzen den Stand dann nicht, sonst wäre die Arbeit weg. */
  let failed = false;

  const nameBtn = h('button', { type: 'button', class: 'proj-name', title: t('proj.rename') });
  const state = h('span', { class: 'proj-state' });
  const err = h('span', { class: 'proj-err' });
  const panel = h('div', { class: 'proj-panel hidden' });
  const btn = (text: string, title: string, fn: () => void) => h('button', { type: 'button', class: 'button ghost', title, onclick: fn }, text);
  const openBtn = btn(`${t('proj.open')} ▾`, t('proj.open'), () => void togglePanel());
  const el = h('div', { class: 'proj-bar' },
    h('span', { class: 'lbl' }, t('proj.title')), nameBtn, state,
    btn(t('proj.new'), t('proj.new'), () => void newProject()), openBtn,
    btn(t('proj.save'), `${t('proj.save')} (Strg+S)`, () => void flush(true)),
    btn(t('proj.saveAs'), t('proj.saveAs'), () => void saveAs()), err, panel);
  if (host.keys) {
    const list = h('div', { class: 'proj-keys hidden' }, h('strong', {}, t('keys.title')),
      h('table', {}, ...host.keys.split('\n').map((row) => {
        const [k, what] = row.split('\t');
        return h('tr', {}, h('td', {}, ...(k ?? '').split(' + ').flatMap((x, n) => [...(n ? [' + '] : []), h('kbd', {}, x)])), h('td', {}, what ?? ''));
      })));
    const keysBtn = h('button', { type: 'button', class: 'button ghost proj-keysbtn', title: t('keys.title'), 'aria-label': t('keys.title') }, '⌨');
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !list.contains(e.target as Node) && e.target !== keysBtn) {
        list.classList.add('hidden');
        document.removeEventListener('pointerdown', close);
        document.removeEventListener('keydown', close);
      }
    };
    keysBtn.addEventListener('click', () => {
      const open = list.classList.toggle('hidden') === false;
      if (open) {
        document.addEventListener('pointerdown', close);
        document.addEventListener('keydown', close);
      }
    });
    el.append(keysBtn, list);
  }

  const remember = (id: string | null) => {
    try {
      if (id) localStorage.setItem(LAST, id);
      else localStorage.removeItem(LAST);
    } catch {
      // nur Bequemlichkeit
    }
  };
  const time = (ms: number) => new Date(ms).toLocaleString(lang, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  function mark() {
    nameBtn.textContent = cur?.name ?? t('proj.untitled');
    state.textContent = dirty ? '●' : savedAt ? t('proj.saved', { t: time(savedAt) }) : '';
    state.title = dirty ? t('proj.unsaved') : '';
    state.classList.toggle('dirty', dirty);
  }

  async function saveNow(): Promise<void> {
    if (!dirty && cur?.stored) return;
    if (!cur && host.isEmpty()) return;
    const target = cur ?? (cur = { id: crypto.randomUUID(), name: host.defaultName(), stored: false });
    dirty = false;
    mark();
    try {
      const snap = await host.snapshot(target.id);
      // leere Fläche: ein noch nie gesichertes Projekt entsteht gar nicht erst, ein gesichertes wird leer gesichert (Leeren gilt)
      if (snap.state === null && !target.stored) {
        if (cur === target) cur = null;
        return mark();
      }
      const r = await api.saveProject(target.id, { kind: host.kind, name: target.name, state: snap.state, ...(snap.thumb ? { thumb: snap.thumb } : {}), ...(snap.thumbFrom ? { thumbFrom: snap.thumbFrom } : {}) });
      target.stored = true;
      savedAt = r.updated;
      failed = false;
      if (cur === target) remember(target.id);
      err.textContent = '';
      if (r.missing.length) {
        host.missing?.(r.missing);
        changed();
      }
    } catch (e) {
      // nichts verloren: der Stand bleibt offen und gilt weiter als ungesichert
      dirty = true;
      failed = true;
      err.textContent = t('proj.saveFail', { e: (e as Error).message });
    }
    mark();
  }
  /** Sicherungen nacheinander, nie zwei gleichzeitig; force = auch ohne Änderung (Strg+S). */
  function flush(force = false): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (force && cur) dirty = true;
    chain = chain.then(saveNow, saveNow);
    return chain;
  }
  function changed() {
    dirty = true;
    mark();
    clearTimeout(timer);
    timer = window.setTimeout(() => void flush(), host.delay);
  }

  async function newProject() {
    await flush();
    if (failed) return;
    host.reset();
    cur = null;
    dirty = false;
    savedAt = 0;
    remember(null);
    mark();
  }
  async function saveAs() {
    await flush();
    const from = cur;
    cur = { id: crypto.randomUUID(), name: from ? `${from.name} (${t('proj.copy')})` : host.defaultName(), stored: false };
    dirty = true;
    // Ebenen-Pixel liegen im Ordner des alten Projekts: der Server kopiert die genannten herüber
    clearTimeout(timer);
    const target = cur;
    chain = chain.then(async () => {
      dirty = false;
      try {
        const snap = await host.snapshot(target.id);
        if (snap.state === null) return;
        const r = await api.saveProject(target.id, { kind: host.kind, name: target.name, state: snap.state, ...(snap.thumb ? { thumb: snap.thumb } : {}), ...(snap.thumbFrom ? { thumbFrom: snap.thumbFrom } : {}), ...(from?.stored ? { from: from.id } : {}) });
        target.stored = true;
        savedAt = r.updated;
        failed = false;
        remember(target.id);
        if (r.missing.length) {
          host.missing?.(r.missing);
          changed();
        }
      } catch (e) {
        dirty = true;
        failed = true;
        err.textContent = t('proj.saveFail', { e: (e as Error).message });
      }
    });
    await chain;
    mark();
    rename();
  }

  async function open(p: ProjectInfo) {
    panel.classList.add('hidden');
    if (p.broken) return void (err.textContent = t('proj.broken'));
    await flush();
    if (failed) return;
    try {
      const full = await api.project(p.id);
      await host.load(full.id, full.state);
      cur = { id: full.id, name: full.name, stored: true };
      dirty = false;
      savedAt = full.updated;
      remember(full.id);
      err.textContent = '';
    } catch (e) {
      err.textContent = (e as Error).message;
    }
    mark();
  }

  function rename() {
    const input = h('input', { type: 'text', class: 'proj-input', value: cur?.name ?? host.defaultName() });
    nameBtn.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      input.replaceWith(nameBtn);
      const name = input.value.trim().slice(0, 120);
      if (!keep || !name) return mark();
      if (!cur) cur = { id: crypto.randomUUID(), name, stored: false };
      cur.name = name;
      mark();
      if (cur.stored) void api.renameProject(cur.id, name).catch((e: Error) => { err.textContent = e.message; });
      else if (!host.isEmpty()) changed();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }
  nameBtn.addEventListener('click', rename);

  async function togglePanel() {
    if (!panel.classList.contains('hidden')) return void panel.classList.add('hidden');
    panel.replaceChildren(h('p', { class: 'cut-hint' }, '…'));
    panel.classList.remove('hidden');
    let list: ProjectInfo[];
    try {
      list = await api.projects(host.kind);
    } catch (e) {
      return void panel.replaceChildren(h('p', { class: 'form-error' }, (e as Error).message));
    }
    // Projekt aus einer .brennglas-Datei: fehlende Medien kommen in die Galerie, dann öffnet es
    const file = h('input', { type: 'file', accept: '.brennglas,application/zip', class: 'hidden' });
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      err.textContent = t('proj.importing');
      void api.importProject(f).then((r) => {
        err.textContent = '';
        if (r.kind !== host.kind) return void (err.textContent = t('proj.otherKind', { name: r.name }));
        return open({ id: r.id, kind: r.kind, name: r.name, updated: Date.now(), thumb: false });
      }, (e: Error) => { err.textContent = e.message; });
    });
    const head = h('div', { class: 'proj-head' }, h('button', { type: 'button', class: 'button ghost', onclick: () => file.click() }, t('proj.import')), file);
    if (!list.length) return void panel.replaceChildren(head, h('p', { class: 'cut-hint' }, t('proj.none')));
    panel.replaceChildren(head, ...list.map((p) => {
      const del = h('button', { type: 'button', class: 'drop-clear', title: t('proj.delete') }, '×');
      let armed: number | undefined;
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        if (armed === undefined) {
          del.textContent = t('proj.deleteConfirm');
          armed = window.setTimeout(() => { armed = undefined; del.textContent = '×'; }, 3000);
          return;
        }
        clearTimeout(armed);
        void api.deleteProject(p.id).then(() => {
          row.remove();
          // das offene Projekt gelöscht: der Stand bleibt sichtbar und wird beim nächsten Ändern ein neues
          if (cur?.id === p.id) {
            cur = null;
            remember(null);
            mark();
          }
        }, (x: Error) => { err.textContent = x.message; });
      });
      const row = h('button', { type: 'button', class: `proj-row${cur?.id === p.id ? ' on' : ''}${p.broken ? ' broken' : ''}`, onclick: () => void open(p) },
        p.thumb ? h('img', { src: projectThumbUrl(p.id, p.updated), alt: '' }) : h('span', { class: 'proj-nothumb' }),
        h('span', { class: 'proj-row-text' }, h('strong', {}, p.name), h('span', { class: 'cut-hint' }, p.broken ? t('proj.broken') : time(p.updated))),
        ...(p.broken ? [] : [h('a', { class: 'proj-export', href: projectExportUrl(p.id), title: t('proj.export'), onclick: (e: Event) => e.stopPropagation() }, '⇩')]), del);
      return row;
    }));
  }
  document.addEventListener('click', (e) => { if (!el.contains(e.target as Node)) panel.classList.add('hidden'); });
  window.addEventListener('keydown', (e) => {
    if (!host.visible() || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
    e.preventDefault();
    void flush(true);
  });
  // Tab wird verlassen: sofort sichern, was noch offen ist
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && dirty) void flush(); });

  async function start() {
    let id: string | null = null;
    try {
      id = localStorage.getItem(LAST);
    } catch {
      // gesperrt: ohne letztes Projekt
    }
    if (id) {
      try {
        const full = await api.project(id);
        await host.load(full.id, full.state);
        cur = { id: full.id, name: full.name, stored: true };
        savedAt = full.updated;
      } catch {
        remember(null);
      }
    }
    // Stand ohne Projekt (z. B. der Schnitt von vor den Projekten): wird jetzt eins
    if (!cur && !host.isEmpty()) changed();
    mark();
  }

  mark();
  return {
    el, changed, start, flush: () => flush(),
    dirty: () => dirty,
    async detach() {
      await flush();
      if (failed) return false;
      cur = null;
      dirty = false;
      savedAt = 0;
      remember(null);
      mark();
      return true;
    },
  };
}
