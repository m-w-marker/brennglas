import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';
import type { CollectionInfo, FieldSpec, Figure, FigureKind, FigureRequest, FigureSheetRequest, GenerateRequest, Generation, ImageSource, ModelInfo, Page, Text, UploadResult, WorkflowInfo } from '@brennglas/shared';

/** Spricht nur mit dem eigenen Backend, nie direkt mit ComfyUI. */
export const BASE = (process.env.BRENNGLAS_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');

const PKG = new URL('../../package.json', import.meta.url);
const version = (): string | null => {
  try {
    return (JSON.parse(readFileSync(PKG, 'utf8')) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
};
const LOADED = version();

/** Fehler vor jeder Antwort des Backends (veraltet, nicht erreichbar, Zeitüberschreitung): trifft jede weitere Anfrage genauso. */
export class TransportError extends Error {}

/** Der Client hält den MCP-Prozess über ein Update hinweg; ohne Neustart fehlten neue Werkzeuge und Parameter still. */
function staleCheck() {
  const now = version();
  if (LOADED && now && now !== LOADED) {
    throw new TransportError(`Brennglas was updated to ${now}, but this MCP server still runs ${LOADED} and does not know the new tools and parameters. `
      + 'Tell the user to restart the Claude app completely (also from the tray), or in Claude Code run /mcp, pick brennglas and Reconnect.');
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  staleCheck();
  let res: Response;
  try {
    res = await fetch(BASE + path, init);
  } catch (e) {
    // fetch gibt nach 5 min ohne Antwort auf (z. B. langer Schnitt) – das Backend läuft dann noch
    if ((e as { cause?: { code?: string } }).cause?.code === 'UND_ERR_HEADERS_TIMEOUT') {
      throw new TransportError(`No answer from the Brennglas backend on ${path} within 5 minutes; it may still finish, check gallery.`);
    }
    throw new TransportError(`Brennglas backend not reachable at ${BASE} – start it with start.bat (or "pnpm dev" in app/).`);
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status} on ${path}`);
  return body;
}

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const backend = {
  models: () => call<ModelInfo[]>('/api/models'),
  workflows: () => call<WorkflowInfo[]>('/api/workflows'),
  generate: (req: GenerateRequest) => call<{ id: string }>('/api/generate', json(req)),
  lastFrame: (id: string) => call<UploadResult>(`/api/generations/${encodeURIComponent(id)}/last-frame`, { method: 'POST' }),
  concat: (body: { ids: string[]; fade: number } & Record<string, unknown>) => call<Generation>('/api/concat', json(body)),
  enhance: (req: GenerateRequest) => call<{ text: string }>('/api/enhance', json(req)),
  figures: () => call<Figure[]>('/api/figures'),
  createFigure: (req: FigureRequest) => call<Figure>('/api/figures', json(req)),
  deleteFigure: (id: string) => call<{ ok: true }>(`/api/figures/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateFigure: (id: string, p: { name?: string; kind?: FigureKind; sheetId?: string }) =>
    call<Figure>(`/api/figures/${encodeURIComponent(id)}`, { ...json(p), method: 'PATCH' }),
  renderSheet: (req: FigureSheetRequest) => call<{ sheetId: string }>('/api/figures/sheet', json(req)),
  generation: (id: string) => call<Generation>(`/api/generations/${encodeURIComponent(id)}`),
  cancel: (id: string) => call<{ ok: true }>(`/api/generations/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  remove: (id: string) => call<{ ok: true }>(`/api/generations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Nacheinander, doppelte IDs einmal; eine Ablehnung des Backends hält die übrigen nicht auf, ein TransportError beendet (träfe alle gleich). */
  async removeMany(ids: string[]): Promise<RemoveResult> {
    const r: RemoveResult = { deleted: [], failed: [], stopped: null };
    for (const id of new Set(ids)) {
      try {
        await backend.remove(id);
        r.deleted.push(id);
      } catch (e) {
        if (e instanceof TransportError) {
          r.stopped = e.message;
          break;
        }
        r.failed.push({ id, error: (e as Error).message });
      }
    }
    return r;
  },
  projects: () => call<CollectionInfo[]>('/api/collections'),
  createProject: (name: string) => call<{ id: string }>('/api/collections', json({ name })),
  activateProject: (id: string | null) => call<unknown>('/api/collections/active', { ...json({ id }), method: 'PUT' }),
  projectItems: (id: string, ids: string[], how: 'add' | 'remove') =>
    call<unknown>(`/api/collections/${encodeURIComponent(id)}/${how}`, json({ items: ids.map((x) => ({ kind: 'gen', id: x })) })),
  gallery: (limit: number, q?: string, cursor?: number, collection?: string) =>
    call<Page<Generation>>(`/api/generations?${new URLSearchParams({ limit: String(limit), ...(q ? { q } : {}), ...(cursor ? { cursor: String(cursor) } : {}), ...(collection ? { col: collection } : {}) })}`),
  async crop(id: string, r: { x: number; y: number; w: number; h: number }): Promise<string> {
    const q = new URLSearchParams({ x: String(r.x), y: String(r.y), w: String(r.w), h: String(r.h) });
    const res = await fetch(`${BASE}/api/images/${encodeURIComponent(id)}/crop?${q}`).catch(() => null);
    if (!res) throw new Error(`Brennglas backend not reachable at ${BASE}`);
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer()).toString('base64');
  },
  async thumb(id: string): Promise<string | null> {
    const res = await fetch(`${BASE}/api/images/${encodeURIComponent(id)}/thumb`).catch(() => null);
    return res?.ok ? Buffer.from(await res.arrayBuffer()).toString('base64') : null;
  },
};

/** Wie der Server Namen ablegt, ohne doppelte Leerzeichen; dazu ohne Groß/klein. */
const nameKey = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
export const findProject = (list: CollectionInfo[], ref: string) => list.find((p) => p.id === ref) ?? list.find((p) => nameKey(p.name) === nameKey(ref));
/** Projekt per Name oder ID. */
export async function toProject(ref: string): Promise<CollectionInfo> {
  const list = await backend.projects();
  const hit = findProject(list, ref);
  if (!hit) throw new Error(`No project "${ref}". ${list.length ? `Projects: ${list.map((p) => p.name).join(', ')}` : 'There are no projects yet'}; set_project with create true makes a new one`);
  return hit;
}
/** Feld project eines Auftrags; ohne Angabe entscheidet das aktive Projekt. */
export const intoProject = async (ref: string | undefined): Promise<{ collection?: string }> => (ref === undefined ? {} : { collection: (await toProject(ref)).id });

export interface RemoveResult { deleted: string[]; failed: { id: string; error: string }[]; stopped: string | null }

/** Antwort von delete_item: Gelöschtes, je Ablehnung der Grund, ein Abbruch einmal; Fehler nur, wenn nichts gelöscht wurde. */
export function removeReport(r: RemoveResult): { text: string; isError: boolean } {
  const lines = [
    ...(r.deleted.length ? [`Deleted ${r.deleted.length}: ${r.deleted.join(', ')}.`] : []),
    ...r.failed.map((f) => `Not deleted ${f.id}: ${f.error}`),
    ...(r.stopped ? [`Stopped, the rest was not tried: ${r.stopped}`] : []),
  ];
  return { text: lines.join('\n'), isError: r.deleted.length === 0 };
}


/** Gesperrt per Einzelfreigabe (license.request) ohne Bestätigung: Grund, sonst null – vor jedem Hochladen geprüft. */
export function licenceBlock(models: ModelInfo[], workflow: string): string | null {
  const m = models.find((x) => x.license.request && !x.licenseAck && Object.values(x.modes).includes(workflow));
  if (!m) return null;
  return `${typeof m.name === 'string' ? m.name : m.name.en}: licence not confirmed yet, nothing was uploaded or started. Ask the user to choose the model once `
    + `in Brennglas in the browser and confirm its licence (approval form: ${m.license.request}), then try again.`;
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff' };

/** Galerie-ID bleibt Galerie-ID, „<id>@<n>“ ist Frame n eines Galerie-Videos, „upload:<id>“ (z. B. aus last_frame) ein Upload; ein lokaler Pfad wird hochgeladen,
 *  eine Videodatei (auch „<pfad>@<n>“) wie im Video-Feld, der Server zieht daraus Frame n (Standard 0). */
export async function toSource(ref: string): Promise<ImageSource> {
  if (ref.startsWith('upload:')) return { kind: 'upload', id: ref.slice(7) };
  const at = /^([0-9a-f-]{36})@(\d+)$/i.exec(ref);
  if (at?.[1]) return { kind: 'output', id: at[1], frame: Number(at[2]) };
  const vid = /^(.+\.(?:mp4|webm|mov|mkv))(?:@(\d+))?$/i.exec(ref);
  if (vid?.[1] && existsSync(vid[1])) return { kind: 'video', source: await toVideo(vid[1]), ...(vid[2] ? { frame: Number(vid[2]) } : {}) };
  if (existsSync(ref)) {
    const type = MIME[extname(ref).toLowerCase()];
    if (!type) throw new Error(`${ref}: unsupported image type (png, jpg, webp, bmp, tif)`);
    const up = await call<UploadResult>('/api/upload', { method: 'POST', headers: { 'content-type': type }, body: readFileSync(ref) });
    return { kind: 'upload', id: up.inputId };
  }
  if (/^[0-9a-f-]{36}$/i.test(ref)) return { kind: 'output', id: ref };
  throw new Error(`${ref}: neither an existing file nor a gallery id`);
}

const VIDEO_MIME: Record<string, string> = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska' };

/** Wert eines Video-Felds: Galerie-ID oder Upload-ID bleibt, ein lokaler Pfad wird hochgeladen. */
export async function toVideo(ref: string): Promise<string> {
  if (/^[0-9a-f-]{36}$/i.test(ref) || /^[0-9a-f]{64}$/.test(ref)) return ref;
  if (!existsSync(ref)) throw new Error(`${ref}: neither an existing video file nor a gallery id`);
  const type = VIDEO_MIME[extname(ref).toLowerCase()];
  if (!type) throw new Error(`${ref}: unsupported video type (mp4, webm, mov, mkv)`);
  const up = await call<UploadResult>('/api/upload', { method: 'POST', headers: { 'content-type': type }, body: readFileSync(ref) });
  return up.inputId;
}

const AUDIO_MIME: Record<string, string> = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.ogg': 'audio/ogg' };

/** Wert eines Audio-Felds: Galerie-ID oder Name eines Uploads bleibt, ein lokaler Pfad wird hochgeladen (das Backend nimmt nur den Namen). */
export async function toAudio(ref: string): Promise<string> {
  if (/^[0-9a-f-]{36}$/i.test(ref) || /^[0-9a-f]{32}\.\w+$/.test(ref)) return ref;
  if (!existsSync(ref)) throw new Error(`${ref}: neither an existing audio file nor a gallery id`);
  const type = AUDIO_MIME[extname(ref).toLowerCase()];
  if (!type) throw new Error(`${ref}: unsupported audio type (mp3, wav, m4a, aac, flac, ogg)`);
  const up = await call<{ path: string }>('/api/audio', { method: 'POST', headers: { 'content-type': type }, body: readFileSync(ref) });
  return up.path.split(/[\\/]/).pop() ?? up.path;
}

/** Tondatei für den Schnitt: Musik aus der Galerie legt das Backend als Datei ab, ein Pfad bleibt. */
export async function toTrack(ref: string): Promise<string> {
  if (!/^[0-9a-f-]{36}$/i.test(ref)) return ref;
  return (await call<{ path: string }>(`/api/images/${encodeURIComponent(ref)}/audio-track`, { method: 'POST' })).path;
}

// gleiche Endungen wie isVideoFile im Server (video-plan.ts)
const VIDEO_SOURCE = /\.(mp4|mov|mkv|webm|avi|m4v)$/i;

/** Hochskalieren: Frame-Ordner oder Videodatei → Video-Job, alles andere (Galerie-ID, Upload, Bilddatei) → Bild. */
export function upscaleKind(ref: string): 'video' | 'image' {
  if (!isAbsolute(ref) || !existsSync(ref)) return 'image';
  const s = statSync(ref);
  return s.isDirectory() || (s.isFile() && VIDEO_SOURCE.test(ref)) ? 'video' : 'image';
}

/** Galerie-Video als Datei für den Video-Job; fester Name, damit ein zweiter Lauf im selben Ziel fortsetzt statt abzulehnen. */
export async function galleryVideoFile(id: string): Promise<string> {
  const res = await fetch(`${BASE}/api/images/${encodeURIComponent(id)}/video`).catch(() => null);
  if (!res?.ok) throw new Error(`${id}: no video file in the gallery`);
  const file = join(tmpdir(), `brennglas-${id}${res.headers.get('content-type')?.includes('webm') ? '.webm' : '.mp4'}`);
  if (!existsSync(file)) writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

export const en = (t: Text | undefined): string | undefined => (t === undefined ? undefined : typeof t === 'string' ? t : t.en);

/** Enum-Werte dürfen auch als Anzeigename kommen („Arc left“ statt des ganzen Satzes). */
export function resolveEnum(spec: FieldSpec, raw: string): string {
  if (spec.options?.includes(raw)) return raw;
  const want = raw.trim().toLowerCase();
  const hit = spec.options?.find((o) => {
    const l = spec.optionLabels?.[o];
    return [typeof l === 'string' ? l : l?.en, typeof l === 'string' ? undefined : l?.de].some((x) => x?.toLowerCase() === want);
  });
  if (hit === undefined) throw new Error(`"${raw}" is not an option; use list_models to see the options`);
  return hit;
}
