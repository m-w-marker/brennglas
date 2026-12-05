import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, truncateSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebStream } from 'node:stream/web';
import type { ModelLicense, ModelSpec, Text } from '@brennglas/shared';
import { loadLoras } from '../comfy/workflow.ts';
import { loadDownloads, requiredFiles } from '../models.ts';

export interface CatalogFile {
  key: string; // ordner/datei, wie in downloads.json
  folder: string;
  name: string;
  url: string | null;
  /** Bytes aus downloads.json/loras.json; null = unbekannt. */
  size: number | null;
  gated: boolean;
}

export interface CatalogModel {
  spec: ModelSpec;
  files: CatalogFile[];
  /** Läuft nur mit den Custom Nodes der Grundausstattung (VideoHelperSuite, WAS Node Suite). */
  needsNodes: boolean;
}

// Node-Klassen aus VideoHelperSuite und WAS Node Suite, wie sie in den Workflow-Exporten stehen.
const CUSTOM_NODE = /^VHS_|^Image Save$/;

/** Modelle mit ihren Dateien, abgelesen aus den Loadern der Workflows (wie models.ts), dazu die Links und Grund-LoRAs. */
export function catalog(appDir: string): CatalogModel[] {
  const json = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));
  const links = loadDownloads(join(appDir, 'models'));
  const loras = loadLoras(join(appDir, 'models'));
  return readdirSync(join(appDir, 'models')).filter((f) => f.endsWith('.model.json'))
    .map((f) => json(join(appDir, 'models', f)) as ModelSpec)
    .sort((a, b) => a.order - b.order)
    .map((spec) => {
      const files = new Map<string, CatalogFile>();
      let needsNodes = false;
      for (const wf of Object.values(spec.modes)) {
        if (!wf) continue;
        const api = json(join(appDir, 'workflows', `${wf}.api.json`)) as Parameters<typeof requiredFiles>[0];
        needsNodes ||= Object.values(api as Record<string, { class_type?: unknown }>).some((n) => typeof n?.class_type === 'string' && CUSTOM_NODE.test(n.class_type));
        for (const d of requiredFiles(api)) {
          const key = `${d.folder}/${d.name}`;
          const l = links[key];
          files.set(key, { key, folder: d.folder, name: d.name, url: l?.url ?? null, size: l?.size ?? null, gated: l?.gated === true });
        }
      }
      // Grund-LoRAs kommen ohne Abfrage mit (Entscheidung 18.11.2026, zusammen ~3 GB)
      for (const [name, e] of Object.entries(loras)) {
        const key = `loras/${name}`;
        if (e.model === spec.id && e.url) files.set(key, { key, folder: 'loras', name, url: e.url, size: e.size ?? null, gated: false });
      }
      return { spec, files: [...files.values()], needsNodes };
    });
}

/** Auswahl der Seite; Einzelfreigaben nur über „special“, damit ein Aufruf den eigenen Schritt nicht umgehen kann. */
export function selectModels(all: CatalogModel[], models: string[], special: string[]): CatalogModel[] {
  const byId = new Map(all.map((m) => [m.spec.id, m]));
  const take = (list: string[], isSpecial: boolean) => list.map((id) => {
    const m = byId.get(id);
    if (!m || Boolean(m.spec.license.request) !== isSpecial) throw new Error(`unknown model: ${id}`);
    return m;
  });
  return [...take(models, false), ...take(special, true)];
}

/** „Empfohlene“ und „Alle“: Modelle mit Einzelfreigabe (license.request) nie, die laufen über ihren eigenen Schritt. */
export function pickModels(all: CatalogModel[], pick: 'rec' | 'all'): CatalogModel[] {
  return all.filter((m) => !m.spec.license.request && (pick === 'all' || m.spec.recommended === true));
}

// Lizenzen ohne Auflagen für die Nutzung: zusammen eine Bestätigung statt eine je Modell.
const OPEN_LICENSES = new Set(['Apache License 2.0', 'MIT', 'CC BY 4.0']);

export interface LicenseGroup {
  key: string; // „open“ oder der Lizenzname
  licenses: { name: string; url: string }[];
  commercial: ModelLicense['commercial'];
  /** Kurzfassung aus der Modelldatei; bei den offenen keine. */
  summary: Text | null;
  models: string[];
}

/** Zu bestätigende Lizenzen der Auswahl: offene zusammen, jede andere einmal; Einzelfreigaben haben ihren eigenen Schritt. */
export function licenseGroups(chosen: CatalogModel[]): LicenseGroup[] {
  const out = new Map<string, LicenseGroup>();
  for (const m of chosen) {
    const l = m.spec.license;
    if (l.request) continue;
    const open = l.commercial === 'yes' && OPEN_LICENSES.has(l.name);
    const key = open ? 'open' : l.name;
    const g = out.get(key) ?? { key, licenses: [], commercial: l.commercial, summary: open ? null : l.summary, models: [] };
    if (!g.licenses.some((x) => x.name === l.name)) g.licenses.push({ name: l.name, url: l.url });
    g.models.push(m.spec.id);
    out.set(key, g);
  }
  return [...out.values()].sort((a, b) => Number(b.key === 'open') - Number(a.key === 'open'));
}

/** Was ein Modell zusätzlich lädt, gemessen an Vorhandenem und der übrigen Auswahl; der Rest ist geteilt. */
export function extraFiles(m: CatalogModel, chosen: CatalogModel[], present: Set<string>): { extra: CatalogFile[]; shared: CatalogFile[] } {
  const other = new Set(present);
  for (const o of chosen) if (o.spec.id !== m.spec.id) for (const f of o.files) other.add(f.key);
  return { extra: m.files.filter((f) => !other.has(f.key)), shared: m.files.filter((f) => other.has(f.key)) };
}

/** RAM-Empfehlung je Modell gegen den eingebauten Speicher; Windows meldet von 32 GB etwa 31,9 GiB, darum gerundet. */
export function ramNeed(m: CatalogModel, totalBytes: number): { gb: number; estimated: boolean; short: boolean } | null {
  const b = m.spec.bench;
  if (!b) return null;
  return { gb: b.ramGB, estimated: b.ramMeasured !== true, short: Math.round(totalBytes / 1024 ** 3) < b.ramGB };
}

/** Liegt die Datei fertig im ComfyUI-Modellordner? Eine halbe .part zählt nicht. */
export function isPresent(modelsDir: string, f: CatalogFile): boolean {
  const p = join(modelsDir, f.folder, f.name);
  return existsSync(p) && statSync(p).size > 0;
}

/** Was für die Auswahl noch zu laden ist; eine Datei, die mehrere Modelle teilen, nur einmal. */
export function filesToLoad(modelsDir: string, chosen: CatalogModel[]): CatalogFile[] {
  const out = new Map<string, CatalogFile>();
  for (const m of chosen) for (const f of m.files) if (!isPresent(modelsDir, f)) out.set(f.key, f);
  return [...out.values()];
}

/** Repo-Seite zu einer Datei-URL: https://huggingface.co/<org>/<repo>. */
export const repoPage = (url: string): string => url.split('/').slice(0, 5).join('/');

/** Jedes gesperrte Repo, aus dem die Auswahl noch lädt, einmal; ein Modell kann mehrere brauchen (LTX Layout: Basis + LoRA). */
export function gatedRepos(chosen: CatalogModel[], present: Set<string>): string[] {
  const out = new Set<string>();
  for (const m of chosen) for (const f of m.files) if (f.gated && f.url && !present.has(f.key)) out.add(repoPage(f.url));
  return [...out];
}

export class GatedError extends Error {}

/** Das HF-Token nur an Hugging Face (und die eigene Maschine), nie an andere Hosts wie GitHub-Releases aus downloads.json. */
export const sendsToken = (url: string): boolean => /(^|\.)(huggingface\.co|hf\.co)$|^(127\.0\.0\.1|localhost)$/.test(new URL(url).hostname);
const auth = (url: string, token?: string): Record<string, string> => (token && sendsToken(url) ? { Authorization: `Bearer ${token}` } : {});

function gated(res: Response): boolean {
  return res.status === 401 || res.status === 403 || res.headers.get('x-error-code') === 'GatedRepo';
}

/** Größe ohne Download; Hugging Face nennt sie vor der Weiterleitung als X-Linked-Size. null = unbekannt. */
export async function remoteSize(url: string, token?: string): Promise<number | null> {
  try {
    // Umbenannte Repos leiten erst per 307 weiter, die Größe steht erst an der Weiterleitung zur Datei.
    for (let hop = 0, next = url; hop < 5; hop++) {
      const res = await fetch(next, { method: 'HEAD', redirect: 'manual', headers: auth(next, token) });
      if (gated(res)) return null;
      const n = Number(res.headers.get('x-linked-size') ?? (res.status === 200 ? res.headers.get('content-length') : NaN));
      if (Number.isFinite(n) && n > 0) return n;
      const location = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !location) return null;
      next = new URL(location, next).href;
    }
    return null;
  } catch {
    return null;
  }
}

/** mkdir auf ein Laufwerk wirft unter Windows EPERM, auch mit recursive; liegt Brennglas direkt im Laufwerk, kommt ComfyUI dorthin. */
export function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

/** Download-Tempo in Byte/s, geglättet; der erste Wert ist nur die Basis, damit eine fortgesetzte .part nicht als Tempo zählt. */
export function rateMeter(alpha = 0.3): (done: number, now: number) => number | null {
  let prev: { done: number; now: number } | null = null;
  let rate: number | null = null;
  return (done, now) => {
    if (prev && now > prev.now && done >= prev.done) {
      const r = ((done - prev.done) / (now - prev.now)) * 1000;
      rate = rate === null ? r : rate + alpha * (r - rate);
    }
    prev = { done, now };
    return rate;
  };
}

/** Lädt nach dest; eine vorhandene dest.part wird fortgesetzt. Erst die vollständige Datei bekommt ihren Namen. */
export async function download(url: string, dest: string, token?: string, onBytes?: (done: number, total: number | null) => void): Promise<void> {
  const part = `${dest}.part`;
  ensureDir(dirname(dest));
  const have = existsSync(part) ? statSync(part).size : 0;
  const res = await fetch(url, { headers: { ...auth(url, token), ...(have ? { Range: `bytes=${have}-` } : {}) } });
  if (gated(res)) throw new GatedError(url);
  if (res.status === 416 && have) {
    // Range hinter dem Ende: die .part ist schon komplett, wenn sie so groß ist wie der Server sagt, sonst neu laden.
    const total = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]);
    if (total === have) return renameSync(part, dest);
    truncateSync(part, 0);
    return download(url, dest, token, onBytes);
  }
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  // Ignoriert der Server Range und schickt alles, beginnt die .part von vorn statt doppelt zu werden.
  const resumed = res.status === 206;
  if (have && !resumed) truncateSync(part, 0);
  const start = resumed ? have : 0;
  const length = Number(res.headers.get('content-length'));
  const total = Number.isFinite(length) && length > 0 ? start + length : null;
  let done = start;
  const body = Readable.fromWeb(res.body as WebStream<Uint8Array>);
  body.on('data', (c: Buffer) => { done += c.length; onBytes?.(done, total); });
  await pipeline(body, createWriteStream(part, { flags: 'a' }));
  const size = statSync(part).size;
  if (total !== null && size !== total) throw new Error(`incomplete: ${size} of ${total} bytes for ${url}`);
  renameSync(part, dest);
}
