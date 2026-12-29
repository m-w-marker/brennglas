import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import sharp from 'sharp';
import { afterSize, CHAIN_MAX } from '@brennglas/shared';
import type { After, ChainRequest, GenerateRequest, Health, ImageSource, InputSpec, MemoryStats, ParamValue, QueueItem } from '@brennglas/shared';
import { headClip, probe, sourceFrame, stereoSource, tailClip } from './clips.ts';
import type { ComfyClient, ComfyImageRef, ComfyMessage } from './comfy/client.ts';
import { addRefs, applyLora, applyParams, defaultTrigger, dropInput, findNodeId, isSampler, refLines, samplerCount, type ApiNode, type Workflow } from './comfy/workflow.ts';
import { fitParams } from './fit-size.ts';
import { gpuLoad } from './gpu.ts';
import {
  activeCollection, finishDone, finishError, getFigure, getRow, insertGeneration, listUnfinished, refsOf, setComfyId, setStatus, toApi, type DB, type GenRow, type Into,
} from './db.ts';
import type { Join, ShotEdit } from './concat-plan.ts';
import { broadcast } from './events.ts';
import { CHAIN_FADE, dropCut, extendFilm, filmMeta, filmShots, renderCut } from './film.ts';
import { blankPng, finishSheet, scenePrompt } from './figures.ts';
import { contentHash, cropTo, inputPaths, refForComfy, refPixels, saveInput, saveOutput, type SavedImage } from './images.ts';
import { audioInputPath, dropMusic, musicInfo, readSourceAudio, saveMusic, SOURCE_MIN } from './music.ts';
import { blendTile, limitFor, marginBox, queueTotal, stage1For, TILE_MARGIN, tileGrid } from './upscale-plan.ts';
import { videoFitError, videoInputPath } from './video-input.ts';

export class BadRequest extends Error {}

/** Name nach Inhalt: dasselbe Bild in zehn Jobs liegt in ComfyUIs input-Ordner nur einmal. */
const comfyName = (data: Buffer) => `brennglas_${contentHash(data).slice(0, 20)}.png`;

/** Kürzestes Referenzvideo in s, laut Node ist H3 auf 2–15 s trainiert. */
const REF_MIN = 2;

interface Active {
  id: string;
  workflow: string;
  startedAt: number;
  running: boolean;
  stage: string | null;
  /** Laufender Sampler-Durchgang, 0 = noch keiner. */
  pass: number;
}

/** Kachel-Hochskalieren: läuft im Backend als Folge von Prompts, nicht als ein Prompt in ComfyUIs Queue. */
interface TiledRun {
  started: boolean;
  cancel: boolean;
  pid: string | null;
}

interface TiledJob {
  /** Feld der Zielgröße und des Bilds in der Map. */
  key: string;
  image: string;
  path: string;
  target: number;
}

class Cancelled extends Error {}

const POLL_MS = 1000;

/** Job-Lebenszyklus. Nur eigene prompt_ids zählen, Events anderer ComfyUI-Clients fallen durch. */
export class Jobs {
  private readonly active = new Map<string, Active>();
  private readonly finishing = new Set<string>();
  private readonly refinish = new Set<string>();
  /** prompt_id des zuletzt gemeldeten Schritts – Vorschaubilder tragen keine eigene. */
  private livePid: string | null = null;
  private readonly submitting = new Set<string>();
  /** Filme, an denen ffmpeg gerade arbeitet, mit ihren Clips – auch noch nach dem Abbrechen. */
  private readonly joining = new Map<string, string[]>();
  /** Ketten, die gerade eingereiht werden: ein laufendes Stück bricht erst nach seinem Schritt ab, bis dahin kämen die übrigen hinterher. */
  private readonly chains = new Map<string, { stopped: boolean }>();
  private readonly tiled = new Map<string, TiledRun>();
  /** Kachel-Jobs nacheinander: jeder hält ein Ergebnis bis 16k im Speicher. */
  private tileChain: Promise<void> = Promise.resolve();
  /** Weitere Backend-Warteschlangen (Video), die nur ihren laufenden Prompt in ComfyUI haben. */
  private readonly ownQueues: Array<() => { jobs: number; pids: string[] }> = [];
  private queueSeq = 0;
  /** „Danach“ an einem Video rechnet die Video-Strecke (video.ts). */
  private videoAfter: ((id: string, sourceId: string, after: After) => void) | null = null;
  private readonly db: DB;
  private readonly comfy: ComfyClient;
  private readonly workflows: Map<string, Workflow>;
  private readonly dataDir: string;

  /** Holt eigene LoRAs neu in die Auswahl, bevor ein Auftrag geprüft wird. */
  private readonly refreshLoras: () => Promise<void>;
  /** Grund gegen einen Auftrag (fehlende Lizenzbestätigung), sonst null. */
  private readonly licenseBlock: (workflow: string) => string | null;

  constructor(db: DB, comfy: ComfyClient, workflows: Map<string, Workflow>, dataDir: string, refreshLoras: () => Promise<void> = async () => {},
    licenseBlock: (workflow: string) => string | null = () => null) {
    this.refreshLoras = refreshLoras;
    this.licenseBlock = licenseBlock;
    this.db = db;
    this.comfy = comfy;
    this.workflows = workflows;
    this.dataDir = dataDir;
    comfy.on('message', (m: ComfyMessage) => {
      this.onMessage(m).catch((e: unknown) => console.error('Comfy-Event:', e));
    });
    comfy.on('connected', () => {
      broadcast({ type: 'comfy', connected: true });
      this.recover().catch((e: unknown) => console.error('Wiederaufnahme:', e));
    });
    comfy.on('preview', (p: { mime: string; data: Buffer }) => {
      const job = this.livePid ? this.active.get(this.livePid) : undefined;
      if (job) broadcast({ type: 'preview', id: job.id, url: `data:${p.mime};base64,${p.data.toString('base64')}` });
    });
    comfy.on('disconnected', () => broadcast({ type: 'comfy', connected: false }));
  }

  /** meta: Angaben nur für die Galerie und das Nachbearbeiten (Figurenblatt), nicht für den Graphen. */
  /** Das Projekt beim Bestellen: Hochladen dauert, inzwischen kann ein anderes aktiv sein. */
  private intoOf(id: string | undefined): string | null {
    if (id !== undefined && !this.db.prepare('SELECT 1 FROM collections WHERE id = ?').get(id)) throw new BadRequest('collection: project not found');
    return id ?? activeCollection(this.db);
  }

  async create(req: GenerateRequest, meta: Record<string, ParamValue> = {}, id: string = randomUUID(), into: Into = this.intoOf(req.collection)): Promise<string> {
    const wf = this.workflows.get(req.workflow);
    if (!wf) throw new BadRequest(`Unknown workflow ${req.workflow}`);
    if (wf.map.kind === 'video') throw new BadRequest(`${req.workflow} runs as a video job`);
    if (wf.map.kind === 'text') throw new BadRequest(`${req.workflow} returns text, use /api/enhance`);
    const block = this.licenseBlock(req.workflow);
    if (block) throw new BadRequest(block);
    if (req.after) meta = { ...meta, ...this.afterMeta(wf, req.after) };
    const imageKey = Object.entries(wf.map.inputs).find(([, s]) => s.type === 'image')?.[0];
    const prompt = req.prompt?.trim() ?? '';
    const params: Record<string, ParamValue> = { ...req.params };
    if ('prompt' in wf.map.inputs) {
      if (!prompt) throw new BadRequest('Prompt missing');
      params.prompt = prompt;
    }
    const scene = req.figures?.length ? this.scene(wf, req, prompt) : null;
    if (scene) params.prompt = scene.prompt;
    // Bild 1 ist bei Szenen die leere Fläche, als Startbild gäbe sie Grau
    if (scene) delete params.denoise;
    const sources = await this.materialize(scene?.images ?? req.images ?? []);
    if (imageKey && sources.length === 0) throw new BadRequest('Input image missing – upload it first');
    const series = req.series;
    if (series && !(typeof series.id === 'string' && series.id.length <= 64 && Number.isInteger(series.index) && Number.isInteger(series.size)
      && series.index >= 1 && series.index <= series.size && series.size <= 64)) throw new BadRequest('Invalid series');
    if (!imageKey && sources.length > 0) throw new BadRequest(`${req.workflow} takes no images`);
    const [input, ...refs] = sources.map((s, i) => this.resolveSource(s, i === 0));
    // Video-Felder (Layout zu Video): Wert bleibt die ID, ComfyUI bekommt die Datei
    const videoFields = Object.entries(wf.map.inputs).filter(([, s]) => s.type === 'video');
    const absent = videoFields.filter(([key, s]) => s.optional && !params[key]);
    const videos = videoFields.filter((f) => !absent.includes(f)).map(([key]) => {
      try {
        const rel = videoInputPath(params[key], (vid) => getRow(this.db, vid)?.video_path ?? null, (r) => existsSync(join(this.dataDir, r)));
        return { key, value: String(params[key]), rel, clip: null as (() => Promise<Buffer>) | null };
      } catch (e) {
        throw new BadRequest(`${key}: ${(e as Error).message}`);
      }
    });
    for (const v of videos) {
      const cover = wf.map.inputs[v.key]?.cover;
      const fpsKeys = Object.entries(wf.map.inputs).filter(([, s]) => s.fpsOf === v.key).map(([k]) => k);
      const info = await probe(join(this.dataDir, v.rel)).catch((e: Error) => { throw new BadRequest(`${v.key}: ${e.message}`); });
      // Start-Frames zählen in der Bildrate der Quelle; der Graph rechnet daraus die Sekunde für den Loader
      for (const k of fpsKeys) params[k] = info.fps;
      for (const [k, s] of Object.entries(wf.map.inputs)) if (s.soundOf === v.key) params[k] = info.channels > 0;
      const file = join(this.dataDir, v.rel);
      const { tail, head } = wf.map.inputs[v.key] ?? {};
      if (tail) {
        if (Math.round(info.duration * 24) < tail) throw new BadRequest(`${v.key}: the video is too short to continue, it needs at least ${(tail / 24).toFixed(1)} s`);
        v.clip = () => tailClip(file, tail, info);
        continue;
      }
      const why = cover ? videoFitError(v.key, cover, (k) => params[k] ?? wf.map.inputs[k]?.default, info) : null;
      if (why) throw new BadRequest(why);
      if (head) {
        if (info.duration < REF_MIN) throw new BadRequest(`${v.key}: a reference video needs at least ${REF_MIN} s`);
        v.clip = () => headClip(file, Number(params[head] ?? wf.map.inputs[head]?.default), info);
      } else if (info.channels > 2) v.rel = await stereoSource(this.dataDir, v.rel).catch((e: Error) => { throw new BadRequest(`${v.key}: ${e.message}`); });
    }
    const audios: { key: string; value: string; data: Buffer; ext: string }[] = [];
    for (const [key] of Object.entries(wf.map.inputs).filter(([, s]) => s.type === 'audio')) {
      try {
        const rel = audioInputPath(params[key], (x) => getRow(this.db, x)?.audio_path ?? null, (r) => existsSync(join(this.dataDir, r)));
        const { data, ext, duration } = await readSourceAudio(join(this.dataDir, rel));
        for (const [k, s] of Object.entries(wf.map.inputs)) {
          if (s.lengthOf !== key) continue;
          const [min, max] = [Math.max(SOURCE_MIN, s.min ?? 0), s.max ?? 600];
          const startKey = Object.entries(wf.map.inputs).find(([, x]) => x.startOf === key)?.[0];
          const from = Number((startKey && params[startKey]) ?? 0);
          if (!(from >= 0 && from < duration)) throw new Error(`${startKey}: the track is only ${duration.toFixed(1)} s long`);
          const rest = duration - from;
          const asked = params[k] === undefined ? rest : Number(params[k]);
          // der Regler kennt nur ganze Sekunden: 62 von 62,4 s meint alles bis zum Ende
          const length = asked < Math.floor(rest) ? asked : params[k] === undefined ? rest : Math.min(rest, max);
          if (!(length >= min && length <= max)) throw new Error(`${length.toFixed(1)} s of the track selected, ${min} to ${max} s are possible`);
          params[k] = Math.round(length * 100) / 100;
        }
        const guess = Object.entries(wf.map.inputs).filter(([k, s]) => s.detect?.of === key && params[k] === undefined);
        const made = getRow(this.db, String(params[key]));
        const info = guess.length ? await musicInfo(join(this.dataDir, rel), made ? toApi(made).params : {}) : null;
        for (const [k, s] of guess) {
          const v = s.detect?.what === 'bpm' ? info?.bpm : info?.key;
          if (typeof v === 'number') params[k] = Math.min(s.max ?? v, Math.max(s.min ?? v, v));
          else if (v && s.options?.includes(v)) params[k] = v;
        }
        audios.push({ key, value: String(params[key]), data, ext });
      } catch (e) {
        throw new BadRequest(`${key}: ${(e as Error).message}`);
      }
    }
    for (const [key] of absent) params[key] = 'fehlt.mp4'; // fällt gleich samt Node wieder heraus
    for (const [k, s] of Object.entries(wf.map.inputs)) if (s.givenOf) params[k] = videos.some((v) => v.key === s.givenOf);
    const min = wf.map.refs?.min ?? 0;
    if (refs.length < min) throw new BadRequest(min === 1 ? 'Second image missing' : `At least ${min + 1} images needed`);
    if (imageKey) params[imageKey] = 'pruefung.png';
    if (Object.values(wf.map.inputs).some((s) => s.loras)) {
      await this.refreshLoras();
      defaultTrigger(wf.map, params);
    }
    const fits = Object.values(wf.map.inputs).some((s) => s.fit);
    const main = fits && input ? await sharp(join(this.dataDir, input.path), { limitInputPixels: false }).metadata() : null;
    let lora: string | null;
    try {
      fitParams(wf, params, main ? { w: main.width ?? 0, h: main.height ?? 0 } : null);
      // erst prüfen, dann hochladen – sonst landet Müll in ComfyUIs input-Ordner
      const check = applyParams(wf, params).graph;
      addRefs(check, wf.map, refs.map(() => 'pruefung.png'));
      lora = applyLora(check);
    } catch (e) {
      throw new BadRequest((e as Error).message);
    }
    if (lora && !(await this.comfy.listModels('loras')).includes(lora)) throw new BadRequest(`LoRA file missing: ${lora} (belongs in ComfyUI's models/loras)`);

    // Zielgröße als Vielfaches des Eingangsbilds: ohne Angabe gedeckelt, zu groß abgewiesen (→ plan_upscaler_neu Phase 4)
    const sizeKey = Object.keys(wf.map.inputs).find((k) => wf.map.inputs[k]?.maxFactor);
    let srcSize: { w: number; h: number } | null = null;
    if (sizeKey && input) {
      const spec = wf.map.inputs[sizeKey] as InputSpec;
      const meta = await sharp(join(this.dataDir, input.path), { limitInputPixels: false }).metadata();
      srcSize = { w: meta.width ?? 0, h: meta.height ?? 0 };
      const limit = limitFor(srcSize.w, srcSize.h, spec.maxFactor as number, spec.max ?? Infinity);
      // Ohne Angabe: Vorgabe, bei großen Bildern 2× – die Vorgabe allein verkleinerte sie
      if (req.params?.[sizeKey] === undefined) params[sizeKey] = Math.min(limit, Math.max(Number(spec.default), 2 * Math.max(srcSize.w, srcSize.h)));
      else if (Number(params[sizeKey]) > limit) throw new BadRequest(`At most ${limit} px for this image (${spec.maxFactor}× its long edge)`);
    }

    if (imageKey && input) {
      const main = readFileSync(join(this.dataDir, input.path));
      params[imageKey] = await this.comfy.uploadImage(main, comfyName(main));
    }
    for (const v of videos) {
      const data = v.clip ? await v.clip() : readFileSync(join(this.dataDir, v.rel));
      params[v.key] = await this.comfy.uploadImage(data, `brennglas_${contentHash(data).slice(0, 20)}${v.clip ? '.mkv' : extname(v.rel)}`);
    }
    for (const a of audios) params[a.key] = await this.comfy.uploadImage(a.data, `brennglas_${contentHash(a.data).slice(0, 20)}${a.ext}`);
    const refNames: string[] = [];
    const perRef = refPixels(wf.map.refs, refs.length);
    for (const r of refs) {
      const ref = await refForComfy(join(this.dataDir, r.path), perRef);
      refNames.push(await this.comfy.uploadImage(ref, comfyName(ref)));
    }
    const applied = applyParams(wf, params);
    addRefs(applied.graph, wf.map, refNames);
    refLines(applied.graph, wf.map, sources.length);
    for (const [key, s] of absent) { dropInput(applied.graph, s.node); delete applied.values[key]; }
    // Weiterführen aus der Galerie: Video und Fortsetzung werden ein Film; ein hochgeladenes Video hat keinen Eintrag, den der Schnitt öffnen könnte
    const before = videos.filter((v) => wf.map.inputs[v.key]?.tail).map((v) => getRow(this.db, v.value))[0];
    if (before) {
      const film = extendFilm(toApi(before), id, (x) => getRow(this.db, x)?.status === 'done');
      meta = { ...meta, ...filmMeta(randomUUID(), film.shots, film.edits, film.joins) };
    }
    applyLora(applied.graph);
    insertGeneration(this.db, {
      id, workflow: req.workflow, prompt, into,
      params: { ...(scene ? { ...applied.values, ...scene.params } : applied.values), ...Object.fromEntries([...videos, ...audios].map((v) => [v.key, v.value])), ...meta },
      // Szene: Bild 1 ist nur die leere Fläche – kein Vorher-Bild, keine Kette
      parentId: scene ? null : input?.parentId ?? before?.id ?? audios.map((a) => getRow(this.db, a.value)?.id)[0] ?? null,
      inputPath: scene ? null : input?.path ?? null, inputPreviewPath: scene ? null : input?.preview ?? null,
      refs: refs.map(({ path, preview }) => ({ path, preview })),
      series: series ? { id: series.id, index: series.index, size: series.size } : null,
    });
    const target = sizeKey ? Number(applied.values[sizeKey]) : 0;
    if (wf.map.tiles && sizeKey && imageKey && input && srcSize && target > wf.map.tiles.above) {
      this.queueTiled(id, wf, params, { key: sizeKey, image: imageKey, path: input.path, target });
      broadcast({ type: 'status', id, status: 'queued' });
      return id;
    }
    this.submitting.add(id);
    try {
      const pid = await this.comfy.queuePrompt(applied.graph, true);
      if (this.gone(id)) { await this.takeBack(pid); return id; } // abgebrochen, während der Auftrag unterwegs war
      setComfyId(this.db, id, pid);
      this.active.set(pid, { id, workflow: req.workflow, startedAt: Date.now(), running: false, stage: null, pass: 0 });
      // Ein komplett gecachter Graph ist fertig, bevor wir die prompt_id kennen – einmal nachsehen.
      setTimeout(() => void this.checkHistory(pid), 1500);
    } catch (e) {
      const msg = (e as Error).message;
      finishError(this.db, id, msg);
      broadcast({ type: 'error', id, error: msg });
      throw e;
    } finally {
      this.submitting.delete(id);
    }
    broadcast({ type: 'status', id, status: 'queued' });
    return id;
  }

  /** Bilderkette: je Bildpaar ein Auftrag mit Start- und Endbild. Alles wird geprüft, bevor der erste in die Warteschlange geht. */
  async createChain({ workflow, images: raw, clips, params = {}, after, collection }: ChainRequest): Promise<{ ids: string[]; filmId: string | null }> {
    const into = this.intoOf(collection);
    const wf = this.workflows.get(workflow);
    if (!wf?.map.outputs.video || wf.map.refs?.min !== 1 || wf.map.refs.max !== 1) throw new BadRequest(`${workflow} does not take a first and a last frame`);
    if (raw.length < 2 || raw.length > CHAIN_MAX) throw new BadRequest(`An image chain needs 2 to ${CHAIN_MAX} images`);
    if (clips.length !== raw.length - 1) throw new BadRequest(`clips needs ${raw.length - 1} entries, one per pair of images`);
    const images = await this.materialize(raw);
    const files = images.map((s) => join(this.dataDir, this.resolveSource(s, false).path));
    const imageKey = Object.entries(wf.map.inputs).find(([, s]) => s.type === 'image')?.[0] ?? 'image';
    const jobs = clips.map(({ prompt, duration }, i) => {
      if (!prompt.trim()) throw new BadRequest(`Prompt missing for images ${i + 1} and ${i + 2}`);
      const own = { ...params, ...(duration === undefined ? {} : { duration }) };
      try {
        applyParams(wf, { ...own, prompt, [imageKey]: 'pruefung.png' });
      } catch (e) {
        throw new BadRequest(`Images ${i + 1} and ${i + 2}: ${(e as Error).message}`);
      }
      return { workflow, prompt, params: own };
    });
    if (!(Number(params.aspect) > 0)) await this.sameShape(images, files);
    const [first] = jobs;
    if (first && jobs.length === 1) return { ids: [await this.create({ ...first, images, ...(after ? { after } : {}) }, {}, randomUUID(), into)], filmId: null };
    const ids = jobs.map(() => randomUUID());
    const filmId = randomUUID();
    const meta = { ...(after ? this.afterMeta(wf, after) : {}), ...filmMeta(filmId, ids, ids.map(() => ({})), ids.slice(1).map(() => ({ duration: CHAIN_FADE }))) };
    const chain = { stopped: false };
    this.chains.set(filmId, chain);
    try {
      for (const [i, job] of jobs.entries()) {
        try {
          await this.create({ ...job, images: images.slice(i, i + 2), series: { id: filmId, index: i + 1, size: ids.length } }, meta, ids[i], into);
        } catch (e) {
          if (i) await this.cancel(ids[i - 1] as string).catch(() => {});
          throw e;
        }
        // Abgebrochen, während die übrigen noch hochgeladen wurden: ohne dieses Stück gäbe es keinen Film mehr
        if (chain.stopped || ids.slice(0, i + 1).some((x) => this.gone(x))) {
          await this.cancel(ids[i] as string).catch(() => {});
          return { ids: ids.slice(0, i + 1), filmId: null };
        }
      }
    } finally {
      this.chains.delete(filmId);
    }
    return { ids, filmId };
  }

  private gone(id: string): boolean {
    const status = getRow(this.db, id)?.status;
    return status === undefined || status === 'cancelled';
  }

  private async takeBack(pid: string): Promise<void> {
    const q = await this.comfy.queue();
    if (q.running.includes(pid)) await this.comfy.interrupt(pid);
    else await this.comfy.deleteFromQueue(pid);
  }

  /** Ohne festes Format gilt das des ersten Bilds für alle, sonst wechselte der Film mit jedem Stück die Form. */
  private async sameShape(images: ImageSource[], files: string[]): Promise<void> {
    const sizes = await Promise.all(files.map(async (f) => { const m = await sharp(f, { limitInputPixels: false }).metadata(); return { w: m.width ?? 0, h: m.height ?? 0 }; }));
    const a = sizes[0] as { w: number; h: number };
    for (const [i, b] of sizes.entries()) {
      if (a.w * b.h !== a.h * b.w) images[i] = { kind: 'upload', id: (await saveInput(this.dataDir, await cropTo(files[i] as string, a.w, a.h))).inputId };
    }
  }

  /** Letztes Stück fertig: Film als Schnitt in die Galerie, dort lässt er sich im Schnitt öffnen. Fehlt ein Stück, bleibt es bei den Stücken. */
  private startFilm(row: GenRow): void {
    const { filmId: id, filmEdits, filmJoins, afterId, afterUpscale, afterInterp, ...params } = toApi(row).params;
    const shots = filmShots(params);
    if (typeof id !== 'string' || getRow(this.db, id) || shots.some((x) => getRow(this.db, x)?.status !== 'done')) return;
    insertGeneration(this.db, {
      id, workflow: 'concat', prompt: `Schnitt aus ${shots.length} Shots`, parentId: shots[0] ?? null, into: { like: row.id },
      params: {
        shots: shots.join(','), fade: 0, format: 'mp4', edits: String(filmEdits), joins: String(filmJoins), film: true,
        ...(afterId === undefined ? {} : { afterId }), ...(afterUpscale === undefined ? {} : { afterUpscale }), ...(afterInterp === undefined ? {} : { afterInterp }),
      },
    });
    void this.renderFilm(id);
  }

  private async renderFilm(id: string): Promise<void> {
    const row = getRow(this.db, id);
    // recover() arbeitet eine ältere Liste ab: ein inzwischen fertiger Film darf nicht noch einmal anlaufen
    if (!row || (row.status !== 'queued' && row.status !== 'running') || this.joining.has(id)) return;
    this.joining.set(id, String(toApi(row).params.shots).split(','));
    const started = Date.now();
    try {
      setStatus(this.db, id, 'running');
      broadcast({ type: 'status', id, status: 'running' });
      const p = toApi(row).params;
      const files = String(p.shots).split(',').map((x) => {
        const rel = getRow(this.db, x)?.video_path;
        if (!rel || !existsSync(join(this.dataDir, rel))) throw new Error('A clip of this film no longer exists');
        return join(this.dataDir, rel);
      });
      const saved = await renderCut(this.dataDir, id, files, {
        fade: 0, format: 'mp4', edits: JSON.parse(String(p.edits)) as ShotEdit[], joins: JSON.parse(String(p.joins)) as Join[],
      });
      if (getRow(this.db, id)?.status !== 'running') return dropCut(this.dataDir, id); // inzwischen abgebrochen
      finishDone(this.db, id, { ...saved, expandedPrompt: null, durationMs: Date.now() - started });
      const done = getRow(this.db, id);
      if (!done) return;
      broadcast({ type: 'done', generation: toApi(done) });
      void this.startAfter(done);
    } catch (e) {
      dropCut(this.dataDir, id);
      const error = (e as Error).message;
      finishError(this.db, id, error);
      broadcast({ type: 'error', id, error });
      broadcast({ type: 'status', id, status: 'error' });
    } finally {
      this.joining.delete(id);
    }
  }

  /** Ein Film braucht dieses Video noch: er wird gerade gefügt, oder ein Stück davon rechnet noch. */
  uses(id: string): boolean {
    const open = listUnfinished(this.db).map((r) => { const p = toApi(r).params; return r.workflow === 'concat' ? String(p.shots).split(',') : filmShots(p); });
    return [...open, ...this.joining.values()].some((shots) => shots.includes(id));
  }

  /** „Danach“ schon beim Absenden prüfen, nicht erst nach Minuten. Die ID des Folge-Jobs steht fest: so entsteht er genau einmal, und die Oberfläche kennt ihn. */
  private afterMeta(wf: Workflow, { upscale, interp }: After): Record<string, ParamValue> {
    if (!upscale && !interp) return {};
    const video = !!wf.map.outputs.video;
    const map = (name: string) => this.workflows.get(name)?.map;
    // Ein Hochskalierer selbst: in Kacheln endet er nicht über finish(), der Folge-Job käme nie
    if (wf.map.scale || (!video && !wf.map.outputs.image)) throw new BadRequest(`${wf.map.name} has no result to work on afterwards`);
    if (upscale && !(map(upscale)?.scale && (map(upscale)?.kind === 'video') === video)) throw new BadRequest(`after.upscale: ${upscale} does not upscale ${video ? 'videos' : 'images'}`);
    if (interp && !(video && map(interp)?.kind === 'video' && map(interp)?.inputs.multiplier)) throw new BadRequest(`after.interp: ${interp} cannot interpolate this result`);
    for (const name of [upscale, interp]) {
      const block = name ? this.licenseBlock(name) : null;
      if (block) throw new BadRequest(block);
    }
    return { afterId: randomUUID(), ...(upscale ? { afterUpscale: upscale } : {}), ...(interp ? { afterInterp: interp } : {}) };
  }

  onVideoAfter(fn: (id: string, sourceId: string, after: After) => void): void {
    this.videoAfter = fn;
  }

  /** „Danach“ anstoßen, im Server: der Tab kann längst zu sein. Ein Fehler wird ein gescheiterter Eintrag, das Original bleibt fertig. */
  private async startAfter(row: GenRow): Promise<void> {
    const { afterId: id, afterUpscale, afterInterp } = toApi(row).params;
    const upscale = typeof afterUpscale === 'string' ? afterUpscale : undefined;
    const interp = typeof afterInterp === 'string' ? afterInterp : undefined;
    if (typeof id !== 'string' || getRow(this.db, id)) return;
    try {
      if (row.video_path) {
        if (!this.videoAfter) throw new Error('No video workflows loaded');
        return this.videoAfter(id, row.id, { ...(upscale ? { upscale } : {}), ...(interp ? { interp } : {}) });
      }
      const map = this.workflows.get(upscale ?? '')?.map;
      if (!upscale || !map) throw new Error(`Workflow ${String(upscale)} no longer exists`);
      const spec = map.inputs.target;
      const edge = Math.max(row.width ?? 0, row.height ?? 0);
      const target: Record<string, ParamValue> = spec ? { target: afterSize(edge, map.scale ?? 1, { default: Number(spec.default), max: spec.max ?? Infinity }) } : {};
      await this.create({ workflow: upscale, params: target, images: [{ kind: 'output', id: row.id }] }, {}, id, { like: row.id });
    } catch (e) {
      const error = (e as Error).message;
      // create hat den Fehler schon eingetragen und gemeldet, oder das Original ist inzwischen gelöscht
      if (getRow(this.db, id) || !getRow(this.db, row.id)) return;
      insertGeneration(this.db, { id, workflow: upscale ?? interp ?? row.workflow, prompt: row.prompt, params: {}, parentId: row.id, into: { like: row.id } });
      finishError(this.db, id, error);
      broadcast({ type: 'error', id, error });
      broadcast({ type: 'status', id, status: 'error' });
    }
  }

  /** Datei zu einer Bildquelle. Die Kette (parentId) zählt nur für das Hauptbild, nicht für Referenzen. */
  /** Text-Workflow (Prompt-Assistent): läuft vor allen wartenden Jobs, kein Galerie-Eintrag, wartet aufs Ergebnis. */
  async enhance(req: GenerateRequest): Promise<string> {
    const wf = this.workflows.get(req.workflow);
    if (wf?.map.kind !== 'text' || !wf.map.outputs.text) throw new BadRequest(`${req.workflow} is not a text workflow`);
    const prompt = req.prompt?.trim() ?? '';
    if (!prompt) throw new BadRequest('Prompt missing');
    const params: Record<string, ParamValue> = { ...req.params, prompt };
    const image = Object.entries(wf.map.inputs).find(([, s]) => s.type === 'image');
    const sources = await this.materialize(req.images ?? []);
    if (sources.length > (image ? 1 : 0)) throw new BadRequest(`${req.workflow} takes at most ${image ? 1 : 0} image`);
    if (image && sources.length === 0 && !image[1].optional) throw new BadRequest('Input image missing – upload it first');
    const src = sources[0] ? this.resolveSource(sources[0], true) : undefined;
    if (image) params[image[0]] = 'pruefung.png';
    let graph;
    try {
      graph = applyParams(wf, params).graph;
    } catch (e) {
      throw new BadRequest((e as Error).message);
    }
    if (image && src) {
      const data = readFileSync(join(this.dataDir, src.path));
      (graph[findNodeId(graph, image[1].node)] as { inputs: Record<string, unknown> }).inputs[image[1].field] = await this.comfy.uploadImage(data, comfyName(data));
    } else if (image) {
      dropInput(graph, image[1].node);
    }
    const pid = await this.comfy.queuePrompt(graph, false, true);
    const outId = findNodeId(wf.api, wf.map.outputs.text.node);
    const until = Date.now() + 10 * 60_000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 500));
      const entry = await this.comfy.history(pid);
      if (!entry) continue;
      if (entry.status?.status_str === 'error') {
        const err = entry.status.messages?.find(([t]) => t === 'execution_error')?.[1];
        throw new Error(String(err?.exception_message ?? 'Cancelled or error in ComfyUI'));
      }
      const text = entry.outputs[outId]?.text?.[0];
      if (typeof text === 'string') return text.trim();
      throw new Error('ComfyUI returned no text');
    }
    throw new Error('No answer from ComfyUI after 10 minutes');
  }

  /** Figur in Szene: leere Fläche, je Figur Porträt (Referenz 1 des Blatt-Jobs) und Blatt, dann die Bilder der Leiste. */
  private scene(wf: Workflow, req: GenerateRequest, text: string): { images: ImageSource[]; prompt: string; params: Record<string, ParamValue> } {
    const token = wf.map.refs?.token;
    const ids = req.figures ?? [];
    if (!token || !('prompt' in wf.map.inputs)) throw new BadRequest(`${req.workflow} cannot place figures in scenes`);
    if (ids.length > 3) throw new BadRequest('At most 3 figures per scene');
    const aspect = req.aspect ?? 16 / 9;
    const figs = ids.map((fid) => {
      const f = getFigure(this.db, fid);
      if (!f) throw new BadRequest('Figure not found');
      const st = getRow(this.db, f.sheetId)?.status;
      if (st === 'error' || st === 'cancelled') throw new BadRequest(`The sheet of "${f.name}" failed – delete the figure and create it again`);
      if (st !== 'done') throw new BadRequest(`The sheet of "${f.name}" is not finished yet`);
      return f;
    });
    const extra = req.images ?? [];
    return {
      images: [{ kind: 'blank', aspect }, ...figs.flatMap((f): ImageSource[] => [{ kind: 'input', id: f.sheetId, index: 1 }, { kind: 'output', id: f.sheetId }]), ...extra],
      prompt: scenePrompt(figs, token, extra.length, text),
      params: { figures: ids.join(','), aspect },
    };
  }

  /** Leere Flächen, Galerie-Videos und hochgeladene Videos werden zu Uploads; gleiche Fläche = gleicher Inhalt = eine Datei. */
  async materialize(sources: ImageSource[]): Promise<ImageSource[]> {
    // Video im Bildfeld: der gewählte Frame (Standard 0), derselbe Seek wie Start = N bei Video zu Video
    const frameUpload = async (rel: string, frame: number): Promise<ImageSource> => {
      const png = await sourceFrame(join(this.dataDir, rel), frame).catch((e: unknown) => {
        throw e instanceof RangeError ? new BadRequest(e.message) : e;
      });
      return { kind: 'upload', id: (await saveInput(this.dataDir, png)).inputId };
    };
    // grenze: Fläche wird vor den übrigen Prüfungen geschrieben, bei Ablehnung bleibt sie liegen (wenige KB, Dedup); aufräumen, falls inputs/ wächst
    return Promise.all(sources.map(async (s): Promise<ImageSource> => {
      if (s.kind === 'video') {
        let rel: string;
        try {
          rel = videoInputPath(s.source, (vid) => getRow(this.db, vid)?.video_path ?? null, (r) => existsSync(join(this.dataDir, r)));
        } catch (e) {
          throw new BadRequest(`Image from video: ${(e as Error).message}`);
        }
        return frameUpload(rel, s.frame ?? 0);
      }
      if (s.kind === 'output') {
        const row = getRow(this.db, s.id);
        // nicht das Vorschaubild in output_path (mittlerer Frame)
        if (row?.status === 'done' && row.video_path && existsSync(join(this.dataDir, row.video_path))) return frameUpload(row.video_path, s.frame ?? 0);
        if (s.frame !== undefined && row && !row.video_path) throw new BadRequest('frame is only for videos – this gallery item is an image');
      }
      if (s.kind !== 'blank') return s;
      if (!Number.isFinite(s.aspect) || s.aspect < 0.25 || s.aspect > 4) throw new BadRequest('Aspect ratio of the blank canvas must be between 0.25 and 4');
      return { kind: 'upload', id: (await saveInput(this.dataDir, await blankPng(s.aspect))).inputId };
    }));
  }

  private resolveSource(s: ImageSource, main: boolean): { path: string; preview: string; parentId: string | null } {
    if (s.kind === 'blank' || s.kind === 'video') throw new BadRequest(s.kind === 'blank' ? 'Blank canvas not prepared' : 'Video frame not prepared');
    if (s.kind === 'output') {
      const parent = getRow(this.db, s.id);
      if (parent?.audio_path) throw new BadRequest('This gallery item is music, not an image');
      if (!parent || parent.status !== 'done' || !parent.output_path || !parent.preview_path) {
        throw new BadRequest('Source image not found or not finished yet');
      }
      return { path: parent.output_path, preview: parent.preview_path, parentId: main ? parent.id : null };
    }
    if (s.kind === 'input') {
      const src = getRow(this.db, s.id);
      if (!src) throw new BadRequest('Job of the input image not found');
      const hit = s.index === 0
        ? (src.input_path && src.input_preview_path ? { path: src.input_path, preview: src.input_preview_path } : undefined)
        : refsOf(src)[s.index - 1];
      if (!hit) throw new BadRequest(`This job has no input image ${s.index + 1}`);
      return { ...hit, parentId: main && s.index === 0 ? src.parent_id : null };
    }
    const paths = inputPaths(s.id);
    if (!paths || !existsSync(join(this.dataDir, paths.inputPath))) throw new BadRequest('Input image missing – upload it first');
    return { path: paths.inputPath, preview: paths.inputPreviewPath, parentId: null };
  }

  /** Bilddaten einer Quelle (Upload, Ergebnis, Eingabebild eines Jobs). */
  readSource(s: ImageSource): Buffer {
    return readFileSync(join(this.dataDir, this.resolveSource(s, false).path));
  }

  /** Fertiges Bild ohne ComfyUI als Galerie-Eintrag, z. B. ein Figurenblatt aus Fotos; refs wie bei einem Blatt-Job. */
  async importImage(png: Buffer, d: { workflow: string; prompt: string; refs: ImageSource[] }, into: Into = activeCollection(this.db)): Promise<string> {
    const refs = d.refs.map((s) => {
      const { path, preview } = this.resolveSource(s, false);
      return { path, preview };
    });
    const id = randomUUID();
    const saved = await saveOutput(this.dataDir, id, png);
    insertGeneration(this.db, { id, workflow: d.workflow, prompt: d.prompt, params: { prompt: d.prompt }, refs, into });
    finishDone(this.db, id, { ...saved, expandedPrompt: null, durationMs: 0 });
    const row = getRow(this.db, id);
    if (row) broadcast({ type: 'done', generation: toApi(row) });
    return id;
  }

  /** Bilderkette: ohne dieses Stück gibt es keinen Film, die übrigen offenen fallen mit weg. Wartende zuerst, sonst liefe gleich das nächste an. */
  async cancel(id: string): Promise<void> {
    const row = getRow(this.db, id);
    const open = (r: GenRow | undefined): r is GenRow => r?.status === 'queued' || r?.status === 'running';
    const chain = this.chains.get(String(row && toApi(row).params.filmId));
    if (chain) chain.stopped = true;
    const others = row ? filmShots(toApi(row).params).filter((x) => x !== id).map((x) => getRow(this.db, x)).filter(open) : [];
    if (!open(row)) return this.cancelOne(id);
    for (const r of [...others, row].sort((a, b) => Number(a.status === 'running') - Number(b.status === 'running'))) {
      await this.cancelOne(r.id).catch((e: unknown) => { if (r.id === id) throw e; }); // ein Nachbar kann inzwischen fertig sein
    }
  }

  /** Wartend: aus der ComfyUI-Queue nehmen. Laufend: unterbrechen, execution_interrupted schließt ab. */
  private async cancelOne(id: string): Promise<void> {
    const row = getRow(this.db, id);
    if (!row) throw new BadRequest('Not found');
    if (row.status !== 'queued' && row.status !== 'running') throw new BadRequest('Job is no longer running');
    const run = this.tiled.get(id);
    if (run) {
      run.cancel = true;
      if (!run.started) {
        finishError(this.db, id, 'Cancelled', 'cancelled');
        broadcast({ type: 'status', id, status: 'cancelled' });
        void this.pushQueue();
      } else if (run.pid) {
        const pid = run.pid; // nach dem await kann schon die nächste Kachel laufen
        const q = await this.comfy.queue();
        if (q.running.includes(pid)) await this.comfy.interrupt(pid);
        else await this.comfy.deleteFromQueue(pid);
      }
      return;
    }
    const pid = row.comfy_prompt_id;
    if (!pid || !this.active.has(pid)) {
      finishError(this.db, id, 'Cancelled', 'cancelled');
      broadcast({ type: 'status', id, status: 'cancelled' });
      return;
    }
    const q = await this.comfy.queue();
    if (q.running.includes(pid)) {
      await this.comfy.interrupt(pid);
    } else {
      await this.comfy.deleteFromQueue(pid);
      this.fail(pid, 'Cancelled', 'cancelled');
    }
  }

  /** Alle offenen Jobs; Video-Upscales stehen nicht in der ComfyUI-Queue und landen nach den wartenden. */
  async queueList(): Promise<QueueItem[]> {
    const q = await this.comfy.queue();
    const rows = listUnfinished(this.db);
    const rank = (pid: string | null) => {
      if (!pid) return Number.MAX_SAFE_INTEGER;
      if (q.running.includes(pid)) return -1;
      const i = q.pending.indexOf(pid);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    return rows
      .map((r) => ({ r, k: rank(r.comfy_prompt_id) }))
      .sort((a, b) => a.k - b.k)
      .map(({ r, k }) => ({
        generation: toApi(r),
        state: r.status === 'running' || k === -1 ? 'running' : 'waiting',
        canFront: k > 0 && k !== Number.MAX_SAFE_INTEGER && this.active.has(r.comfy_prompt_id ?? ''),
      }));
  }

  async toFront(id: string): Promise<void> {
    const pid = getRow(this.db, id)?.comfy_prompt_id;
    if (!pid || !this.active.has(pid)) throw new BadRequest('Not waiting in ComfyUI');
    try {
      if (!(await this.comfy.toFront(pid))) throw new BadRequest('Already running or no longer in the queue');
    } catch (e) {
      // Gelöscht, aber nicht neu eingereiht: sonst wartete der Job für immer
      if (!(e instanceof BadRequest)) this.fail(pid, `Moving to the front failed: ${(e as Error).message}`);
      throw e;
    }
    await this.pushQueue();
  }

  addOwnQueue(fn: () => { jobs: number; pids: string[] }): void {
    this.ownQueues.push(fn);
  }

  /** ComfyUIs Queue plus Backend-Jobs, die dort (noch) keinen Prompt haben; ein laufender Kachel-/Video-Job zählt einmal. */
  private async queueCount(): Promise<{ comfy: boolean; running: number; total: number }> {
    // ComfyUI weg: die Backend-Jobs warten trotzdem und zählen weiter
    const q = this.comfy.connected ? await this.comfy.queue().catch(() => null) : null;
    const inComfy = new Set(q ? [...q.running, ...q.pending] : []);
    const runs = [...this.tiled.values()].filter((r) => !r.cancel || r.started);
    const own = [{ jobs: runs.length, pids: runs.flatMap((r) => (r.pid ? [r.pid] : [])) }, ...this.ownQueues.map((f) => f())];
    return { comfy: q !== null, running: q?.running.length ?? 0, total: queueTotal(inComfy, own) };
  }

  async pushQueue(): Promise<void> {
    const seq = ++this.queueSeq;
    const n = await this.queueCount();
    // Eine ältere Abfrage, die später antwortet, überschriebe sonst den neueren Stand
    if (seq === this.queueSeq) broadcast({ type: 'queue', remaining: n.total });
  }

  async freeVram(): Promise<void> {
    await this.comfy.free();
  }

  async memory(): Promise<MemoryStats> {
    const [m, gpu] = await Promise.all([this.comfy.memory(), gpuLoad()]);
    return { ...m, gpu };
  }

  async health(): Promise<Health> {
    const n = await this.queueCount();
    return { comfy: n.comfy, queueRunning: n.running, queuePending: n.total - n.running };
  }

  private queueTiled(id: string, wf: Workflow, params: Record<string, ParamValue>, job: TiledJob): void {
    const run: TiledRun = { started: false, cancel: false, pid: null };
    this.tiled.set(id, run);
    // Ein Fehler außerhalb von runTiled darf die Kette nicht reißen, sonst warten alle späteren Kachel-Jobs ewig
    this.tileChain = this.tileChain.then(() => this.runTiled(id, run, wf, params, job))
      .catch((e: unknown) => console.error(`Kachel-Job ${id}:`, e))
      .finally(() => { this.tiled.delete(id); void this.pushQueue(); });
    void this.pushQueue();
  }

  /** Stufe 1 am Stück (falls nötig), dann Kacheln und überblendet zusammensetzen (→ plan_upscaler_neu Phase 4). */
  private async runTiled(id: string, run: TiledRun, wf: Workflow, params: Record<string, ParamValue>, job: TiledJob): Promise<void> {
    if (run.cancel) return; // schon als abgebrochen eingetragen
    run.started = true;
    const started = Date.now();
    try {
      setStatus(this.db, id, 'running');
      broadcast({ type: 'status', id, status: 'running' });
      let base: Buffer = readFileSync(join(this.dataDir, job.path));
      const src = await sharp(base, { limitInputPixels: false }).metadata();
      const vram = (await this.comfy.memory()).vram;
      const s1 = stage1For(src.width ?? 0, src.height ?? 0, job.target, vram ? vram.total / 2 ** 30 : 0);
      if (s1) {
        broadcast({ type: 'progress', id, value: 0, max: 0, stage: 'upscaleStage1' });
        base = await this.runPrompt(run, wf, { ...params, [job.key]: s1 });
      }
      // Graustufen-Uploads hätten sonst nur einen Kanal
      const raw = await sharp(base, { limitInputPixels: false }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
      if (raw.info.channels !== 3) throw new Error(`Unexpected image with ${raw.info.channels} channels`);
      base = Buffer.alloc(0);
      const sw = raw.info.width, sh = raw.info.height;
      const scale = job.target / Math.max(sw, sh);
      const ow = Math.round(sw * scale), oh = Math.round(sh * scale);
      const tiles = tileGrid(sw, sh, ow, oh);
      const canvas = new Uint8Array(ow * oh * 3);
      // grenze: jede Kachel landet einmal in ComfyUIs input-Ordner (~10 MB), aufräumen, falls der Ordner stört
      for (const [k, t] of tiles.entries()) {
        broadcast({ type: 'progress', id, value: k, max: tiles.length, stage: 'upscaleTiles' });
        const mb = marginBox(t, sw, sh);
        const crop = await sharp(raw.data, { raw: { width: sw, height: sh, channels: 3 }, limitInputPixels: false })
          .extract({ left: mb.left, top: mb.top, width: mb.width, height: mb.height })
          .extend({ ...mb.extend, extendWith: 'mirror' }).png().toBuffer();
        const name = await this.comfy.uploadImage(crop, comfyName(crop));
        const m = TILE_MARGIN;
        const out = await this.runPrompt(run, wf, { ...params, [job.image]: name, [job.key]: Math.round(Math.max(t.w + 2 * m, t.h + 2 * m) * scale) });
        const mo = Math.round(m * scale);
        const px = await sharp(out, { limitInputPixels: false }).removeAlpha().toColourspace('srgb')
          .resize(t.ow + 2 * mo, t.oh + 2 * mo, { fit: 'fill', kernel: 'lanczos3' })
          .extract({ left: mo, top: mo, width: t.ow, height: t.oh }).raw().toBuffer();
        blendTile(canvas, ow, px, t);
      }
      broadcast({ type: 'progress', id, value: tiles.length, max: tiles.length, stage: 'upscaleTiles' });
      if (run.cancel) throw new Cancelled();
      const png = await sharp(canvas, { raw: { width: ow, height: oh, channels: 3 }, limitInputPixels: false }).png().toBuffer();
      if (run.cancel) throw new Cancelled();
      const saved = await saveOutput(this.dataDir, id, png);
      finishDone(this.db, id, { ...saved, videoPath: null, expandedPrompt: null, durationMs: Date.now() - started });
      const row = getRow(this.db, id);
      if (row) broadcast({ type: 'done', generation: toApi(row) });
    } catch (e) {
      const cancelled = e instanceof Cancelled || run.cancel;
      const msg = cancelled ? 'Cancelled' : (e as Error).message;
      finishError(this.db, id, msg, cancelled ? 'cancelled' : 'error');
      if (!cancelled) broadcast({ type: 'error', id, error: msg });
      broadcast({ type: 'status', id, status: cancelled ? 'cancelled' : 'error' });
    }
  }

  /** Ein Prompt der Kachel-Folge; Ausgabe nach temp/ statt output/, sonst bliebe jede Kachel in ComfyUIs output-Ordner liegen. */
  private async runPrompt(run: TiledRun, wf: Workflow, params: Record<string, ParamValue>): Promise<Buffer> {
    if (run.cancel) throw new Cancelled();
    const imgOut = wf.map.outputs.image;
    if (!imgOut) throw new Error('Workflow has no image output');
    const { graph } = applyParams(wf, params);
    const outId = findNodeId(graph, imgOut.node);
    const out = graph[outId] as ApiNode;
    graph[outId] = { ...out, class_type: 'PreviewImage', inputs: { images: out.inputs.images } };
    const pid = await this.comfy.queuePrompt(graph);
    run.pid = pid;
    // ComfyUIs Status-Meldung kann vor der Antwort kommen, ohne pid zählte die Kachel doppelt
    void this.pushQueue();
    try {
      let lost = 0;
      let down = 0;
      for (;;) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        let entry: Awaited<ReturnType<ComfyClient['history']>>;
        try {
          entry = await this.comfy.history(pid);
          down = 0;
          if (!entry) {
            const q = await this.comfy.queue();
            if (q.running.includes(pid) || q.pending.includes(pid)) { lost = 0; continue; }
          }
        } catch {
          if (run.cancel) throw new Cancelled();
          // Kurze Aussetzer überbrücken, ein dauerhaft weggebrochenes ComfyUI nicht ewig
          if (++down >= 120) throw new Error('ComfyUI not reachable for 2 minutes');
          continue;
        }
        if (entry) {
          if (entry.status?.status_str === 'error') {
            if (run.cancel || entry.status.messages?.some(([t]) => t === 'execution_interrupted')) throw new Cancelled();
            const err = entry.status.messages?.find(([t]) => t === 'execution_error')?.[1];
            throw new Error(`${String(err?.node_type ?? 'ComfyUI')}: ${String(err?.exception_message ?? 'Error')}`);
          }
          const img = entry.outputs[outId]?.images?.[0];
          if (!img) throw new Error('ComfyUI returned no image');
          return await this.comfy.view(img);
        }
        if (run.cancel) throw new Cancelled();
        if (++lost >= 3) throw new Error('ComfyUI lost the prompt (restarted?)');
      }
    } finally {
      run.pid = null;
    }
  }

  private async onMessage(m: ComfyMessage): Promise<void> {
    if (m.type === 'status') {
      const remaining = (m.data.status as { exec_info?: { queue_remaining?: number } } | undefined)?.exec_info?.queue_remaining;
      if (typeof remaining === 'number') void this.pushQueue();
      // Fertig-Meldungen gehen nur an den Absender; nach einem Backend-Neustart bleibt nur dieser Rundruf
      for (const pid of this.active.keys()) void this.checkHistory(pid);
      return;
    }
    const pid = m.data?.prompt_id;
    if (typeof pid !== 'string') return;
    const job = this.active.get(pid);
    if (!job) return;
    this.livePid = pid;

    switch (m.type) {
      case 'execution_start':
        this.markRunning(job);
        break;
      case 'execution_cached': {
        // Ein Sampler aus dem Cache meldet kein executing, zählt aber als erledigter Durchgang
        const api = this.workflows.get(job.workflow)?.api ?? {};
        const nodes = Array.isArray(m.data.nodes) ? m.data.nodes : [];
        job.pass += nodes.filter((n) => typeof n === 'string' && isSampler(api[n]?.class_type)).length;
        break;
      }
      case 'executing': {
        const node = m.data.node;
        if (node === null) return this.finish(pid);
        if (typeof node !== 'string') return;
        this.markRunning(job);
        job.stage = this.workflows.get(job.workflow)?.api[node]?.class_type ?? null;
        if (isSampler(job.stage ?? undefined)) job.pass++;
        broadcast({ type: 'progress', id: job.id, value: 0, max: 0, stage: job.stage, ...this.passes(job) });
        break;
      }
      case 'progress': {
        const value = Number(m.data.value);
        const max = Number(m.data.max);
        broadcast({ type: 'progress', id: job.id, value, max, stage: job.stage, ...this.passes(job) });
        break;
      }
      case 'execution_success':
        return this.finish(pid);
      case 'execution_error':
        this.fail(pid, `${String(m.data.node_type ?? 'Node')}: ${String(m.data.exception_message ?? 'Error')}`);
        break;
      case 'execution_interrupted':
        this.fail(pid, 'Cancelled', 'cancelled');
        break;
    }
  }

  private markRunning(job: Active): void {
    if (job.running) return;
    job.running = true;
    job.startedAt = Date.now(); // Laufzeit ohne Wartezeit in der Queue (Anzeige „hier ~X“)
    setStatus(this.db, job.id, 'running');
    broadcast({ type: 'status', id: job.id, status: 'running' });
  }

  /** Durchgang x von y, nur bei mehr als einem Sampler im Graphen. */
  private passes(job: Active): { pass?: number; passes?: number } {
    const passes = samplerCount(this.workflows.get(job.workflow)?.api ?? {});
    return passes > 1 && job.pass > 0 ? { pass: Math.min(job.pass, passes), passes } : {};
  }

  private async checkHistory(pid: string): Promise<void> {
    if (!this.active.has(pid)) return;
    try {
      if (await this.comfy.history(pid)) await this.finish(pid);
    } catch {
      // ComfyUI gerade weg: die Wiederaufnahme beim Reconnect holt das nach
    }
  }

  private async finish(pid: string): Promise<void> {
    const job = this.active.get(pid);
    if (!job) return;
    // execution_success kommt vor dem History-Eintrag, executing:null danach – das zweite Signal darf nicht verfallen.
    if (this.finishing.has(pid)) { this.refinish.add(pid); return; }
    this.finishing.add(pid);
    try {
      const entry = await this.comfy.history(pid);
      if (!entry) return; // noch nicht in der History; execution_success oder der Reconnect kommt wieder
      if (entry.status?.status_str === 'error') {
        // Ein Abbruch landet in der History ebenfalls als error – beim Reconnect nicht als Fehler zählen.
        if (entry.status.messages?.some(([t]) => t === 'execution_interrupted')) return this.fail(pid, 'Cancelled', 'cancelled');
        const err = entry.status.messages?.find(([t]) => t === 'execution_error')?.[1];
        return this.fail(pid, String(err?.exception_message ?? 'Error in ComfyUI'));
      }
      const wf = this.workflows.get(job.workflow);
      if (!wf) return this.fail(pid, `Workflow ${job.workflow} no longer loaded`);
      const imgOut = wf.map.outputs.image;
      const img = imgOut ? entry.outputs[findNodeId(wf.api, imgOut.node)]?.images?.[0] : undefined;
      const audOut = wf.map.outputs.audio;
      const aud = audOut ? entry.outputs[findNodeId(wf.api, audOut.node)]?.audio?.[0] : undefined;
      if (audOut && !aud) return this.fail(pid, 'ComfyUI returned no audio');
      if (!img && !aud) return this.fail(pid, 'ComfyUI returned no image');

      const vidOut = wf.map.outputs.video;
      const vids = vidOut ? entry.outputs[findNodeId(wf.api, vidOut.node)] : undefined;
      // SaveVideo meldet die Datei je nach Version unter images oder videos
      const vid = vids?.videos?.[0] ?? vids?.images?.[0];
      if (vidOut && !vid) return this.fail(pid, 'ComfyUI returned no video');
      let videoPath: string | null = null;
      if (vid) {
        videoPath = `videos/${job.id}${extname(vid.filename) || '.mp4'}`;
        mkdirSync(join(this.dataDir, 'videos'), { recursive: true });
        writeFileSync(join(this.dataDir, videoPath), await this.comfy.view(vid));
      }
      const saved: SavedImage & { audioPath?: string } = aud
        ? await saveMusic(this.dataDir, job.id, await this.comfy.view(aud), extname(aud.filename))
        : await saveOutput(this.dataDir, job.id, await this.sheetOutput(job.id, await this.comfy.view(img as ComfyImageRef)));
      const cap = wf.map.outputs.expandedPrompt;
      const text = cap ? entry.outputs[findNodeId(wf.api, cap.node)]?.text?.[0] : undefined;
      // Abgebrochen, während das Ergebnis geholt wurde: sonst wäre es doch fertig, und „Danach“ liefe an
      if (!this.active.has(pid) && aud) return dropMusic(this.dataDir, job.id, extname(aud.filename));
      if (!this.active.has(pid)) return dropCut(this.dataDir, job.id, videoPath ? extname(videoPath).slice(1) : undefined);
      finishDone(this.db, job.id, { ...saved, videoPath, expandedPrompt: text ?? null, durationMs: Date.now() - job.startedAt });
      this.active.delete(pid);
      const row = getRow(this.db, job.id);
      if (row) {
        broadcast({ type: 'done', generation: toApi(row) });
        // grenze: endet das Backend genau hier, entfällt der Folge-Job; beim Start nachholen, falls das vorkommt
        if (toApi(row).params.filmId === undefined) void this.startAfter(row);
        else this.startFilm(row);
      }
    } catch (e) {
      this.fail(pid, `Result not saved: ${(e as Error).message}`);
    } finally {
      this.finishing.delete(pid);
      if (this.refinish.delete(pid)) await this.finish(pid);
    }
  }

  /** Figurenblatt: Ausgabe aufs Raster, echte Felder aus Bild 1 zurückkleben; scheitert das, bleibt das Modellbild erhalten. */
  private async sheetOutput(id: string, png: Buffer): Promise<Buffer> {
    const row = getRow(this.db, id);
    if (!row) return png;
    const params = toApi(row).params;
    if (params.sheetKind === undefined) return png;
    try {
      return await finishSheet(params, row.input_path ? readFileSync(join(this.dataDir, row.input_path)) : null, png);
    } catch (e) {
      console.error(`Blatt ${id}: Zurückkleben gescheitert, Modellbild bleibt:`, e);
      return png;
    }
  }

  private fail(pid: string, error: string, status: 'error' | 'cancelled' = 'error'): void {
    const job = this.active.get(pid);
    if (!job) return;
    this.active.delete(pid);
    finishError(this.db, job.id, error, status);
    broadcast({ type: 'error', id: job.id, error });
    broadcast({ type: 'status', id: job.id, status });
  }

  /** Nach Start und jedem Reconnect: offene Jobs gegen ComfyUI abgleichen, damit kein fertiges Bild verloren geht. */
  private async recover(): Promise<void> {
    const q = await this.comfy.queue();
    const queued = new Set([...q.running, ...q.pending]);
    for (const r of listUnfinished(this.db)) {
      if (this.submitting.has(r.id) || this.joining.has(r.id) || this.tiled.has(r.id) || this.workflows.get(r.workflow)?.map.kind === 'video') continue;
      if (r.workflow === 'concat') {
        // Film aus Stücken, beim Beenden des Backends unterbrochen: die Clips liegen alle da
        void this.renderFilm(r.id);
        continue;
      }
      if (!r.comfy_prompt_id && this.workflows.get(r.workflow)?.map.tiles) {
        // Kachel-Job aus einem früheren Backend-Lauf: die Zwischenstände lagen nur im Speicher
        finishError(this.db, r.id, 'Interrupted – start the upscale again');
        broadcast({ type: 'error', id: r.id, error: 'Interrupted – start the upscale again' });
        continue;
      }
      if (!r.comfy_prompt_id) {
        finishError(this.db, r.id, 'Never handed to ComfyUI');
        broadcast({ type: 'error', id: r.id, error: 'Never handed to ComfyUI' });
        continue;
      }
      const pid = r.comfy_prompt_id;
      if (!this.active.has(pid)) {
        this.active.set(pid, {
          id: r.id, workflow: r.workflow, startedAt: Date.parse(r.created_at), running: r.status === 'running', stage: null, pass: 0,
        });
      }
      try {
        if (await this.comfy.history(pid)) await this.finish(pid);
        else if (!queued.has(pid)) this.fail(pid, 'No longer found in ComfyUI (ComfyUI restarted?)');
      } catch (e) {
        console.error(`Wiederaufnahme ${r.id}:`, e); // ein Job darf die übrigen nicht blockieren
      }
    }
  }
}
