import { AFTER_EDGE, afterFactor, afterSize, type After, type DurationStats, type Mode, type ModelInfo, type ParamValue, type WorkflowInfo } from '@brennglas/shared';
import { afterMs, clipShape, shortDuration, smoothClip, stepMs } from '../bench.ts';
import { h } from '../dom.ts';
import { lang, t, tx } from '../i18n.ts';
import { kindOf } from '../menu.ts';

type Kind = 'image' | 'video';

/** Auswahltext eines Hochskalierers: Name, wie schnell, Zeit. */
function upscalerText(m: ModelInfo, time: number | null): string {
  const head = `${tx(m.name) ?? m.id}${m.hint ? ` – ${tx(m.hint) ?? ''}` : ''}`;
  if (m.missing?.length) return `${head} – ${t('model.notInstalled')}`;
  return time === null ? head : `${head} · ~${shortDuration(time, lang)}`;
}

/** „Danach“ gibt es nur, wo ein neues Bild oder Video entsteht, nicht hinter einem Hochskalierer oder Freisteller. */
export function afterKind(mode: Mode): Kind | null {
  const kind = kindOf(mode);
  return kind === 'image' || kind === 'video' ? kind : null;
}

export interface AfterPanel {
  el: HTMLElement;
  /** Was mit dem Auftrag mitgeht; undefined = nichts angehakt. */
  get(): After | undefined;
  /** Modelle, die dafür rechnen: ihre Lizenz gehört vor dem Absenden bestätigt. */
  models(): ModelInfo[];
  /** Remix: Auswahl aus den params des Eintrags, ohne Angabe alles aus. */
  set(params: Record<string, ParamValue>): void;
  /** Modell, Modus oder Felder haben sich geändert: Zeiten und Größen neu. source: das Video, das weitergeht. */
  show(model: ModelInfo, mode: Mode, val: (key: string) => ParamValue | undefined, stats: DurationStats, source?: Parameters<typeof clipShape>[2]): void;
}

/** Abschnitt „Danach“ (→ plan_video_workflows Phase 1): hochskalieren und Zwischenbilder, gerechnet vom Server am fertigen Ergebnis. */
export function afterPanel(models: ModelInfo[], workflows: WorkflowInfo[]): AfterPanel {
  const scaleOf = (wf: string | undefined) => workflows.find((w) => w.name === wf)?.scale ?? 1;
  const pace = (m: ModelInfo, mode: Mode) => m.bench?.speed[mode] ?? Infinity;
  const pick = (mode: Mode) => models.filter((m) => m.modes[mode] && (mode === 'interp' || scaleOf(m.modes[mode]) > 1)).sort((a, b) => pace(a, mode) - pace(b, mode));
  const ups: Record<Kind, { mode: Mode; list: ModelInfo[]; sel: HTMLSelectElement }> = {
    image: { mode: 'upscale', list: pick('upscale'), sel: h('select') },
    video: { mode: 'video', list: pick('video'), sel: h('select') },
  };
  for (const u of Object.values(ups)) {
    u.sel.append(h('option', { value: '' }, t('after.off')), ...u.list.map((m) => h('option', { value: m.modes[u.mode] as string })));
    u.sel.addEventListener('change', () => draw());
  }
  const rife = pick('interp')[0];
  const smooth = h('input', { type: 'checkbox' });
  const smoothText = h('span', {});
  const smoothLabel = h('label', { class: 'check' }, smoothText, smooth);
  smooth.addEventListener('change', () => draw());
  const upNote = h('p', { class: 'bar-hint' });
  const smoothNote = h('p', { class: 'bar-hint' });
  const upBox = h('label', {}, h('span', { class: 'lbl' }, t('after.upscale')), ups.image.sel, ups.video.sel, upNote);
  const smoothBox = h('div', { class: 'field' }, smoothLabel, smoothNote);
  const el = h('details', { class: 'adv after hidden', open: true }, h('summary', {}, t('after.title')), h('div', { class: 'adv-body' }, upBox, smoothBox));

  let kind: Kind | null = null;
  let last: Parameters<AfterPanel['show']> | null = null;
  const missing = (m: ModelInfo | undefined) => !m || !!m.missing?.length;
  const chosen = () => (kind ? ups[kind].list.find((m) => m.modes[ups[kind as Kind].mode] === ups[kind as Kind].sel.value) : undefined);

  const smoothing = () => kind === 'video' && smooth.checked && !smooth.disabled;

  function draw() {
    if (!last || !kind) return;
    const [model, , val, stats, source] = last;
    const u = ups[kind];
    const clip = clipShape(model, val, source);
    // Ohne Länge im Formular (Layout zu Video) gilt die Zeit für 5 s, das steht dann dabei
    const per = kind === 'video' && !clip.known ? t('after.per', { s: clip.seconds }) : null;
    for (const m of u.list) {
      const time = kind === 'video' ? afterMs(models, stats, m, 'video', clip) : stepMs(models, stats, m, 'upscale');
      const o = [...u.sel.options].find((x) => x.value === m.modes[u.mode]);
      if (!o) continue;
      o.disabled = missing(m);
      o.textContent = upscalerText(m, time);
    }
    const up = chosen();
    const edge = up && kind === 'video' ? afterSize(clip.edge, scaleOf(up.modes.video)) : clip.edge;
    upNote.textContent = [up ? tx(up.note) : null, up && kind === 'video' && clip.shaped ? t(edge >= AFTER_EDGE ? 'after.size4k' : 'after.size', { n: edge }) : null, per].filter(Boolean).join(' ');
    upNote.classList.toggle('hidden', !upNote.textContent);

    const m = afterFactor(clip.fps);
    // Angehakt und inzwischen nicht installiert: abwählbar lassen
    smooth.disabled = m < 2 || (missing(rife) && !smooth.checked);
    smoothText.textContent = t('after.smooth', { fps: Math.round(clip.fps * m) }) + (missing(rife) ? ` – ${t('model.notInstalled')}` : '');
    const time = rife && smooth.checked && !smooth.disabled
      ? afterMs(models, stats, rife, 'interp', smoothClip(clip, edge)) : null;
    smoothNote.textContent = m < 2 ? t('after.smoothEnough', { fps: Math.round(clip.fps) }) : time === null ? '' : `~${shortDuration(time, lang)} ${t('bench.est')}`;
    smoothNote.classList.toggle('hidden', !smoothNote.textContent);
  }

  return {
    el,
    get() {
      const upscale = chosen()?.modes[kind ? ups[kind].mode : 'video'];
      const interp = smoothing() ? rife?.modes.interp : undefined;
      return upscale || interp ? { ...(upscale ? { upscale } : {}), ...(interp ? { interp } : {}) } : undefined;
    },
    models: () => [chosen(), smoothing() ? rife : undefined].flatMap((m) => m ?? []),
    set(params) {
      if (!kind) return;
      const sel = ups[kind].sel;
      const want = typeof params.afterUpscale === 'string' ? params.afterUpscale : '';
      sel.value = [...sel.options].some((o) => o.value === want) ? want : '';
      if (kind === 'video') smooth.checked = params.afterInterp !== undefined;
      draw();
    },
    show(model, mode, val, stats, source) {
      kind = afterKind(mode);
      last = [model, mode, val, stats, source];
      const any = kind !== null && (ups[kind].list.length > 0 || (kind === 'video' && !!rife));
      el.classList.toggle('hidden', !any);
      if (!any || !kind) return;
      upBox.classList.toggle('hidden', ups[kind].list.length === 0);
      for (const k of ['image', 'video'] as const) ups[k].sel.classList.toggle('hidden', k !== kind);
      smoothBox.classList.toggle('hidden', kind !== 'video' || !rife);
      draw();
    },
  };
}
