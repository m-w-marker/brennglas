import type { ModelInfo } from '@brennglas/shared';
import { api } from '../api.ts';
import { h } from '../dom.ts';
import { t, tx } from '../i18n.ts';

const KEY = 'brennglas.license.';

// Seit dem Laden bestätigte Einzelfreigaben: das Backend zählt sie für jedes Modell gleicher Lizenz (h3video → h3v2v)
const ackedHere = new Set<string>();

const COMMERCIAL = { yes: 'lic.yes', limited: 'lic.limited', no: 'lic.no' } as const;

export function commercialLabel(m: ModelInfo): string {
  return t(COMMERCIAL[m.license.commercial]);
}

/** Bestätigung gilt für genau diese Lizenz; ändert sich der Name, wird neu gefragt. */
function acknowledged(m: ModelInfo): boolean {
  // Einzelfreigabe: das Backend führt die Bestätigung, sonst liefe derselbe Auftrag über Claude ungebunden (→ plan_h3_video Phase 2)
  if (m.license.request) return m.licenseAck === true || ackedHere.has(JSON.stringify(m.license));
  try {
    return localStorage.getItem(KEY + m.id) === m.license.name;
  } catch {
    return false;
  }
}

/** Zeigt die Lizenz vor der ersten Nutzung eines Modells; true = bestätigt. */
export function ensureLicense(m: ModelInfo): Promise<boolean> {
  if (acknowledged(m)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const ok = h('button', { type: 'button', class: 'primary' }, t('lic.accept'));
    const cancel = h('button', { type: 'button', class: 'button ghost' }, t('lic.cancel'));
    const request = m.license.request;
    // Einzelfreigabe (license.request): Formular-Link und eigenes Häkchen, erst danach lässt sich bestätigen (→ plan_h3_lizenz Phase 3)
    const confirm = request ? h('input', { type: 'checkbox' }) : null;
    if (confirm) {
      ok.setAttribute('disabled', '');
      confirm.addEventListener('change', () => ok.toggleAttribute('disabled', !confirm.checked));
    }
    const err = h('p', { class: 'form-error' });
    const dlg = h('dialog', { class: 'lic-dialog' },
      h('h3', {}, t('lic.title', { name: tx(m.name) ?? m.id })),
      h('p', { class: 'lic-name' }, `${m.license.name} · ${commercialLabel(m)}`),
      h('p', {}, tx(m.license.summary) ?? ''),
      h('p', { class: 'lic-note' }, t('lic.note')),
      request ? h('p', {}, t('lic.requestHow')) : null,
      h('div', { class: 'lic-links' },
        h('a', { href: m.license.url, target: '_blank', rel: 'noopener noreferrer' }, t('lic.details')),
        request ? h('a', { href: request, target: '_blank', rel: 'noopener noreferrer' }, t('lic.request')) : null),
      confirm ? h('label', { class: 'lic-check' }, confirm, h('span', {}, t('lic.confirm'))) : null,
      err,
      h('div', { class: 'lic-actions' }, cancel, ok));
    let settled = false;
    const done = (yes: boolean) => {
      if (settled) return;
      settled = true;
      if (yes && !request) {
        try {
          localStorage.setItem(KEY + m.id, m.license.name);
        } catch {
          // ohne Speicher wird beim nächsten Mal erneut gefragt
        }
      }
      dlg.close();
      dlg.remove();
      resolve(yes);
    };
    ok.addEventListener('click', () => {
      if (!request) return done(true);
      ok.setAttribute('disabled', '');
      api.licenseAck(m.id).then(() => { m.licenseAck = true; ackedHere.add(JSON.stringify(m.license)); done(true); }, (e: Error) => {
        err.textContent = e.message;
        ok.removeAttribute('disabled');
      });
    });
    cancel.addEventListener('click', () => done(false));
    dlg.addEventListener('cancel', () => done(false));
    document.body.append(dlg);
    dlg.showModal();
  });
}
