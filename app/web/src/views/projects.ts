import type { ProjectInfo, ProjectKind } from '@brennglas/shared';
import { api, projectExportUrl, projectThumbUrl } from '../api.ts';
import { h } from '../dom.ts';
import { lang, t } from '../i18n.ts';

/** Zeitlimit je Anfrage beim Sichern: ein hängender Upload ließ sonst den alten Stand als gesichert stehen (→ P-02). */
export const SAVE_TIMEOUT = 15000;
/** Höchstwartezeit ab der ersten ungesicherten Änderung: Striche im Takt unter der Wartezeit schoben das Sichern sonst endlos auf (→ P-01). */
const MAX_WAIT = 1000;

/** Projektleiste für Schnitt und Bildbearbeitung (→ plan_projekte Phase 1): Name, Neu, Öffnen, Speichern, Speichern unter, automatisch sichern. */
export interface ProjectHost {
  kind: ProjectKind;
  /** Stand zum Sichern; state null = leere Fläche, wird nicht gesichert. id = Projekt, in dessen Ordner Ebenen-Pixel gehen. */
  snapshot(id: string): Promise<{ state: unknown; thumb?: string; thumbFrom?: string }>;
  load(id: string, state: unknown): Promise<void>;
  reset(): void;
  isEmpty(): boolean;
  /** Stand beim Verlassen der Seite, synchron (während der Rückfrage steht das Skript); ohne = das normale Sichern. */
  urgent?(): { state: unknown } | null;
  /** Der Server vermisst genannte Dateien: beim nächsten Sichern neu hochladen; true = es gibt etwas neu hochzuladen. */
  missing?(names: string[]): boolean;
  defaultName(): string;
  /** Wartezeit nach der letzten Änderung, bis gesichert wird (höchstens MAX_WAIT ab der ersten). */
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
  /** Seite wird verlassen: Ungesichertes sofort abschicken; true = es war etwas offen, der Browser soll nachfragen. */
  leave(): boolean;
}

export function projectBar(host: ProjectHost): ProjectBar {
  const LAST = `brennglas.project.${host.kind}`;
  let cur: { id: string; name: string; stored: boolean } | null = null;
  /** Änderungen gezählt, gesichert ist alles bis savedRev: ein laufendes Sichern zählt noch als ungesichert (→ P-02). */
  let rev = 0;
  let savedRev = 0;
  /** Zeit der ersten Änderung seit Beginn des letzten Sicherns (Höchstwartezeit). */
  let firstAt = 0;
  let timer: number | undefined;
  let chain: Promise<void> = Promise.resolve();
  /** Ein Sichern wartet schon in der Kette: es nimmt beim Start ohnehin den neuesten Stand. */
  let queued = false;
  let savedAt = 0;
  /** Letztes Sichern schlug fehl: Neu, Öffnen und Lösen ersetzen den Stand dann nicht, sonst wäre die Arbeit weg. */
  let failed = false;
  let tries = 0;
  /** Speichern unter: Ebenen-Pixel liegen im Ordner dieses Projekts, der Server kopiert die genannten herüber. */
  let copyFrom: string | undefined;
  const dirty = () => rev !== savedRev;
  /** Stand, bei dem die letzte Meldung kam: sie bleibt bis zum Sichern einer späteren Änderung. */
  let noteRev = 0;

  const nameBtn = h('button', { type: 'button', class: 'proj-name', title: t('proj.rename') });
  const state = h('span', { class: 'proj-state' });
  const err = h('span', { class: 'proj-err' });
  const panel = h('div', { class: 'proj-panel hidden' });
  const btn = (text: string, title: string, fn: () => void) => h('button', { type: 'button', class: 'button ghost', title, onclick: fn }, text);
  const openBtn = btn(`${t('proj.open')} ▾`, t('proj.open'), () => void togglePanel());
  const el = h('div', { class: 'proj-bar' },
    h('span', { class: 'lbl' }, t('proj.title')), nameBtn, state,
    btn(t('proj.new'), t('proj.new'), () => void newProject()), openBtn,
    btn(t('proj.save'), t('proj.saveKey'), () => void flush(true)),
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

  /** '' = bewusst ohne Projekt; fehlt der Eintrag ganz (Cache geleert), öffnet der Start das zuletzt geänderte. */
  const remember = (id: string) => {
    try {
      localStorage.setItem(LAST, id);
    } catch {
      // nur Bequemlichkeit
    }
  };
  const note = (text: string) => {
    err.textContent = text;
    noteRev = rev;
  };
  const time = (ms: number) => new Date(ms).toLocaleString(lang, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  function mark() {
    nameBtn.textContent = cur?.name ?? t('proj.untitled');
    state.textContent = dirty() ? '●' : savedAt ? t('proj.saved', { t: time(savedAt) }) : '';
    state.title = dirty() ? t('proj.unsaved') : '';
    state.classList.toggle('dirty', dirty());
  }
  /** Was jetzt offen ist, gilt als gesichert (geladen, neu, gelöst). */
  function settle() {
    clearTimeout(timer);
    timer = undefined;
    savedRev = rev;
    firstAt = 0;
    failed = false;
    tries = 0;
    copyFrom = undefined;
  }

  async function saveNow(): Promise<void> {
    if (!dirty() && cur?.stored) return;
    if (!cur && host.isEmpty()) {
      savedRev = rev;
      return mark();
    }
    const target = cur ?? (cur = { id: crypto.randomUUID(), name: host.defaultName(), stored: false });
    // der Stand wird im selben Takt festgehalten (snapshot liest synchron bis zum ersten await)
    const at = rev;
    firstAt = 0;
    try {
      const snap = await host.snapshot(target.id);
      // leere Fläche: ein noch nie gesichertes Projekt entsteht gar nicht erst, ein gesichertes wird leer gesichert (Leeren gilt)
      if (snap.state === null && !target.stored) {
        if (cur === target) cur = null;
        savedRev = Math.max(savedRev, at);
        return mark();
      }
      const name = target.name;
      const r = await api.saveProject(target.id, {
        kind: host.kind, name, state: snap.state, ...(snap.thumb ? { thumb: snap.thumb } : {}), ...(snap.thumbFrom ? { thumbFrom: snap.thumbFrom } : {}),
        ...(copyFrom ? { from: copyFrom } : {}),
      }, { signal: AbortSignal.timeout(SAVE_TIMEOUT) });
      target.stored = true;
      // ein neues Projekt bekommt vom Server „(2)“, wenn der Name schon vergeben ist; inzwischen umbenannt gilt der neue
      if (target.name === name) target.name = r.name;
      copyFrom = undefined;
      savedRev = Math.max(savedRev, at);
      savedAt = r.updated;
      if (failed || at > noteRev) err.textContent = '';
      failed = false;
      tries = 0;
      if (cur === target) remember(target.id);
      if (r.missing.length && host.missing?.(r.missing)) changed();
    } catch (e) {
      // nichts verloren: der Stand bleibt offen und ungesichert, neuer Versuch mit wachsendem Abstand, bis der Server antwortet
      failed = true;
      const x = e as Error;
      err.textContent = t('proj.saveFail', { e: x.name === 'TimeoutError' ? t('proj.noAnswer') : x.message });
      clearTimeout(timer);
      timer = window.setTimeout(() => void flush(), Math.min(10000, 1000 * 2 ** tries++));
    }
    mark();
  }
  /** Sicherungen nacheinander, nie zwei gleichzeitig; force = auch ohne Änderung (Strg+S). */
  function flush(force = false): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    if (force && cur) rev++;
    if (!queued) {
      queued = true;
      const run = () => {
        queued = false;
        return saveNow();
      };
      chain = chain.then(run, run);
    }
    return chain;
  }
  function changed() {
    rev++;
    const now = Date.now();
    if (!firstAt) firstAt = now;
    mark();
    // nach einem Fehlschlag bleibt der Abstand zum nächsten Versuch, sonst hämmerte jeder Strich auf den toten Server
    if (failed && timer !== undefined) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => void flush(), Math.max(0, Math.min(host.delay, firstAt + MAX_WAIT - now)));
  }

  async function newProject() {
    await flush();
    if (failed) return;
    host.reset();
    cur = null;
    settle();
    savedAt = 0;
    remember('');
    mark();
  }
  async function saveAs() {
    await flush();
    const from = cur;
    cur = { id: crypto.randomUUID(), name: from ? `${from.name} (${t('proj.copy')})` : host.defaultName(), stored: false };
    copyFrom = from?.stored ? from.id : undefined;
    savedAt = 0;
    await flush(true);
    mark();
    rename();
  }

  async function open(p: ProjectInfo) {
    panel.classList.add('hidden');
    if (p.broken) return void note(t('proj.broken'));
    await flush();
    if (failed) return;
    try {
      const full = await api.project(p.id);
      await host.load(full.id, full.state);
      cur = { id: full.id, name: full.name, stored: true };
      settle();
      savedAt = full.updated;
      remember(full.id);
      err.textContent = '';
    } catch (e) {
      note((e as Error).message);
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
      if (cur.stored) void api.renameProject(cur.id, name).catch((e: Error) => note(e.message));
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
    const file = h('input', { type: 'file', accept: '.brennglas,application/zip', class: 'hidden' });
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      file.value = '';
      if (f) importFile(f);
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
            settle();
            savedAt = 0;
            remember('');
            mark();
          }
        }, (x: Error) => note(x.message));
      });
      const row = h('button', { type: 'button', class: `proj-row${cur?.id === p.id ? ' on' : ''}${p.broken ? ' broken' : ''}`, onclick: () => void open(p) },
        p.thumb ? h('img', { src: projectThumbUrl(p.id, p.updated), alt: '' }) : h('span', { class: 'proj-nothumb' }),
        h('span', { class: 'proj-row-text' }, h('strong', {}, p.name), h('span', { class: 'cut-hint' }, p.broken ? t('proj.broken') : time(p.updated))),
        // download: ohne verließe der Klick die Seite (Rückfrage „Seite verlassen?“), fehlende Quellen werden genannt (→ P-07, P-11)
        ...(p.broken ? [] : [h('a', { class: 'proj-export', href: projectExportUrl(p.id), download: true, title: t('proj.export'), onclick: (e: Event) => {
          e.stopPropagation();
          void api.projectExportCheck(p.id).then((r) => {
            if (r.missing.length) note(t('proj.exportMissing', { n: r.missing.length, names: r.missing.join(', ') }));
          }, () => {});
        } }, '⇩')]), del);
      return row;
    }));
  }
  /** Projekt aus einer .brennglas-Datei: fehlende Medien kommen in die Galerie, dann öffnet es. */
  function importFile(f: File) {
    err.textContent = t('proj.importing');
    void api.importProject(f).then((r) => {
      err.textContent = '';
      if (r.kind !== host.kind) return void note(t('proj.otherKind', { name: r.name }));
      return open({ id: r.id, kind: r.kind, name: r.name, updated: Date.now(), thumb: false });
    }, (e: Error) => note(e.message));
  }
  // .brennglas auf Leiste oder Liste gezogen importiert (→ P-05)
  const withFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  el.addEventListener('dragover', (e) => {
    if (!withFiles(e)) return;
    e.preventDefault();
    el.style.outline = '1px dashed var(--accent)';
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.style.outline = ''; });
  el.addEventListener('drop', (e) => {
    if (!withFiles(e)) return;
    e.preventDefault();
    el.style.outline = '';
    const f = e.dataTransfer?.files[0];
    if (f && /\.brennglas$/i.test(f.name)) importFile(f);
    else note(t('proj.dropOnly'));
  });
  document.addEventListener('click', (e) => { if (!el.contains(e.target as Node)) panel.classList.add('hidden'); });
  window.addEventListener('keydown', (e) => {
    if (!host.visible() || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return;
    e.preventDefault();
    void flush(true);
  });
  // Tab wird verlassen: sofort sichern, was noch offen ist
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && dirty()) void flush(); });

  async function start() {
    let id: string | null = null;
    let fail = '';
    try {
      id = localStorage.getItem(LAST);
    } catch {
      // gesperrt: wie geleert
    }
    // Cache geleert: das zuletzt geänderte Projekt dieses Arbeitsplatzes (→ P-03)
    if (id === null && host.isEmpty()) id = (await api.projects(host.kind).catch(() => [])).find((p) => !p.broken)?.id ?? '';
    if (id) {
      try {
        const full = await api.project(id);
        await host.load(full.id, full.state);
        cur = { id: full.id, name: full.name, stored: true };
        settle();
        savedAt = full.updated;
        remember(full.id);
      } catch (e) {
        // beschädigt oder weg: sagen statt still neu anfangen, die Datei bleibt in der Liste (→ P-09)
        fail = t('proj.startFail', { e: (e as Error).message });
        remember('');
      }
    }
    // Stand ohne Projekt (z. B. der Schnitt von vor den Projekten): wird jetzt eins
    if (!cur && !host.isEmpty()) changed();
    // erst danach: das Sichern dieses Stands soll die Meldung nicht gleich wieder löschen
    if (fail) note(fail);
    mark();
  }

  mark();
  return {
    el, changed, start, flush: () => flush(), dirty,
    leave() {
      if (!dirty()) return false;
      const snap = host.urgent?.();
      if (snap) {
        const target = cur ?? (cur = { id: crypto.randomUUID(), name: host.defaultName(), stored: false });
        remember(target.id);
        // geht noch vor der Rückfrage hinaus; bleibt man, holt das normale Sichern unten den Rest nach
        void api.saveProject(target.id, { kind: host.kind, name: target.name, state: snap.state, ...(copyFrom ? { from: copyFrom } : {}) }, { leaving: true }).catch(() => {});
      }
      void flush();
      return true;
    },
    async detach() {
      await flush();
      if (failed) return false;
      cur = null;
      settle();
      savedAt = 0;
      remember('');
      mark();
      return true;
    },
  };
}
