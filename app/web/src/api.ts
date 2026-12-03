import type { ClaudeConfig, DurationStats, EditProject, Figure, FigureRequest, FigureSheetRequest, GenerateRequest, Generation, GenerationFilter, Health, MemoryStats, ModelInfo, Page, QueueItem, SseEvent, Text, UploadResult, WorkflowInfo } from '@brennglas/shared';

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
  remove: (id: string) => fetch(`/api/generations/${id}`, { method: 'DELETE' }).then((r) => json<{ ok: true }>(r)),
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
  concat: (body: Record<string, unknown>) =>
    fetch('/api/concat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => json<Generation>(r)),
  concatPreview: (body: Record<string, unknown>) =>
    fetch('/api/concat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => json<{ url: string; duration: number }>(r)),
  /** Bildbearbeitung: hochgeladenes Ergebnis + Projekt → neuer Galerie-Eintrag. */
  imageEdit: (image: string, project: EditProject) =>
    fetch('/api/image-edit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image, project }) }).then((r) => json<Generation>(r)),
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
export const refUrl = (id: string, n: number) => `/api/images/${id}/ref/${n}`;
/** Drag-Typ für Galerie-Bilder, Inhalt ist die Generation-ID. */
export const GEN_DRAG = 'application/x-brennglas-generation';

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
