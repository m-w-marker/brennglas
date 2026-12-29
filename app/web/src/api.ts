import type { AudioInfo, ChainRequest, ClaudeConfig, CollectionInfo, CollectionRef, CopyResult, DurationStats, EditProject, Figure, FigureRequest, FigureSheetRequest, GenerateRequest, Generation, GenerationFilter, Health, MemoryStats, ModelInfo, Page, ProjectInfo, ProjectKind, QueueItem, SseEvent, Text, UploadResult, WorkflowInfo } from '@brennglas/shared';

/** Der Typ kommt aus der Windows-Registry und ist uneinheitlich (.aac = audio/vnd.dlna.adts); die Endung entscheidet. */
function audioType(file: File): string {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return ({ mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg' } as Record<string, string>)[ext] ?? file.type;
}

/** Auch hier entscheidet die Endung: .mkv kommt unter Windows oft ohne Typ. */
function videoType(file: File): string {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return ({ mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska' } as Record<string, string>)[ext] ?? file.type;
}

/** Rohdaten per XHR statt fetch, weil nur so der Fortschritt des Hochladens sichtbar ist. */
function sendFile<T>(url: string, type: string, file: Blob, onProgress: (share: number) => void): Promise<T> {
  return new Promise<T>((ok, fail) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('content-type', type);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      const body = (() => { try { return JSON.parse(xhr.responseText) as T & { error?: string }; } catch { return null; } })();
      if (xhr.status >= 200 && xhr.status < 300 && body) ok(body);
      else fail(new Error(body?.error ?? `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => fail(new Error('Upload failed'));
    xhr.send(file);
  });
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

/** Bytes der laufenden keepalive-Anfragen (Grenze 64 KiB für alle zusammen). */
let keepBytes = 0;

const send = <T>(method: string, url: string, body: unknown) =>
  fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => json<T>(r));
/** Jede Änderung an Projekten antwortet mit der neuen Liste. */
type Changed = { collections: CollectionInfo[] };

export const api = {
  workflows: () => fetch('/api/workflows').then((r) => json<WorkflowInfo[]>(r)),
  models: () => fetch('/api/models').then((r) => json<ModelInfo[]>(r)),
  health: () => fetch('/api/health').then((r) => json<Health>(r)),
  generation: (id: string) => fetch(`/api/generations/${id}`).then((r) => json<Generation>(r)),
  inputSize: (id: string) => fetch(`/api/images/${id}/input-size`).then((r) => json<{ width: number; height: number }>(r)),
  chain: (id: string) => fetch(`/api/generations/${id}/chain`).then((r) => json<Generation[]>(r)),
  upload: (file: Blob) =>
    fetch('/api/upload', { method: 'POST', headers: { 'content-type': file.type }, body: file }).then((r) => json<UploadResult>(r)),
  /** Quelle zum Hochskalieren, gestreamt (GB groß). */
  uploadVideoSource: (file: File, onProgress: (share: number) => void) =>
    sendFile<{ path?: string }>(`/api/video-source?name=${encodeURIComponent(file.name)}`, 'application/octet-stream', file, onProgress).then((b) => {
      if (!b.path) throw new Error('Upload failed');
      return { path: b.path };
    }),
  /** Video wie im Video-Feld (gleicher Inhalt = gleiche ID), mit Fortschritt; für ein Bildfeld, das einen Frame daraus nimmt. */
  uploadVideo: (file: File, onProgress: (share: number) => void) => sendFile<UploadResult>('/api/upload', videoType(file), file, onProgress),
  generations: (cursor: number | null, filter: GenerationFilter = {}, limit = 40) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (cursor) q.set('cursor', String(cursor));
    if (filter.q) q.set('q', filter.q);
    if (filter.favorite) q.set('fav', '1');
    if (filter.collection) q.set('col', filter.collection);
    if (filter.workflows) q.set('wf', filter.workflows.join(','));
    if (filter.notWorkflows?.length) q.set('nowf', filter.notWorkflows.join(','));
    return fetch(`/api/generations?${q}`).then((r) => json<Page<Generation>>(r));
  },
  claudeConfig: () => fetch('/api/claude-config').then((r) => json<ClaudeConfig>(r)),
  durations: () => fetch('/api/generations/durations').then((r) => json<DurationStats>(r)),
  usedWorkflows: () => fetch('/api/generations/workflows').then((r) => json<string[]>(r)),
  loras: (workflow: string) => fetch(`/api/loras/${encodeURIComponent(workflow)}`)
    .then((r) => json<{ options: string[]; optionLabels: Record<string, Text>; triggers: Record<string, string> }>(r)),
  favorite: (id: string, favorite: boolean) =>
    fetch(`/api/generations/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ favorite }),
    }).then((r) => json<{ favorite: boolean }>(r)),
  /** force: auch wenn ein Projekt den Eintrag nutzt (sonst 409 mit den Namen). */
  remove: (id: string, force = false) => fetch(`/api/generations/${id}${force ? '?force=1' : ''}`, { method: 'DELETE' }).then(async (r) => {
    if (r.status === 409) {
      const b = (await r.json()) as { error: string; projects?: string[] };
      throw Object.assign(new Error(b.error), { inProject: true, projects: b.projects ?? [] });
    }
    return json<{ ok: true }>(r);
  }),
  collections: () => fetch('/api/collections').then((r) => json<CollectionInfo[]>(r)),
  createCollection: (name: string) => send<Changed & { id: string }>('POST', '/api/collections', { name }),
  renameCollection: (id: string, name: string) => send<Changed>('PATCH', `/api/collections/${id}`, { name }),
  deleteCollection: (id: string) => fetch(`/api/collections/${id}`, { method: 'DELETE' }).then((r) => json<Changed>(r)),
  activateCollection: (id: string | null) => send<Changed>('PUT', '/api/collections/active', { id }),
  addToCollection: (id: string, items: CollectionRef[]) => send<Changed>('POST', `/api/collections/${id}/add`, { items }),
  removeFromCollection: (id: string, items: CollectionRef[]) => send<Changed>('POST', `/api/collections/${id}/remove`, { items }),
  collectionWorks: (id: string) => fetch(`/api/collections/${id}/works`).then((r) => json<ProjectInfo[]>(r)),
  copyCollection: (id: string, dst: string, lang: string) => send<CopyResult>('POST', `/api/collections/${id}/copy`, { dst, lang }),
  projects: (kind: ProjectKind) => fetch(`/api/projects?kind=${kind}`).then((r) => json<ProjectInfo[]>(r)),
  project: (id: string) => fetch(`/api/projects/${id}`).then((r) => json<{ id: string; kind: ProjectKind; name: string; updated: number; state: unknown; seq?: number }>(r)),
  /** leaving: beim Verlassen der Seite; keepalive übersteht das Entladen, geht aber nur bis 64 KB.
   *  seq = Zeitpunkt der Aufnahme; ist der gespeicherte Stand neuer, schreibt der Server nichts und nennt dessen seq in newer. */
  saveProject: (id: string, body: { kind: ProjectKind; name: string; state: unknown; seq: number; thumb?: string; thumbFrom?: string; from?: string }, opts: { signal?: AbortSignal; leaving?: boolean } = {}) => {
    const text = JSON.stringify(body);
    // Bytes aller laufenden keepalive-Anfragen zusammen, darüber lehnt Chrome still ab (Umlaute, beide Leisten); ohne geht es vor der Rückfrage hinaus
    const size = opts.leaving && text.length < 60000 ? new Blob([text]).size : Infinity;
    const keepalive = keepBytes + size < 60000;
    if (keepalive) keepBytes += size;
    return fetch(`/api/projects/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: text, signal: opts.signal, keepalive })
      .finally(() => { if (keepalive) keepBytes -= size; })
      .then((r) => json<{ id: string; name: string; updated: number; missing: string[]; newer?: number }>(r));
  },
  renameProject: (id: string, name: string, signal?: AbortSignal) =>
    fetch(`/api/projects/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }), signal }).then((r) => json<{ ok: true }>(r)),
  importProject: (file: File) =>
    fetch('/api/projects/import', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: file }).then((r) => json<{ id: string; name: string; kind: ProjectKind }>(r)),
  deleteProject: (id: string, signal?: AbortSignal) => fetch(`/api/projects/${id}`, { method: 'DELETE', signal }).then((r) => json<{ ok: true }>(r)),
  projectFile: (id: string, png: Blob, signal?: AbortSignal) =>
    fetch(`/api/projects/${id}/files`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: png, signal }).then((r) => json<{ id: string }>(r)),
  /** Quellen, die fehlen und darum nicht in die Exportdatei kommen. */
  projectExportCheck: (id: string) => fetch(`/api/projects/${id}/export?check=1`).then((r) => json<{ missing: string[] }>(r)),
  cancel: (id: string) => fetch(`/api/generations/${id}/cancel`, { method: 'POST' }).then((r) => json<{ ok: true }>(r)),
  openFolder: (id?: string) =>
    fetch('/api/open-folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }).then((r) => json<{ ok: true }>(r)),
  queue: () => fetch('/api/queue').then((r) => json<QueueItem[]>(r)),
  toFront: (id: string) => fetch(`/api/generations/${id}/front`, { method: 'POST' }).then((r) => json<{ ok: true }>(r)),
  licenseAck: (model: string) => fetch(`/api/models/${encodeURIComponent(model)}/license`, { method: 'POST' }).then((r) => json<{ ok: true }>(r)),
  /** Bildrate, Frame-Zahl, Länge (wie der Server sie prüft) und Maße eines Videos; mit save landet der Frame als Galerie-Bild (id). */
  videoFrame: (source: string, frame: number, save: boolean) => fetch('/api/video-frame', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, frame, save }),
  }).then((r) => json<{ fps: number; frames: number; duration: number; width: number; height: number; id?: string }>(r)),
  memory: () => fetch('/api/comfy/memory').then((r) => json<MemoryStats>(r)),
  freeVram: () => fetch('/api/comfy/free', { method: 'POST' }).then((r) => json<{ ok: true }>(r)),
  enhance: (req: GenerateRequest) =>
    fetch('/api/enhance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) })
      .then((r) => json<{ text: string }>(r)),
  figures: () => fetch('/api/figures').then((r) => json<Figure[]>(r)),
  createFigure: (req: FigureRequest) =>
    fetch('/api/figures', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) }).then((r) => json<Figure>(r)),
  /** Vorschau: Blatt rechnen, ohne schon eine Figur anzulegen. */
  figureSheet: (req: FigureSheetRequest) =>
    fetch('/api/figures/sheet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) }).then((r) => json<{ sheetId: string }>(r)),
  deleteFigure: (id: string) => fetch(`/api/figures/${id}`, { method: 'DELETE' }).then((r) => json<{ ok: true }>(r)),
  /** Musik für den Schnitt; die Antwort ist der Pfad, den concat als music nimmt. */
  uploadAudio: (file: File) =>
    fetch('/api/audio', { method: 'POST', headers: { 'content-type': audioType(file) }, body: file }).then((r) => json<{ path: string }>(r)),
  /** Länge, Tempo und Tonart eines Stücks; source = Galerie-ID oder Dateiname aus uploadAudio. */
  audioInfo: (source: string) => fetch(`/api/audio-info?source=${encodeURIComponent(source)}`).then((r) => json<AudioInfo>(r)),
  /** Musikstück der Galerie als Datei für den Schnitt, Antwort wie bei uploadAudio. */
  audioTrack: (id: string) => fetch(`/api/images/${id}/audio-track`, { method: 'POST' }).then((r) => json<{ path: string; name: string }>(r)),
  concat: (body: Record<string, unknown>) =>
    fetch('/api/concat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => json<Generation>(r)),
  concatPreview: (body: Record<string, unknown>) =>
    fetch('/api/concat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => json<{ url: string; duration: number }>(r)),
  /** Bildbearbeitung: hochgeladenes Ergebnis + Projekt → neuer Galerie-Eintrag. */
  imageEdit: (image: string, project: EditProject) =>
    fetch('/api/image-edit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image, project }) }).then((r) => json<Generation>(r)),
  /** Bilderkette: je Bildpaar ein Auftrag, am Ende ein Film (filmId null bei nur einem Paar). */
  imageChain: (req: ChainRequest) =>
    fetch('/api/chain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) }).then((r) => json<{ ids: string[]; filmId: string | null }>(r)),
  generate: (req: GenerateRequest) =>
    fetch('/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req),
    }).then((r) => json<{ id: string }>(r)),
};

export const imageUrl = (id: string, kind: 'full' | 'preview' | 'thumb' | 'input') => `/api/images/${id}/${kind}`;
export const inputUrl = (inputId: string) => `/api/inputs/${inputId}`;
export const videoUrl = (id: string) => `/api/images/${id}/video`;
export const audioUrl = (id: string, format?: 'mp3' | 'ogg') => `/api/images/${id}/audio${format ? `?format=${format}` : ''}`;
export const projectExportUrl = (id: string) => `/api/projects/${id}/export`;
export const projectThumbUrl = (id: string, updated: number) => `/api/projects/${id}/thumb?v=${updated}`;
export const projectFileUrl = (id: string, name: string) => `/api/projects/${id}/files/${name}`;
/** Frame eines Videos als Bild (Standbild im Schnitt). */
export const frameUrl = (id: string, at: number) => `/api/images/${id}/frame?at=${at}`;
export const refUrl = (id: string, n: number) => `/api/images/${id}/ref/${n}`;
/** Drag-Typ für Galerie-Bilder, Inhalt ist die Generation-ID. */
export const GEN_DRAG = 'application/x-brennglas-generation';
/** Zusätzlich bei Musik: während des Ziehens sind nur die Typen lesbar, nicht der Inhalt. */
export const MUSIC_DRAG = 'application/x-brennglas-music';
/** Alle gewählten Kacheln als JSON-Liste, für Ziele, die mehrere nehmen (Projekte). */
export const GENS_DRAG = 'application/x-brennglas-generations';

/** EventSource verbindet sich bei Abbruch selbst neu; was in der Lücke gesendet wurde, holt onReconnect nach. */
export function subscribe(onEvent: (ev: SseEvent) => void, onReconnect: () => void = () => {}): void {
  let opened = false;
  const open = (): void => {
    const es = new EventSource('/api/events');
    es.onopen = () => { if (opened) onReconnect(); opened = true; };
    es.onmessage = (m) => onEvent(JSON.parse(m.data as string) as SseEvent);
    // Antwortet der Vite-Proxy beim Backend-Neustart mit 500, gibt EventSource endgültig auf – dann selbst neu.
    es.onerror = () => { if (es.readyState === EventSource.CLOSED) setTimeout(open, 2000); };
  };
  open();
}
