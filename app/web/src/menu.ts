import type { Mode, ModelInfo } from '@brennglas/shared';

/** Erst was, dann welche Art; das Modell kommt zuletzt (→ plan_video_workflows Phase 2). Der Prompt-Assistent ist ein Knopf am Prompt-Feld. */
export const KINDS = {
  image: ['t2i', 'edit'],
  video: ['t2v', 'i2v', 'flf2v', 'chain', 'extend', 'l2v', 'v2v', 'r2v'],
  music: ['music', 'cover'],
  upscale: ['upscale', 'video', 'interp'],
  cutout: ['cutout'],
} as const satisfies Record<string, readonly Mode[]>;
export type Kind = keyof typeof KINDS;

export const KIND_LIST = Object.keys(KINDS) as Kind[];
export const MODES: readonly Mode[] = [...KIND_LIST.flatMap((k): readonly Mode[] => KINDS[k]), 'prompt'];

export const kindOf = (mode: Mode): Kind | null => KIND_LIST.find((k) => (KINDS[k] as readonly Mode[]).includes(mode)) ?? null;

/** Zuletzt Gewähltes, damit jeder Bereich dort weitergeht, wo man war. */
export interface MenuMemory {
  mode?: Mode;
  kinds: Partial<Record<Kind, Mode>>;
  models: Partial<Record<Mode, string>>;
}

/** null = ComfyUI antwortet nicht, dann ist es unbekannt und zählt als da. */
export const installed = (m: ModelInfo): boolean => !m.missing?.length;

/** Die Bilderkette rechnet mit dem Start+Ende-Workflow des Modells. */
export const withChain = (m: ModelInfo): ModelInfo => (m.modes.flf2v ? { ...m, modes: { ...m.modes, chain: m.modes.flf2v } } : m);

/** Modell für eine Art: das dort zuletzt gewählte (sein Formular hält noch Bilder und Text), das gerade gewählte, das erste installierte; ein fehlendes nur, wenn es kein anderes gibt. */
export function chooseModel(models: ModelInfo[], mode: Mode, current: string | undefined, memory: MenuMemory): ModelInfo | undefined {
  const can = models.filter((m) => m.modes[mode]);
  const ready = can.filter(installed);
  const has = (id: string | undefined) => ready.find((m) => m.id === id);
  return has(memory.models[mode]) ?? has(current) ?? ready[0] ?? can[0];
}

/** Art für einen Bereich: die dort zuletzt gewählte, sonst die erste, für die ein Modell installiert ist. */
export function chooseMode(models: ModelInfo[], kind: Kind, memory: MenuMemory): Mode | undefined {
  const can = KINDS[kind].filter((md) => models.some((m) => m.modes[md]));
  const last = memory.kinds[kind];
  return (last && can.find((md) => md === last)) ?? can.find((md) => models.some((m) => m.modes[md] && installed(m))) ?? can[0];
}

/** Liest den Eintrag aus localStorage; `old` ist das global gewählte Modell früherer Fassungen. Unbekanntes fällt weg. */
export function readMemory(raw: string | null, old: string | null, models: ModelInfo[]): MenuMemory {
  const out: MenuMemory = { kinds: {}, models: {} };
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<MenuMemory> | null;
    if (v && typeof v === 'object') {
      if (MODES.includes(v.mode as Mode)) out.mode = v.mode as Mode;
      for (const k of KIND_LIST) { const md = v.kinds?.[k]; if (md && (KINDS[k] as readonly Mode[]).includes(md)) out.kinds[k] = md; }
      for (const md of MODES) { const id = v.models?.[md]; if (models.some((m) => m.id === id && m.modes[md])) out.models[md] = id as string; }
      return out;
    }
  } catch {
    // beschädigt: wie beim ersten Start
  }
  const m = models.find((x) => x.id === old);
  const mode = m && MODES.find((md) => md !== 'prompt' && m.modes[md]);
  if (m && mode) {
    out.mode = mode;
    for (const md of MODES) if (m.modes[md]) out.models[md] = m.id;
  }
  return out;
}

/** Vorgabe im Feld „Wofür“ des Prompt-Assistenten, Stelle in dessen Auswahl; Harness menue prüft die Zuordnung am Text. */
export const ASSIST_TARGET: Partial<Record<Mode, number>> = { t2i: 0, edit: 1, t2v: 2, l2v: 2, v2v: 2, r2v: 2, i2v: 3, flf2v: 3, extend: 3 };
/** Modell mit eigenem Kamerafeld: der Prompt darf keine Kamera beschreiben. */
export const ASSIST_NO_CAMERA = { model: 'wan22cam', target: 4 };
