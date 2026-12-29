import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import sharp from 'sharp';
import { AUDIO_NAME, CUT_ASPECTS, FX_KINDS, fxActive, GAP_MIN, PROJECT_KINDS, type ProjectKind, gradeActive, parseAudio, parseEffect, parseFrame, parseText, STILL_MAX, STILL_MIN, STILL_MOTIONS, type CutAspect, type StillMotion, MAX_EXTRA_VIEWS, parseClipGrade, parseEditProject, parseGrade, SHEET_IMPORT, sheetTemplateDefault, uploadedSheet } from '@brennglas/shared';
import type { AudioInfo, After, ChainRequest, ClaudeConfig, FigureKind, FigureSheetRequest, GenerateRequest, ImageSource, ModelInfo, ParamValue, UploadResult, WorkflowInfo } from '@brennglas/shared';
import type { Workflow } from '../comfy/workflow.ts';
import { concatClips, frameAt, probe, sourceFrame, type ConcatOptions } from '../clips.ts';
import { dropCut, renderCut } from '../film.ts';
import { frameCount, saveVideoInput, videoInputPath } from '../video-input.ts';
import { isVideoFile, videoStem } from '../video-plan.ts';
import { PlanError, TRANSITIONS, type CutFormat, type Join, type ShotEdit, type Transition } from '../concat-plan.ts';
import { activeCollection,
  deleteFigure, deleteGeneration, figureUsing, finishDone, getChain, getFigure, getRow, insertFigure, insertGeneration, listFigures, listGenerations,
  licenseAcked, refsOf, setFavorite, setLicenseAck, toApi, durationStats, updateFigure, usedWorkflows, type DB,
} from '../db.ts';
import { makeSheet as makeSheetOf, SheetError, sheetProblem } from '../figures.ts';
import { addClient, broadcast } from '../events.ts';
import { cropRegion, inputPaths, saveInput, saveOutput } from '../images.ts';
import { exportFileName, exportMissing, exportProject, importProject, storeHashed } from '../project-io.ts';
import { copyCollection } from '../collection-copy.ts';
import { addItems, CollectionError, collectionsOf, collectionWorks, createCollection, deleteCollection, forgetWork, getCollection, listCollections, parseRefs, removeItems, renameCollection, setActive, usedBefore, withCollections, workSaved, type KindOf, type Members } from '../collections.ts';
import { deleteProject, listProjects, parseProject, projectFile, projectId, projectsDir, projectsUsing, readProject, saveProjectFile, storeProject, writeProject } from '../projects.ts';
import { BadRequest, type Jobs } from '../jobs.ts';
import { audioInputPath, exportMusic, isExport, musicInfo } from '../music.ts';
import { licenseKey, missingFiles, type Model } from '../models.ts';
import type { Loras } from '../loras.ts';
import type { VideoJobs } from '../video.ts';
import { allowedHost, allowedWrite } from '../origin.ts';
import { APP_DIR, config } from '../config.ts';

interface Deps {
  db: DB;
  jobs: Jobs;
  video: VideoJobs | null;
  workflows: Map<string, Workflow>;
  models: Model[];
  loras: Loras;
  listFolder: (folder: string) => Promise<string[]>;
  dataDir: string;
}

const KINDS = {
  full: { col: 'output_path', mime: 'image/png' },
  preview: { col: 'preview_path', mime: 'image/webp' },
  thumb: { col: 'thumb_path', mime: 'image/webp' },
  input: { col: 'input_preview_path', mime: 'image/webp' },
} as const;

const MAX_UPLOAD = 100 * 1024 * 1024;
const AUDIO_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/x-aac': 'aac', 'audio/vnd.dlna.adts': 'aac',
  'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/ogg': 'ogg',
};

const audioMime = (file: string) => Object.entries(AUDIO_EXT).find(([, e]) => `.${e}` === extname(file).toLowerCase())?.[0] ?? 'application/octet-stream';

/** Video (oder Ton) mit Range-Anfragen, sonst kann der Player nicht springen. */
function sendVideo(range: string | undefined, reply: FastifyReply, file: string, type = file.endsWith('.webm') ? 'video/webm' : 'video/mp4') {
  const size = statSync(file).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
  reply.type(type).header('accept-ranges', 'bytes');
  if (!m || (m[1] === '' && m[2] === '')) return reply.header('content-length', size).send(createReadStream(file));
  const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) return reply.code(416).header('content-range', `bytes */${size}`).send();
  return reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`).header('content-length', end - start + 1)
    .send(createReadStream(file, { start, end }));
}

/** Fremde Daten: nur wohlgeformte Quellen durchlassen. */
export function parseImages(raw: unknown): ImageSource[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new BadRequest('images must be a list');
  return raw.map((x: unknown) => {
    const s = x as { kind?: unknown; id?: unknown; index?: unknown; aspect?: unknown; frame?: unknown; source?: unknown } | null;
    if (s?.kind === 'blank' && typeof s.aspect === 'number') return { kind: 'blank', aspect: s.aspect };
    const frame = (): { frame?: number } => {
      if (s?.frame === undefined) return {};
      if (typeof s.frame === 'number' && Number.isInteger(s.frame) && s.frame >= 0) return { frame: s.frame };
      throw new BadRequest('frame: whole number from 0 expected');
    };
    // Datei prüft erst materialize (videoInputPath): nur Upload- oder Galerie-ID, nie ein Pfad
    if (s?.kind === 'video') {
      if (typeof s.source !== 'string') throw new BadRequest('Video image source without source');
      return { kind: 'video', source: s.source, ...frame() };
    }
    if (typeof s?.id !== 'string') throw new BadRequest('Image source without id');
    if (s.kind === 'upload') return { kind: s.kind, id: s.id };
    if (s.kind === 'output') return { kind: 'output', id: s.id, ...frame() };
    if (s.kind === 'input' && typeof s.index === 'number' && Number.isInteger(s.index) && s.index >= 0) return { kind: 'input', id: s.id, index: s.index };
    throw new BadRequest(`Unknown image source ${String(s.kind)}`);
  });
}

/** „Danach“ aus fremden Daten; ob die Workflows passen, prüft Jobs.create. */
export function parseAfter(raw: unknown): After | undefined {
  if (raw === undefined) return undefined;
  const a = raw as { upscale?: unknown; interp?: unknown } | null;
  const name = (v: unknown) => v === undefined || typeof v === 'string';
  if (!a || typeof a !== 'object' || !name(a.upscale) || !name(a.interp)) throw new BadRequest('after: { upscale?, interp? } with workflow names expected');
  return { ...(a.upscale ? { upscale: a.upscale as string } : {}), ...(a.interp ? { interp: a.interp as string } : {}) };
}

/** Bilderkette aus fremden Daten; Zahl der Bilder, Felder und Längen prüft Jobs.createChain. */
export function parseChain(body: Record<string, unknown>): ChainRequest {
  if (typeof body.workflow !== 'string') throw new BadRequest('workflow is required');
  const after = parseAfter(body.after);
  const clips = (Array.isArray(body.clips) ? body.clips : []).map((x: unknown) => {
    const c = x as { prompt?: unknown; duration?: unknown } | null;
    if (typeof c?.prompt !== 'string' || !(c.duration === undefined || typeof c.duration === 'number')) throw new BadRequest('clips: [{ prompt, duration? }] expected, one per pair of images');
    return { prompt: c.prompt, ...(c.duration === undefined ? {} : { duration: c.duration }) };
  });
  return {
    workflow: body.workflow, images: parseImages(body.images) ?? [], clips, ...(after ? { after } : {}),
    params: body.params && typeof body.params === 'object' ? (body.params as Record<string, ParamValue>) : {},
  };
}

export function registerApi(app: FastifyInstance, { db, jobs, video, workflows, models, loras, listFolder, dataDir }: Deps): void {
  app.addHook('onRequest', async (req, reply) => {
    if (!allowedHost(req.headers.host, config.host)) return reply.code(403).send({ error: 'Unknown host rejected' });
    if (!allowedWrite(req.method, req.headers.origin, req.headers.host)) {
      return reply.code(403).send({ error: 'Request from a foreign site rejected' });
    }
  });

  app.get('/api/models', async (): Promise<ModelInfo[]> => {
    const missing = await missingFiles(models, listFolder).catch(() => null);
    return models.map(({ spec, downloads }) => ({ ...spec, missing: missing?.get(spec.id) ?? null, downloads, licenseAck: licenseAcked(db, licenseKey(spec)) }));
  });

  // Lizenzdialog der Oberfläche: Bestätigung gilt für die aktuelle Lizenz dieses Modells (Schreibzugriff nur vom eigenen Origin)
  app.post('/api/models/:id/license', async (req, reply) => {
    const spec = models.find((m) => m.spec.id === (req.params as { id: string }).id)?.spec;
    if (!spec) return reply.code(404).send({ error: 'Unknown model' });
    setLicenseAck(db, spec.id, licenseKey(spec));
    return { ok: true };
  });

  app.get('/api/workflows', async (): Promise<WorkflowInfo[]> => {
    // Hängt ComfyUI, lädt die Seite nach 2 s trotzdem – mit der LoRA-Auswahl vom letzten Mal
    await Promise.race([loras.refresh(workflows.values()), new Promise((r) => setTimeout(r, 2000))]);
    return [...workflows.values()].map(({ map }) => ({
      name: map.name, label: map.label, submit: map.submit, kind: map.kind, refs: map.refs?.max ?? 0, refToken: map.refs?.token, scale: map.scale,
      inputs: { ...map.job, ...Object.fromEntries(Object.entries(map.inputs).filter(([, s]) => !s.hidden)) },
    }));
  });

  // Hilfe „Mit Claude verbinden“: process.execPath ist das Node, das gerade läuft (auch das portable des Installers)
  app.get('/api/claude-config', async (): Promise<ClaudeConfig> => ({ node: process.execPath, script: join(APP_DIR, 'mcp', 'src', 'index.ts') }));

  // Beim Öffnen der Auswahl: eigene LoRAs, die seit dem Laden der Seite dazugekommen sind
  app.get<{ Params: { workflow: string } }>('/api/loras/:workflow', async (req, reply) => {
    const wf = workflows.get(req.params.workflow);
    const spec = wf && Object.values(wf.map.inputs).find((x) => x.loras);
    if (!wf || !spec) return reply.code(404).send({ error: 'Workflow without LoRA choice' });
    await loras.refresh([wf]);
    return { options: spec.options ?? [], optionLabels: spec.optionLabels ?? {}, triggers: spec.triggers ?? {} };
  });

  // Rohdaten statt multipart: der Browser schickt die Datei direkt als Body, ohne Zusatzpaket.
  app.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: MAX_UPLOAD }, (_req, body, done) => done(null, body));
  // Quellvideos (Video zu Video) sind oft über 100 MB: gestreamt auf die Platte wie /api/video-source
  app.addContentTypeParser(/^video\//, (_req, payload, done) => done(null, payload));

  // Quelle zum Hochskalieren: kann GB groß sein, darum gestreamt auf die Platte statt in den Speicher; die Antwort ist der Pfad
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
  app.post('/api/video-source', async (req, reply) => {
    const name = String((req.query as { name?: unknown }).name ?? '');
    if (!isVideoFile(name)) return reply.code(400).send({ error: 'Video file expected (mp4, mov, mkv, webm)' });
    const dir = join(dataDir, 'inputs', 'video-src');
    mkdirSync(dir, { recursive: true });
    // grenze: Quellen bleiben liegen (Fortsetzen, Nochmal), aufräumen wenn inputs/video-src wächst
    const file = join(dir, `${videoStem(name)}-${randomUUID().slice(0, 8)}${extname(name).toLowerCase()}`);
    try {
      await pipeline(req.body as Readable, createWriteStream(`${file}.part`));
      renameSync(`${file}.part`, file);
      await probe(file);
      return { path: file };
    } catch (e) {
      rmSync(`${file}.part`, { force: true });
      rmSync(file, { force: true });
      return reply.code(400).send({ error: `Not a readable video: ${(e as Error).message}` });
    }
  });

  app.post('/api/upload', { bodyLimit: MAX_UPLOAD }, async (req, reply) => {
    // Video-Felder: Ablage nach Inhalt, ffprobe prüft, dass es wirklich ein Video ist
    const type = String(req.headers['content-type'] ?? '');
    if (type.startsWith('video/')) {
      try {
        const saved = await saveVideoInput(dataDir, req.body as Readable, type);
        const info = await probe(join(dataDir, saved.rel)).catch((e: unknown) => {
          // nur Neues wegräumen: ein schon vorhandenes Video kann an Galerie-Einträgen hängen
          if (saved.created) rmSync(join(dataDir, saved.rel), { force: true });
          throw e;
        });
        const res: UploadResult = { inputId: saved.inputId, width: info.width, height: info.height };
        return res;
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return reply.code(415).send({ error: 'Expects an image or video as body (Content-Type image/… or video/…)' });
    }
    try {
      const saved = await saveInput(dataDir, req.body);
      const res: UploadResult = { inputId: saved.inputId, width: saved.width, height: saved.height };
      return res;
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  // Musik für den Schnitt, ebenfalls als Rohdaten; die Antwort ist der Pfad, den /api/concat als music nimmt
  app.addContentTypeParser(/^audio\//, { parseAs: 'buffer', bodyLimit: MAX_UPLOAD }, (_req, body, done) => done(null, body));
  app.post('/api/audio', { bodyLimit: MAX_UPLOAD }, async (req, reply) => {
    const ext = AUDIO_EXT[String(req.headers['content-type']).split(';')[0]?.trim() ?? ''];
    if (!ext || !Buffer.isBuffer(req.body) || req.body.length === 0) {
      return reply.code(415).send({ error: 'Expects an audio file (mp3, wav, m4a, aac, flac, ogg)' });
    }
    const file = join(dataDir, 'audio', `${createHash('sha256').update(req.body).digest('hex').slice(0, 32)}.${ext}`);
    storeHashed(file, req.body);
    return { path: file };
  });
  // Musik für die Live-Wiedergabe im Schnitt; nur Namen wie beim Hochladen, kein Pfad
  app.get('/api/audio/:name', async (req, reply) => {
    const name = (req.params as { name: string }).name;
    const file = AUDIO_NAME.test(name) ? join(dataDir, 'audio', name) : '';
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Music not found' });
    return sendVideo(req.headers.range, reply, file, audioMime(file));
  });

  // Tempo und Tonart fürs Cover: eigene Stücke nennen sie aus dem Auftrag, fremde werden ausgewertet
  app.get('/api/audio-info', async (req, reply): Promise<AudioInfo | FastifyReply> => {
    const { source } = req.query as { source?: unknown };
    try {
      const rel = audioInputPath(source, (id) => getRow(db, id)?.audio_path ?? null, (r) => existsSync(join(dataDir, r)));
      const row = getRow(db, String(source));
      return await musicInfo(join(dataDir, rel), row ? toApi(row).params : {});
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  /** Projekt aus einem Auftrag; unbekannt = Fehler, sonst landete das Ergebnis still woanders. */
  const collectionOf = (raw: unknown): string | undefined => {
    if (raw === undefined) return undefined;
    if (typeof raw !== 'string' || !getCollection(db, raw)) throw new BadRequest('collection: project not found');
    return raw;
  };

  app.post('/api/generate', async (req, reply) => {
    const body = req.body as Partial<GenerateRequest> | undefined;
    if (typeof body?.workflow !== 'string' || (body.prompt !== undefined && typeof body.prompt !== 'string')) {
      return reply.code(400).send({ error: 'workflow is required, prompt must be text' });
    }
    const params = body.params && typeof body.params === 'object' ? body.params : {};
    try {
      if (video?.owns(body.workflow)) {
        if (body.figures?.length) return reply.code(400).send({ error: 'Video upscale cannot place figures in scenes' });
        if (body.after) return reply.code(400).send({ error: 'after is only for generated images and videos' });
        return { id: video.create(body.workflow, params, collectionOf(body.collection)) };
      }
      const figures = Array.isArray(body.figures) ? body.figures.filter((x): x is string => typeof x === 'string') : undefined;
      const aspect = typeof body.aspect === 'number' ? body.aspect : undefined;
      const collection = collectionOf(body.collection);
      const id = await jobs.create({
        workflow: body.workflow, prompt: body.prompt, params, images: parseImages(body.images), series: body.series, figures, aspect, after: parseAfter(body.after), ...(collection ? { collection } : {}),
      });
      return { id };
    } catch (e) {
      return reply.code(e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  app.post('/api/chain', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const collection = collectionOf(body.collection);
      return await jobs.createChain({ ...parseChain(body), ...(collection ? { collection } : {}) });
    } catch (e) {
      return reply.code(e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  app.get('/api/figures', async () => listFigures(db));

  // FLUX und Qwen zeichnen Blätter erst in 4 MP sauber (grobe Augen und Münder in 2 MP, FLUX gemessen 23.11.2026)
  const SHEET_MEGAPIXELS: Record<string, number> = { 'flux3-edit': 4, 'qwen21-edit': 4 };

  const parseKind = (k: unknown): FigureKind => {
    if (k === 'person' || k === 'creature' || k === 'product') return k;
    throw new BadRequest('kind: person, creature or product');
  };

  /** Blatt-Auftrag prüfen, bauen lässt ihn figures.ts (makeSheet). → plan_figurenblatt */
  async function makeSheet(body: Partial<FigureSheetRequest>): Promise<string> {
    // vor den Fotos festhalten: bis sie bereit sind, kann ein anderes Projekt aktiv sein
    const into = activeCollection(db);
    const kind = parseKind(body.kind);
    const map = typeof body.workflow === 'string' ? workflows.get(body.workflow)?.map : undefined;
    if (!map || !('prompt' in map.inputs) || !map.refs?.token || map.refs.max < 1) {
      throw new BadRequest('workflow must be an edit workflow with reference images');
    }
    // Galerie-Videos über materialize: Frame 0 bzw. frame wie im Bildfeld, nicht das Vorschaubild
    const photos = async (raw: unknown) => jobs.materialize((parseImages(raw) ?? []).map((s) => {
      if (s.kind === 'blank') throw new BadRequest('A blank canvas is not a photo');
      return s;
    }));
    // Ein Feld neu: Blatt muss fertig sein; Porträt und weitere Ansichten kommen sonst von dort
    const r = body.redo as { sheetId?: unknown; panel?: unknown } | undefined;
    if (r !== undefined && (typeof r?.sheetId !== 'string' || typeof r.panel !== 'number')) throw new BadRequest('redo: { sheetId, panel } expected');
    const base = r ? getRow(db, r.sheetId as string) : undefined;
    if (r && base?.status !== 'done') throw new BadRequest('redo: the sheet is not finished or does not exist');
    if (base) {
      // Nur Blätter im Raster: gerechnet (sheetKind, ältere über ihre Figur) oder aus Fotos je Feld; ein eigenes Blatt hat eigenen Aufbau
      const g = toApi(base);
      const grid = uploadedSheet(g) ? false : g.workflow === SHEET_IMPORT ? g.prompt === 'Blatt aus Fotos' : g.params.sheetKind !== undefined || figureUsing(db, base.id) !== null;
      if (!grid) throw new BadRequest('redo: only for figure sheets rendered by a model or made from photos per panel, not for an uploaded sheet or another image');
      if (g.params.sheetKind !== undefined && g.params.sheetKind !== kind) throw new BadRequest(`redo: the sheet is a ${String(g.params.sheetKind)} sheet, not ${kind}`);
    }
    const old = (index: number): ImageSource => ({ kind: 'input', id: (base as { id: string }).id, index });
    const [portrait] = body.portrait === undefined && base ? [old(1)] : await photos([body.portrait]);
    if (!portrait) throw new BadRequest('Portrait missing');
    const extra = body.extra === undefined && base && body.portrait === undefined
      ? Array.from({ length: Math.max(0, refsOf(base).length - 1) }, (_, i) => old(i + 2)) : await photos(body.extra);
    if (body.views !== undefined && !Array.isArray(body.views)) throw new BadRequest('views must be a list');
    const views = await Promise.all((body.views ?? []).map(async (v) => (v === null ? null : (await photos([v]))[0] ?? null)));
    const [sheet] = await photos(body.sheet === undefined ? undefined : [body.sheet]);
    if (extra.length > MAX_EXTRA_VIEWS) throw new BadRequest(`At most ${MAX_EXTRA_VIEWS} extra views`);
    if (1 + extra.length > map.refs.max) throw new BadRequest(`${map.name} takes at most ${map.refs.max} reference images`);
    const mp = SHEET_MEGAPIXELS[map.name];
    try {
      return await makeSheetOf({
        kind, map, portrait, extra, views, ...(sheet ? { sheet } : {}),
        ...(r && base ? { redo: { sheetId: base.id, panel: (r.panel as number) - 1 } } : {}),
        outfit: typeof body.outfit === 'string' ? body.outfit.trim().slice(0, 200) : '',
        template: typeof body.template === 'boolean' ? body.template : sheetTemplateDefault(map.name),
        megapixels: mp ?? Number(map.inputs.megapixels?.default ?? 2),
        params: mp ? { megapixels: mp } : {},
      }, {
        samplesDir: config.samplesDir, read: (s) => jobs.readSource(s),
        importImage: (png, d) => jobs.importImage(png, d, into),
        saveInput: async (png) => (await saveInput(dataDir, png)).inputId,
        create: (req, meta) => jobs.create(req, meta, undefined, into),
      });
    } catch (e) {
      throw e instanceof SheetError ? new BadRequest(e.message) : e;
    }
  }

  // Vorschau: Blatt rechnen, ohne schon eine Figur anzulegen; neu würfeln = noch einmal aufrufen
  app.post('/api/figures/sheet', async (req, reply) => {
    try {
      return { sheetId: await makeSheet((req.body ?? {}) as Partial<FigureSheetRequest>) };
    } catch (e) {
      return reply.code(e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  /** Claude wählt Figuren per Name, darum eindeutig; selfId = die Figur, die gerade umbenannt wird. */
  const parseName = (raw: unknown, selfId?: string): string => {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name || name.length > 60) throw new BadRequest('Name missing or longer than 60 characters');
    if (listFigures(db).some((f) => f.id !== selfId && f.name.toLowerCase() === name.toLowerCase())) throw new BadRequest(`A figure "${name}" already exists`);
    return name;
  };

  /** Fertiges Blatt aus der Galerie; selfId darf es schon besitzen. */
  const takeSheet = (sheetId: string, selfId?: string): string => {
    const row = getRow(db, sheetId);
    const own = selfId !== undefined && getFigure(db, selfId)?.sheetId === sheetId;
    const problem = sheetProblem(row?.status, row ? refsOf(row).length : 0, row && !own ? figureUsing(db, row.id) : null);
    if (problem || !row) throw new BadRequest(problem ?? 'Sheet not found');
    return row.id;
  };

  // Zwei gleichzeitige Anfragen kommen beide an parseName vorbei, den Rest fängt der UNIQUE-Index (DB v9)
  const figureFailed = (reply: FastifyReply, e: unknown) => {
    if ((e as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE') return reply.code(400).send({ error: 'A figure with this name already exists' });
    return reply.code(e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
  };

  // Figur speichern: aus einer Vorschau (sheetId) oder in einem Zug (MCP), dann wird das Blatt erst gerechnet
  app.post('/api/figures', async (req, reply) => {
    const body = (req.body ?? {}) as Partial<FigureSheetRequest> & { name?: unknown; sheetId?: unknown };
    try {
      const name = parseName(body.name);
      const kind = parseKind(body.kind);
      let sheetId: string;
      if (typeof body.sheetId === 'string') {
        sheetId = takeSheet(body.sheetId);
      } else {
        sheetId = await makeSheet(body);
      }
      const id = randomUUID();
      insertFigure(db, { id, name, kind, sheetId });
      broadcast({ type: 'figures' });
      return listFigures(db).find((f) => f.id === id);
    } catch (e) {
      return figureFailed(reply, e);
    }
  });

  // Ändern: Name, Art und/oder ein fertiges neues Blatt; das alte Blatt bleibt in der Galerie
  app.patch('/api/figures/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!getFigure(db, id)) return reply.code(404).send({ error: 'Not found' });
    const body = (req.body ?? {}) as { name?: unknown; kind?: unknown; sheetId?: unknown };
    try {
      if (body.sheetId !== undefined && typeof body.sheetId !== 'string') throw new BadRequest('sheetId must be an ID');
      updateFigure(db, id, {
        ...(body.name === undefined ? {} : { name: parseName(body.name, id) }),
        ...(body.kind === undefined ? {} : { kind: parseKind(body.kind) }),
        ...(typeof body.sheetId === 'string' ? { sheetId: takeSheet(body.sheetId, id) } : {}),
      });
      broadcast({ type: 'figures' });
      return listFigures(db).find((f) => f.id === id);
    } catch (e) {
      return figureFailed(reply, e);
    }
  });

  app.delete('/api/figures/:id', async (req, reply) => {
    if (!deleteFigure(db, (req.params as { id: string }).id)) return reply.code(404).send({ error: 'Not found' });
    broadcast({ type: 'figures' });
    return { ok: true };
  });

  app.get('/api/generations', async (req) => {
    const q = req.query as { cursor?: string; limit?: string; q?: string; fav?: string; wf?: string; nowf?: string; col?: string };
    const cursor = q.cursor ? Number(q.cursor) : null;
    const limit = Math.min(Math.max(Number(q.limit) || 40, 1), 200);
    const list = (s: string | undefined) => (typeof s === 'string' ? s.split(',').filter(Boolean) : undefined);
    return listGenerations(db, Number.isFinite(cursor) ? cursor : null, limit,
      { q: q.q, favorite: q.fav === '1', workflows: list(q.wf), notWorkflows: list(q.nowf), collection: q.col });
  });

  app.get('/api/generations/workflows', async () => usedWorkflows(db));
  app.get('/api/generations/durations', async () => durationStats(db));

  app.get('/api/generations/:id', async (req, reply) => {
    const row = getRow(db, (req.params as { id: string }).id);
    return row ? toApi(row) : reply.code(404).send({ error: 'Not found' });
  });

  app.delete('/api/generations/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const row = getRow(db, id);
    if (!row) return reply.code(404).send({ error: 'Not found' });
    if (row.status === 'queued' || row.status === 'running') return reply.code(400).send({ error: 'Still running – cancel it first' });
    if (jobs?.uses(id)) return reply.code(400).send({ error: 'The film it belongs to is still being rendered – cancel that first' });
    if (video?.uses(id)) return reply.code(400).send({ error: 'Its upscaled or smoother version is still being rendered – cancel that first' });
    const figure = figureUsing(db, id);
    if (figure) return reply.code(400).send({ error: `Reference sheet of figure "${figure}" – delete the figure first` });
    // Ein Projekt nutzt den Eintrag: nur mit force (die Oberfläche fragt nach), das Projekt öffnet dann mit Lücke
    const using = projectsUsing(dataDir, id);
    if (using.length && (req.query as { force?: string }).force !== '1') {
      return reply.code(409).send({ error: `Used in ${using.map((n) => `"${n}"`).join(', ')}`, projects: using });
    }
    // Erst die DB, dann die Dateien: bricht das Löschen ab, bleibt höchstens eine verwaiste Datei, nie ein Eintrag ohne Bild.
    // Uploads, die ein Projekt noch nennt (Ebenen), bleiben liegen; die eigenen Dateien (Name = id) gehen auch mit force
    const keep = (f: string) => f.startsWith('inputs/') && projectsUsing(dataDir, f.split('/').pop()?.replace(/\.[^.]+$/, '') ?? f).length > 0;
    for (const rel of (deleteGeneration(db, id) ?? []).filter((f) => !keep(f))) {
      try {
        rmSync(join(dataDir, rel), { force: true });
      } catch (e) {
        console.error('Datei nicht gelöscht:', rel, (e as Error).message);
      }
    }
    broadcast({ type: 'deleted', id });
    return { ok: true };
  });

  // --- Projekte (→ plan_projekte) ---
  app.get('/api/projects', async (req) => {
    const kind = (req.query as { kind?: string }).kind;
    return withCollections(db, listProjects(dataDir, PROJECT_KINDS.includes(kind as ProjectKind) ? (kind as ProjectKind) : undefined));
  });
  app.get('/api/projects/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    try {
      const p = readProject(dataDir, id);
      return p ?? reply.code(404).send({ error: 'Project not found' });
    } catch (e) {
      return reply.code(422).send({ error: `Project file is damaged: ${(e as Error).message}` });
    }
  });
  app.get('/api/projects/:id/thumb', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const file = projectId(id) ? join(projectsDir(dataDir), `${id}.webp`) : '';
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'No thumbnail' });
    return reply.type('image/webp').header('cache-control', 'no-cache').send(readFileSync(file));
  });
  // Speichern: ganzer Stand; thumb = Bild als data-URL oder thumbFrom = Galerie-ID, deren Vorschaubild es wird
  // 256 MB: beim Verlassen gehen ungesicherte Ebenen als data-URL mit (4-MP-Foto ≈ 8 MB), 32 MB reichten nur für ~4 (Audit 22.12.)
  app.put('/api/projects/:id', { bodyLimit: 256 * 1024 * 1024 }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = (req.body ?? {}) as { kind?: unknown; name?: unknown; state?: unknown; thumb?: unknown; thumbFrom?: unknown; from?: unknown; seq?: unknown };
    const p = parseProject({ id, kind: b.kind, name: typeof b.name === 'string' ? b.name.trim() || 'Untitled' : b.name, state: b.state, updated: Date.now(), seq: b.seq });
    if (!p || b.state === undefined) return reply.code(400).send({ error: 'kind (cut | image), name and state expected' });
    let thumb: Buffer | undefined;
    try {
      const src = typeof b.thumb === 'string' && b.thumb.startsWith('data:image/') ? Buffer.from(b.thumb.split(',')[1] ?? '', 'base64')
        : typeof b.thumbFrom === 'string' ? (() => {
          const rel = getRow(db, b.thumbFrom as string)?.thumb_path;
          return rel && existsSync(join(dataDir, rel)) ? readFileSync(join(dataDir, rel)) : undefined;
        })() : undefined;
      if (src) thumb = await sharp(src).resize(320, 320, { fit: 'inside' }).webp({ quality: 80 }).toBuffer();
    } catch {
      // ohne Vorschaubild speichern, der Stand zählt
    }
    // ab hier ohne await: Prüfen und Schreiben dürfen sich nicht mit einem zweiten Sichern verschränken
    const from = typeof b.from === 'string' ? b.from : undefined;
    const isNew = !existsSync(join(projectsDir(dataDir), `${id}.json`));
    const before = usedBefore(db, dataDir, id);
    const saved = storeProject(dataDir, p, thumb, from);
    if (saved.newer === undefined) attach(id, isNew ? { from } : null, before);
    return { id, ...saved };
  });
  // Ebenen-Pixel der Bildbearbeitung (PNG); die Antwort ist der Name, den der Stand als { kind: 'project', id } nennt
  app.post('/api/projects/:id/files', { bodyLimit: MAX_UPLOAD }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!projectId(id) || !Buffer.isBuffer(req.body) || String(req.headers['content-type']) !== 'image/png') return reply.code(400).send({ error: 'PNG body expected' });
    return { id: saveProjectFile(dataDir, id, req.body) };
  });
  app.get('/api/projects/:id/files/:name', async (req, reply) => {
    const { id, name } = req.params as { id: string; name: string };
    const file = projectFile(dataDir, id, name);
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Layer file not found' });
    return reply.type('image/png').header('cache-control', 'public, max-age=31536000, immutable').send(readFileSync(file));
  });
  // Projekt als eine Datei (→ plan_projekte Phase 2)
  app.get('/api/projects/:id/export', async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      // ?check=1: nur sagen, welche Quellen fehlen und nicht in die Datei kämen
      if ((req.query as { check?: string }).check === '1') return { missing: exportMissing(db, dataDir, id) };
      const { name, zip } = exportProject(db, dataDir, id);
      const file = exportFileName(name);
      return reply.type('application/zip')
        .header('content-disposition', `attachment; filename="${file.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file)}`).send(zip);
    } catch (e) {
      return reply.code(404).send({ error: (e as Error).message });
    }
  });
  // so groß wie ein Export werden darf (zip.ts: bis 4 GB), sonst ließe sich ein großer Export nicht wieder einlesen
  const MAX_IMPORT = 4 * 1024 ** 3;
  app.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: MAX_IMPORT }, (_req, body, done) => done(null, body));
  app.post('/api/projects/import', { bodyLimit: MAX_IMPORT }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: 'Expects a .brennglas file' });
    try {
      const into = activeCollection(db);
      const fresh: string[] = [];
      const r = await importProject(db, dataDir, req.body, (id) => fresh.push(id));
      attach(r.id, { into });
      for (const id of fresh) {
        const row = getRow(db, id);
        if (row) broadcast({ type: 'done', generation: toApi(row) });
      }
      return r;
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.patch('/api/projects/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const name = (req.body as { name?: unknown } | undefined)?.name;
    if (typeof name !== 'string' || !name.trim()) return reply.code(400).send({ error: 'name expected' });
    const p = readProject(dataDir, id);
    if (!p) return reply.code(404).send({ error: 'Project not found' });
    writeProject(dataDir, { ...p, name: name.trim().slice(0, 120), updated: Date.now() });
    attach(id, null, usedBefore(db, dataDir, id));
    return { ok: true };
  });
  app.delete('/api/projects/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!deleteProject(dataDir, id)) return reply.code(400).send({ error: 'Bad project id' });
    if (forgetWork(db, id)) broadcast({ type: 'collections' });
    return { ok: true };
  });

  // --- Projekte als Sammlung (→ 016-plan_projekte) ---
  const kindOf: KindOf = (wf) => {
    const map = workflows.get(wf)?.map;
    return wf === 'concat' || map?.kind === 'video' || map?.outputs.video ? 'video' : map?.outputs.audio ? 'music' : 'image';
  };
  /** Gesichertes Werk in sein Projekt; ein Fehler dabei darf das Sichern nie als gescheitert melden. */
  function attach(id: string, isNew: Parameters<typeof workSaved>[3], before: string[] = []): void {
    try {
      const members = workSaved(db, dataDir, id, isNew, before);
      if (members) broadcast({ type: 'collections', members });
    } catch (e) {
      console.error('Zuordnung zum Projekt:', (e as Error).message);
    }
  }
  const collections = () => listCollections(db, dataDir, kindOf);
  /** Ausführen, melden, die neue Liste zurückgeben. */
  const change = (reply: FastifyReply, fn: () => Members | string | void) => {
    try {
      const r = fn();
      broadcast({ type: 'collections', ...(r && typeof r === 'object' ? { members: r } : {}) });
      return { ...(typeof r === 'string' ? { id: r } : {}), collections: collections() };
    } catch (e) {
      return reply.code(e instanceof CollectionError ? 400 : 500).send({ error: (e as Error).message });
    }
  };
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
  app.get('/api/collections', async () => collections());
  app.post('/api/collections', async (req, reply) => {
    const b = (req.body ?? {}) as { name?: unknown; active?: unknown };
    return change(reply, () => createCollection(db, b.name, b.active !== false));
  });
  app.put('/api/collections/active', async (req, reply) => {
    const id = (req.body as { id?: unknown } | undefined)?.id;
    if (id !== null && typeof id !== 'string') return reply.code(400).send({ error: 'id expected, null for no project' });
    return change(reply, () => setActive(db, id));
  });
  app.patch('/api/collections/:id', async (req, reply) => change(reply, () => renameCollection(db, idOf(req), (req.body as { name?: unknown } | undefined)?.name)));
  app.delete('/api/collections/:id', async (req, reply) => change(reply, () => { if (!deleteCollection(db, idOf(req))) throw new CollectionError('Project not found'); }));
  app.get('/api/collections/:id/works', async (req) => withCollections(db, collectionWorks(db, dataDir, idOf(req))));
  app.post('/api/collections/:id/add', async (req, reply) => change(reply, () => addItems(db, dataDir, idOf(req), parseRefs((req.body as { items?: unknown } | undefined)?.items))));
  app.post('/api/collections/:id/remove', async (req, reply) => change(reply, () => removeItems(db, idOf(req), parseRefs((req.body as { items?: unknown } | undefined)?.items))));
  app.post('/api/collections/:id/copy', async (req, reply) => {
    const b = (req.body ?? {}) as { dst?: unknown; lang?: unknown };
    const id = idOf(req);
    try {
      return await copyCollection(db, dataDir, id, {
        dst: b.dst, lang: b.lang === 'de' ? 'de' : 'en', kindOf, progress: (done, total) => broadcast({ type: 'copy', id, done, total }),
      });
    } catch (e) {
      return reply.code(e instanceof CollectionError ? 400 : 500).send({ error: (e as Error).message });
    }
  });

  app.patch('/api/generations/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const fav = (req.body as { favorite?: unknown } | undefined)?.favorite;
    if (typeof fav !== 'boolean') return reply.code(400).send({ error: 'favorite (true/false) expected' });
    if (!setFavorite(db, id, fav)) return reply.code(404).send({ error: 'Not found' });
    broadcast({ type: 'favorite', id, favorite: fav });
    return { id, favorite: fav };
  });

  app.post('/api/generations/:id/cancel', async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      if (!(await video?.cancel(id))) await jobs.cancel(id);
      return { ok: true };
    } catch (e) {
      return reply.code(e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  app.post('/api/enhance', async (req, reply) => {
    try {
      const body = (req.body ?? {}) as GenerateRequest;
      return { text: await jobs.enhance({ ...body, images: parseImages(body.images) }) };
    } catch (e) {
      return reply.code(e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  /** Video eines fertigen Jobs als Pfad, sonst null. */
  const videoOf = (id: string) => {
    const row = getRow(db, id);
    return row?.status === 'done' && row.video_path && existsSync(join(dataDir, row.video_path)) ? join(dataDir, row.video_path) : null;
  };

  const musicOf = (id: string) => {
    const row = getRow(db, id);
    return row?.status === 'done' && row.audio_path && existsSync(join(dataDir, row.audio_path)) ? join(dataDir, row.audio_path) : null;
  };

  // Frame eines Video-Felds (Upload-Hash oder Galerie-ID): Bildrate und Länge, mit save als Galerie-Bild zum Bearbeiten (Video zu Video)
  app.post('/api/video-frame', async (req, reply) => {
    const b = (req.body ?? {}) as { source?: unknown; frame?: unknown; save?: unknown };
    const frame = Number(b.frame);
    if (!Number.isInteger(frame) || frame < 0) return reply.code(400).send({ error: 'frame: whole number from 0 expected' });
    let file: string;
    try {
      file = join(dataDir, videoInputPath(b.source, (id) => getRow(db, id)?.video_path ?? null, (r) => existsSync(join(dataDir, r))));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    try {
      const info = await probe(file);
      const frames = frameCount(info);
      if (frame >= frames) return reply.code(400).send({ error: `Frame ${frame} is past the end (the video has ${frames} frames, counted from 0)` });
      const id = b.save === true
        ? await jobs.importImage(await sourceFrame(file, frame, info), { workflow: 'frame', prompt: `Frame ${frame}`, refs: [] })
        : undefined;
      // duration roh wie in videoFitError, sonst wichen Hinweis und Server-Prüfung an der Grenze um einen halben Frame ab
      return { fps: info.fps, frames, duration: info.duration, width: info.width, height: info.height, ...(id ? { id } : {}) };
    } catch (e) {
      return reply.code(e instanceof RangeError ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  // Anschluss-Shot: der letzte Frame wird ein Eingabebild wie ein Upload
  app.post('/api/generations/:id/last-frame', async (req, reply) => {
    const file = videoOf((req.params as { id: string }).id);
    if (!file) return reply.code(404).send({ error: 'No finished video under this ID' });
    try {
      const saved = await saveInput(dataDir, await frameAt(file, null));
      const res: UploadResult = { inputId: saved.inputId, width: saved.width, height: saved.height };
      return res;
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  // Mehrere Shots zu einem Clip; landet als eigener Eintrag in der Galerie
  app.post('/api/concat', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : [];
    const num = (k: string, d: number, min: number, max: number) => {
      const v = body[k];
      return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
    };
    const fade = num('fade', 0, 0, 3);
    // Lücken kommen als leere ID dazu, zählen nicht mit
    if (!ids.some(Boolean) || ids.filter(Boolean).length > 30 || ids.length > 60) return reply.code(400).send({ error: '1 to 30 video or image IDs needed' });
    // Schnittplatz: Übergang je Shot-Paar (Zahl = Überblenden), Kürzen/Tempo je Shot
    const joinOf = (x: unknown): Join | null => {
      const j = typeof x === 'number' ? { duration: x } : (x as { duration?: unknown; type?: unknown } | null);
      if (typeof j?.duration !== 'number' || !Number.isFinite(j.duration)) return null;
      if (j.type !== undefined && !TRANSITIONS.includes(j.type as Transition)) return null;
      return { duration: Math.min(3, Math.max(0, j.duration)), ...(j.type ? { type: j.type as Transition } : {}) };
    };
    const joins = Array.isArray(body.joins) ? body.joins.map(joinOf) : undefined;
    if (joins && (joins.length !== ids.length - 1 || joins.includes(null))) {
      return reply.code(400).send({ error: `joins needs ${ids.length - 1} transitions ({ duration, type: ${TRANSITIONS.join(' | ')} })` });
    }
    const endJoin = body.endJoin === undefined ? undefined : joinOf(body.endJoin);
    if (endJoin === null) return reply.code(400).send({ error: 'endJoin: { duration, type } expected' });
    const edits = Array.isArray(body.edits) ? body.edits.map((x): ShotEdit => {
      const e = (x ?? {}) as Record<string, unknown>;
      // Lücke: ohne ID, schwarz; so kurz wie im Zeitstrahl (GAP_MIN), sonst rückte alles danach ein Bild später
      if (typeof e.gap === 'number' && Number.isFinite(e.gap)) return { still: { seconds: Math.min(600, Math.max(GAP_MIN, e.gap)), motion: 'none' }, gap: true };
      const n = (k: string) => (typeof e[k] === 'number' && Number.isFinite(e[k]) ? { [k]: e[k] as number } : {});
      const grade = parseClipGrade(e.grade);
      const frame = parseFrame(e.frame);
      // Standbild: Bild-ID, mit at ein eingefrorener Frame der Video-ID
      const st = (e.still && typeof e.still === 'object' ? e.still : null) as Record<string, unknown> | null;
      const sec = typeof st?.seconds === 'number' && Number.isFinite(st.seconds) ? Math.min(STILL_MAX, Math.max(STILL_MIN, st.seconds)) : null;
      const still = st && sec !== null ? {
        seconds: sec, motion: STILL_MOTIONS.includes(st.motion as StillMotion) ? (st.motion as StillMotion) : 'none' as StillMotion,
        ...(typeof st.at === 'number' && Number.isFinite(st.at) && st.at >= 0 ? { at: st.at } : {}),
      } : null;
      if (still) return { still, ...(grade ? { grade } : {}), ...(frame ? { frame } : {}) };
      const volume = typeof e.volume === 'number' && Number.isFinite(e.volume) ? { volume: Math.min(2, Math.max(0, e.volume)) } : {};
      // soundStart/soundEnd negativ = J/L-Schnitt; zu weit kappt der Plan an der Quelle wie live (soundReach), statt den Schnitt abzulehnen
      const fades = (k: 'fadeIn' | 'fadeOut' | 'soundStart' | 'soundEnd') => {
        const v = e[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) return {};
        if (k === 'soundStart' || k === 'soundEnd') return v !== 0 ? { [k]: Math.min(1e5, Math.max(-1e5, v)) } : {};
        return v > 0 ? { [k]: Math.min(10, v) } : {};
      };
      return { ...n('start'), ...n('end'), ...n('speed'), ...(e.reverse === true ? { reverse: true } : {}), ...(grade ? { grade } : {}), ...(frame ? { frame } : {}), ...volume, ...(e.mute === true ? { mute: true } : {}), ...fades('fadeIn'), ...fades('fadeOut'), ...fades('soundStart'), ...fades('soundEnd') };
    }) : undefined;
    if (edits && edits.length !== ids.length) return reply.code(400).send({ error: `edits needs ${ids.length} entries, one per shot` });
    // M der Spuren (→ plan_abnahme_nacharbeit S-07): clip rendert alle Shots stumm, music mischt die Audiospur nicht; gespeichert wird alles
    const muteIn = body.mute;
    if (muteIn !== undefined && (!muteIn || typeof muteIn !== 'object' || Array.isArray(muteIn))) return reply.code(400).send({ error: 'mute: { clip?: true, music?: true, fx1?: true, fx2?: true } expected' });
    const mo = (muteIn ?? {}) as Record<string, unknown>;
    const mute = { clip: mo.clip === true, music: mo.music === true, fx1: mo.fx1 === true, fx2: mo.fx2 === true };
    const grade = body.grade === undefined ? null : parseGrade(body.grade);
    if (body.grade !== undefined && !grade) return reply.code(400).send({ error: 'grade: { brightness, contrast, saturation, warmth, vignette, grain } expected' });
    const format: CutFormat = body.format === 'webm' ? 'webm' : 'mp4';
    const aspect = CUT_ASPECTS.includes(body.aspect as CutAspect) && body.aspect !== 'auto' ? (body.aspect as CutAspect) : null;
    const preview = body.preview === true;
    const imageOf = (id: string) => {
      const row = getRow(db, id);
      return row?.status === 'done' && !row.video_path && !row.audio_path && row.output_path && existsSync(join(dataDir, row.output_path)) ? join(dataDir, row.output_path) : null;
    };
    const files = ids.map((id, i) => {
      if (edits?.[i]?.gap) return '';
      const still = edits?.[i]?.still;
      return still && still.at === undefined ? imageOf(id) : videoOf(id);
    });
    const fehlt = ids.filter((_, i) => files[i] === null || files[i] === undefined);
    if (fehlt.length) return reply.code(400).send({ error: `No finished video or image: ${fehlt.join(', ')}` });
    // Logo und Endkarte: Galerie-ID oder lokaler Pfad; Musik: lokaler Pfad (Backend und Aufrufer sind derselbe Rechner)
    const fileOf = (ref: unknown, image: boolean): string | null | undefined => {
      if (typeof ref !== 'string' || !ref) return undefined;
      const row = image ? getRow(db, ref) : undefined;
      if (row?.audio_path) return null;
      if (row?.status === 'done' && row.output_path) return join(dataDir, row.output_path);
      const ok = image ? /\.(png|jpe?g|webp)$/i.test(ref) : /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(ref);
      return ok && existsSync(ref) && statSync(ref).isFile() ? ref : null;
    };
    const logo = fileOf(body.logo, true);
    const endcard = fileOf(body.endcard, true);
    const music = fileOf(body.music, false);
    const over = ([['effects', 200], ['texts', 100], ['audio', 50]] as const).flatMap(([k, max]) => {
      const list = body[k];
      // im Schnittplatz geöffnet wird music zum ersten Audioclip: dort wären es sonst zu viele
      const n = (Array.isArray(list) ? list.length : 0) + (k === 'audio' && music ? 1 : 0);
      return n > max ? [`${k}${k === 'audio' && music ? ' (with music)' : ''}: ${n} clips, at most ${max} allowed`] : [];
    });
    if (over.length) return reply.code(400).send({ error: `Too many clips in the cut – ${over.join('; ')}` });
    // Audiospur und Texte: was der Parser verwirft, würde still fehlen – darum ablehnen
    const audioIn = Array.isArray(body.audio) ? body.audio.map(parseAudio) : [];
    const audio = audioIn.flatMap((a) => (a ? [{ ...a, file: fileOf(a.path, false) }] : []));
    const textsIn = Array.isArray(body.texts) ? body.texts.map(parseText) : [];
    if (audioIn.includes(null) || textsIn.includes(null)) return reply.code(400).send({ error: 'audio: { path, at, start, end, volume, fadeIn, fadeOut }, texts: { text, style, at, len, … } expected' });
    const texts = textsIn.filter((x) => x !== null);
    const fxIn = Array.isArray(body.effects) ? body.effects.map(parseEffect) : [];
    if (fxIn.includes(null)) return reply.code(400).send({ error: `effects: { kind: ${FX_KINDS.join(' | ')}, track: 0 | 1, at, len, strength, … } expected` });
    const effects = fxIn.filter((x) => x !== null);
    const fxOn = fxActive(effects, mute);
    const kaputt = [logo === null && 'logo', endcard === null && 'endcard', music === null && 'music', audio.some((a) => !a.file) && 'audio'].filter(Boolean);
    if (kaputt.length) return reply.code(400).send({ error: `Not found or wrong format: ${kaputt.join(', ')}` });
    const position = ['tl', 'tr', 'bl', 'br'].includes(String(body.logoPosition)) ? (body.logoPosition as 'tl' | 'tr' | 'bl' | 'br') : 'br';
    const id = randomUUID();
    const fadeIn = num('fadeIn', 0, 0, 5);
    const fadeOut = num('fadeOut', 0, 0, 5);
    const shotVolume = num('shotVolume', 0.35, 0, 1);
    const musicOpt = music ? { file: music, volume: num('musicVolume', 0.8, 0, 2), shotVolume } : null;
    const options: ConcatOptions = {
      fade, format, preview,
      ...(aspect ? { aspect } : {}),
      ...(joins ? { joins: joins as Join[] } : {}),
      ...(endJoin ? { endJoin } : {}),
      ...(mute.clip ? { edits: ids.map((_, i): ShotEdit => ({ ...edits?.[i], mute: true })) } : edits ? { edits } : {}),
      ...(fadeIn ? { fadeIn } : {}),
      ...(fadeOut ? { fadeOut } : {}),
      ...(grade && gradeActive(grade) ? { grade } : {}),
      ...(endcard ? { endcard: { file: endcard, seconds: num('endcardSeconds', 2, 0.5, 10) } } : {}),
      ...(musicOpt && !mute.music ? { music: musicOpt } : {}),
      ...(audio.length && !mute.music ? { audio: audio.map((a) => ({ ...a, file: a.file as string })), shotVolume } : {}),
      ...(texts.length ? { texts } : {}),
      ...(fxOn.length ? { effects: fxOn } : {}),
      ...(logo ? { logo: { file: logo, scale: num('logoScale', 0.12, 0.03, 0.5), position } } : {}),
    };
    // Vorschau: nicht in die Galerie, immer nur die letzte bleibt liegen
    if (preview) {
      const dir = join(dataDir, 'cut-preview');
      try {
        mkdirSync(dir, { recursive: true });
        // Ältere Vorschauen weg; eine, die ein zweiter Tab gerade schreibt, ist gesperrt (EBUSY) und bleibt
        for (const f of readdirSync(dir)) {
          try {
            rmSync(join(dir, f), { force: true });
          } catch {
            // nächste Vorschau räumt sie weg
          }
        }
        const plan = await concatClips(files as string[], options, join(dir, `${id}.mp4`));
        return { url: `/api/concat/preview/${id}`, duration: plan.duration };
      } catch (e) {
        return reply.code(e instanceof PlanError || e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
      }
    }
    const shots = ids.filter(Boolean);
    const started = Date.now();
    try {
      // der Film folgt seinem Schnitt; liegt der in keinem Projekt, zählt das aktive vor dem Rendern
      const work = typeof body.work === 'string' ? collectionsOf(db, 'work', body.work) : [];
      const into = collectionOf(body.collection) ?? (work.length ? work : activeCollection(db));
      const saved = await renderCut(dataDir, id, files as string[], options);
      const extra = [options.grade && 'Grading', !mute.music && (music || audio.length) && 'Musik', texts.length && 'Text', fxOn.length && 'Effekten', logo && 'Logo', endcard && 'Endkarte'].filter(Boolean).join(', ');
      insertGeneration(db, {
        id, workflow: 'concat', prompt: `Schnitt aus ${shots.length} Shot${shots.length === 1 ? '' : 's'}${extra ? ` mit ${extra}` : ''}`,
        params: {
          shots: ids.join(','), fade, format, ...(aspect ? { aspect } : {}), ...(joins ? { joins: JSON.stringify(joins) } : {}), ...(edits ? { edits: JSON.stringify(edits) } : {}),
          ...(endJoin ? { endJoin: JSON.stringify(endJoin) } : {}),
          ...(fadeIn ? { fadeIn } : {}), ...(fadeOut ? { fadeOut } : {}),
          ...(options.grade ? { grade: JSON.stringify(options.grade) } : {}),
          // Angaben wie gesendet (Galerie-ID statt Pfad), damit der Schnittplatz den Schnitt wieder öffnen kann
          ...(musicOpt ? { music: musicOpt.file, musicVolume: musicOpt.volume, shotVolume } : {}),
          ...(audio.length ? { audio: JSON.stringify(audio.map(({ file: _f, ...a }) => a)), shotVolume } : {}),
          ...(Object.values(mute).some(Boolean) ? { mute: JSON.stringify(Object.fromEntries(Object.entries(mute).filter(([, v]) => v))) } : {}),
          ...(texts.length ? { texts: JSON.stringify(texts) } : {}),
          ...(effects.length ? { effects: JSON.stringify(effects) } : {}),
          ...(options.logo ? { logo: String(body.logo), logoPosition: position, logoScale: options.logo.scale } : {}),
          ...(options.endcard ? { endcard: String(body.endcard), endcardSeconds: options.endcard.seconds } : {}),
        },
        parentId: shots[0] ?? null, into,
      });
      finishDone(db, id, { ...saved, expandedPrompt: null, durationMs: Date.now() - started });
      const row = getRow(db, id);
      if (row) broadcast({ type: 'done', generation: toApi(row) });
      return row ? toApi(row) : { id };
    } catch (e) {
      if (!getRow(db, id)) dropCut(dataDir, id, format);
      return reply.code(e instanceof PlanError || e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  // Bildbearbeitung: fertiges Bild kam schon per /api/upload, hier wird es zum Galerie-Eintrag mit dem Projekt zum Wiederöffnen
  app.post('/api/image-edit', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const paths = typeof body.image === 'string' ? inputPaths(body.image) : null;
    if (!paths || !existsSync(join(dataDir, paths.inputPath))) return reply.code(400).send({ error: 'image: uploaded image (inputId) missing' });
    const project = parseEditProject(body.project);
    if (!project?.layers.length) return reply.code(400).send({ error: 'project: canvas with at least one layer expected' });
    // Was der Parser verwirft, stünde im Bild, aber nicht im Projekt: lieber ablehnen als still verlieren
    const sent = (body.project as { layers?: unknown } | null)?.layers;
    if (Array.isArray(sent) && sent.length !== project.layers.length) {
      return reply.code(400).send({ error: `project: ${sent.length - project.layers.length} layer(s) invalid (image layer without source?)` });
    }
    const masks = Array.isArray(sent) ? sent.filter((l) => (l as { mask?: unknown } | null)?.mask != null).length : 0;
    if (masks !== project.layers.filter((l) => l.mask).length) return reply.code(400).send({ error: 'project: layer mask invalid' });
    const inputOk = (id: string) => { const rel = inputPaths(id)?.inputPath; return !!rel && existsSync(join(dataDir, rel)); };
    const gone = project.layers.flatMap((l) => {
      const out = l.mask && !inputOk(l.mask.id) ? [l.mask.id] : [];
      if (!l.src) return out;
      const ok = l.src.kind === 'output' ? ((r) => r?.status === 'done' && !r.audio_path)(getRow(db, l.src.id)) : inputOk(l.src.id);
      return ok ? out : [...out, l.src.id];
    });
    if (gone.length) return reply.code(400).send({ error: `Layer source not found: ${gone.join(', ')}` });
    const id = randomUUID();
    const into = activeCollection(db);
    try {
      const saved = await saveOutput(dataDir, id, readFileSync(join(dataDir, paths.inputPath)));
      insertGeneration(db, {
        id, workflow: 'imageedit', prompt: `Bildbearbeitung aus ${project.layers.length} Ebenen`,
        params: { project: JSON.stringify(project) },
        parentId: project.layers.find((l) => l.src?.kind === 'output')?.src?.id ?? null, into,
      });
      finishDone(db, id, { ...saved, expandedPrompt: null, durationMs: 0 });
      const row = getRow(db, id);
      if (row) broadcast({ type: 'done', generation: toApi(row) });
      return row ? toApi(row) : { id };
    } catch (e) {
      if (!getRow(db, id)) for (const p of [`images/${id}.png`, `previews/${id}.webp`, `thumbs/${id}.webp`]) rmSync(join(dataDir, p), { force: true });
      return reply.code(500).send({ error: (e as Error).message });
    }
  });

  // Ebenen eines Projekts, die nicht aus der Galerie stammen (Malebenen, Fotos von der Platte)
  app.get('/api/inputs/:id', async (req, reply) => {
    const paths = inputPaths((req.params as { id: string }).id);
    const file = paths ? join(dataDir, paths.inputPath) : '';
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Image not found' });
    return reply.type('image/png').header('cache-control', 'public, max-age=31536000, immutable').send(createReadStream(file));
  });

  app.get('/api/concat/preview/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const file = /^[0-9a-f-]{36}$/.test(id) ? join(dataDir, 'cut-preview', `${id}.mp4`) : '';
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Preview gone – create it again' });
    return sendVideo(req.headers.range, reply, file);
  });

  app.get('/api/queue', async (_req, reply) => {
    try {
      return await jobs.queueList();
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  app.post('/api/generations/:id/front', async (req, reply) => {
    try {
      await jobs.toFront((req.params as { id: string }).id);
      return { ok: true };
    } catch (e) {
      return reply.code(e instanceof BadRequest ? 400 : 502).send({ error: (e as Error).message });
    }
  });

  app.get('/api/comfy/memory', async (_req, reply) => {
    try {
      return await jobs.memory();
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  app.post('/api/comfy/free', async (_req, reply) => {
    try {
      await jobs.freeVram();
      return { ok: true };
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  app.get('/api/generations/:id/chain', async (req) => getChain(db, (req.params as { id: string }).id));

  app.get('/api/images/:id/ref/:n', async (req, reply) => {
    const { id, n } = req.params as { id: string; n: string };
    const row = getRow(db, id);
    const ref = row ? refsOf(row)[Number(n) - 1] : undefined;
    const file = ref ? join(dataDir, ref.preview) : undefined;
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Image not found' });
    return reply.type('image/webp').header('cache-control', 'public, max-age=31536000, immutable').send(createReadStream(file));
  });

  // Mit Range-Anfragen, sonst kann der Browser im Video nicht springen
  app.get('/api/images/:id/video', async (req, reply) => {
    const rel = getRow(db, (req.params as { id: string }).id)?.video_path;
    const file = rel ? join(dataDir, rel) : undefined;
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Video not found' });
    return sendVideo(req.headers.range, reply, file);
  });

  app.get('/api/images/:id/audio', async (req, reply) => {
    const file = musicOf((req.params as { id: string }).id);
    if (!file) return reply.code(404).send({ error: 'Music not found' });
    const { format } = req.query as { format?: unknown };
    if (format === undefined) return sendVideo(req.headers.range, reply, file, audioMime(file));
    if (!isExport(format)) return reply.code(400).send({ error: 'format: mp3 or ogg' });
    try {
      return reply.type(audioMime(`x.${format}`)).send(await exportMusic(file, format));
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  });

  // Musikstück für die Audiospur: Kopie unter Inhalts-Hash wie beim Hochladen, so überlebt der Schnitt das Löschen in der Galerie
  app.post('/api/images/:id/audio-track', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const file = musicOf(id);
    if (!file) return reply.code(404).send({ error: 'Music not found' });
    const data = readFileSync(file);
    const path = join(dataDir, 'audio', `${createHash('sha256').update(data).digest('hex').slice(0, 32)}${extname(file)}`);
    storeHashed(path, data);
    return { path, name: `${getRow(db, id)?.prompt.replace(/\s+/g, ' ').trim().slice(0, 60) || id.slice(0, 8)}${extname(file)}` };
  });

  // Ein Frame des Videos als Standbild im Schnitt (live); dieselbe Stelle rendert concatClips per frameAt
  app.get('/api/images/:id/frame', async (req, reply) => {
    const rel = getRow(db, (req.params as { id: string }).id)?.video_path;
    const file = rel ? join(dataDir, rel) : undefined;
    const at = Number((req.query as { at?: string }).at);
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Video not found' });
    if (!Number.isFinite(at) || at < 0) return reply.code(400).send({ error: 'at: seconds expected' });
    try {
      return reply.type('image/png').header('cache-control', 'public, max-age=31536000, immutable').send(await frameAt(file, at));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  // Ausschnitt in voller Auflösung, z. B. damit Claude per MCP Hände und Gesichter prüfen kann
  app.get('/api/images/:id/crop', async (req, reply) => {
    const row = getRow(db, (req.params as { id: string }).id);
    if (row?.audio_path) return reply.code(400).send({ error: 'This gallery item is music, not an image' });
    const file = row?.output_path ? join(dataDir, row.output_path) : undefined;
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Image not found' });
    const q = req.query as Record<string, string | undefined>;
    const f = (k: string, d: number) => { const v = Number(q[k]); return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d; };
    try {
      return reply.type('image/webp').send(await cropRegion(file, f('x', 0), f('y', 0), f('w', 1) || 1, f('h', 1) || 1));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  // Größe des Original-Eingangsbilds; die Vorschau unter /input ist auf 2560 px verkleinert
  app.get('/api/images/:id/input-size', async (req, reply) => {
    const rel = getRow(db, (req.params as { id: string }).id)?.input_path;
    const file = rel ? join(dataDir, rel) : undefined;
    if (!file || !existsSync(file)) return reply.code(404).send({ error: 'Image not found' });
    const meta = await sharp(file, { limitInputPixels: false }).metadata();
    return { width: meta.width ?? 0, height: meta.height ?? 0 };
  });

  app.get('/api/images/:id/:kind', async (req, reply) => {
    const { id, kind } = req.params as { id: string; kind: string };
    const k = KINDS[kind as keyof typeof KINDS];
    const rel = k ? getRow(db, id)?.[k.col] : undefined;
    const file = rel ? join(dataDir, rel) : undefined;
    if (!k || !file || !existsSync(file)) return reply.code(404).send({ error: 'Image not found' });
    return reply
      .type(k.mime)
      .header('cache-control', 'public, max-age=31536000, immutable')
      .send(createReadStream(file));
  });

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    addClient(reply.raw);
  });

  // Öffnet den Bilderordner im Dateimanager des Rechners, auf dem das Backend läuft; mit id ist die Datei markiert.
  app.post('/api/open-folder', async (req, reply) => {
    const id = (req.body as { id?: unknown } | undefined)?.id;
    const row = typeof id === 'string' ? getRow(db, id) : undefined;
    // Video: der Zielordner des Shots, nicht die Vorschau in data/ – auch bei Jobs früherer Video-Workflows
    const shot = row ? toApi(row).params.dst : undefined;
    const dir = typeof shot === 'string' && existsSync(shot) ? shot : join(dataDir, 'images');
    mkdirSync(dir, { recursive: true });
    const rel = shot === undefined ? row?.audio_path ?? row?.output_path : undefined;
    const file = rel && existsSync(join(dataDir, rel)) ? join(dataDir, rel) : null;
    // explorer braucht /select,"pfad" als ein Argument, darum wörtlich übergeben und selbst quoten
    const [cmd, args]: [string, string[]] = process.platform === 'win32'
      ? ['explorer.exe', [file ? `/select,"${file}"` : `"${dir}"`]]
      : process.platform === 'darwin' ? ['open', file ? ['-R', file] : [dir]] : ['xdg-open', [dir]];
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
      child.on('error', (e) => console.error('Ordner öffnen:', e.message)); // ohne Listener reißt ENOENT den Server mit
      child.unref();
      return { ok: true };
    } catch (e) {
      return reply.code(500).send({ error: (e as Error).message });
    }
  });

  app.get('/api/health', async () => jobs.health());
}
