import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, parse, resolve } from 'node:path';
import sharp from 'sharp';
import { AFTER_FPS, afterFactor, afterSize, MP4_CRF, type After, type ParamValue } from '@brennglas/shared';
import type { ComfyClient } from './comfy/client.ts';
import { applyParams, coerce, type Workflow } from './comfy/workflow.ts';
import { finishDone, finishError, getRow, insertGeneration, listUnfinished, setStatus, toApi, type DB } from './db.ts';
import { broadcast } from './events.ts';
import { saveOutput } from './images.ts';
import { BadRequest } from './jobs.ts';
import { probe } from './clips.ts';
import { toolPath } from './tools.ts';
import { blockOutputs, blockSize, freeName, interpNames, isVideoFile, listFrames, ownedOutputs, planBlocks, sameBase, sequencePattern, sequenceVideoArgs, videoStem } from './video-plan.ts';

const POLL_MS = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TEMP_SUB = 'brennglas_video';
/** Format der Einzelbilder; Jobs von vor der Auswahl hatten immer 16-bit-PNG. */
const STILL: Record<string, { ext: string; depth: string }> = {
  png16: { ext: 'png', depth: '16-bit' },
  png8: { ext: 'png', depth: '8-bit' },
  jpg: { ext: 'jpg', depth: '8-bit' },
};

interface Running {
  id: string;
  pid: string | null;
  cancel: boolean;
  /** ffmpeg beim Zerlegen einer Videodatei; Abbrechen beendet ihn, statt Minuten auf das Ende zu warten. */
  child: ChildProcess | null;
}

/** Merkt im Ziel, aus welcher Videodatei die Frames stammen; gleicher Name aus anderer Quelle mischte sonst alte Frames ein. */
const markerOf = (dst: string, src: string) => join(dst, `.${videoStem(parse(src).base)}.brennglas-quelle`);
const sourceId = (src: string) => { const s = statSync(src); return `${resolve(src)}|${s.size}|${Math.round(s.mtimeMs)}`; };
/** Merkt im Ziel Verfahren, Größe und Faktor; ein anderer Lauf übersprang sonst fertige Frames und mischte zwei Verfahren. */
const runOf = (dst: string) => join(dst, '.brennglas-verfahren.json');
const runId = (workflow: string, p: Record<string, ParamValue>) => JSON.stringify({ workflow, size: p.size ?? null, multiplier: factorOf(p) });

class Cancelled extends Error {}

/** Ein Durchgang über alle Frames: Workflow, seine Felder und der Faktor der Bildrate. */
interface Pass {
  wf: Workflow;
  params: Record<string, ParamValue>;
  m: number;
}

/** „Danach“ hat keinen Zielordner: Einzelbilder nur in video-tmp, das Ergebnis nur in der Galerie. */
const isAfter = (p: Record<string, ParamValue>) => p.dst === undefined;

/** Faktor der Bildrate (RIFE-Feld multiplier); Hochskalierer haben keinen, dann 1. */
const factorOf = (p: Record<string, ParamValue>) => Math.max(1, Math.round(Number(p.multiplier ?? 1)) || 1);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** Ein Shot als Folge von ComfyUI-Prompts; fertige Frames im Ziel werden übersprungen, so setzt ein Neustart fort. */
export class VideoJobs {
  private readonly waiting: string[] = [];
  private running: Running | null = null;
  private readonly db: DB;
  private readonly comfy: ComfyClient;
  private readonly wfs: Map<string, Workflow>;
  private readonly dataDir: string;

  /** Meldet geänderte Warteschlange (Zähler oben). */
  private readonly onQueue: () => void;

  constructor(db: DB, comfy: ComfyClient, wfs: Workflow[], dataDir: string, onQueue: () => void) {
    this.onQueue = onQueue;
    this.db = db;
    this.comfy = comfy;
    this.wfs = new Map(wfs.map((w) => [w.map.name, w]));
    this.dataDir = dataDir;
    // Nach einem Backend-Neustart läuft nichts mehr; die fertigen Frames liegen aber im Ziel
    for (const r of listUnfinished(db)) {
      if (!this.wfs.has(r.workflow)) continue;
      finishError(db, r.id, isAfter(toApi(r).params) ? 'Interrupted'
        : 'Interrupted – starting again resumes at the last finished frame');
    }
    try {
      rmSync(join(dataDir, 'video-tmp'), { recursive: true, force: true });
    } catch {
      // ein verwaistes ffmpeg hält noch Dateien offen (EBUSY) – der Start darf daran nicht scheitern
    }
  }

  /** Für den Zähler: wartende plus laufender Job, dazu dessen Prompt, falls er gerade in ComfyUI steht. */
  queued(): { jobs: number; pids: string[] } {
    return { jobs: this.waiting.length + (this.running ? 1 : 0), pids: this.running?.pid ? [this.running.pid] : [] };
  }

  owns(workflow: string): boolean {
    return this.wfs.has(workflow);
  }

  create(workflow: string, params: Record<string, ParamValue>, into?: string): string {
    const wf = this.wfs.get(workflow);
    if (!wf) throw new BadRequest(`${workflow} is not a video workflow`);
    const job = wf.map.job ?? {};
    const values: Record<string, ParamValue> = {};
    const graphParams: Record<string, ParamValue> = { frames: 'pruefung', names: 'pruefung' };
    try {
      for (const [key, spec] of Object.entries(job)) values[key] = coerce(key, spec, params[key], Math.random);
      for (const key of Object.keys(params)) {
        if (key in job) continue;
        if (wf.map.inputs[key]?.hidden || !(key in wf.map.inputs)) throw new Error(`Unknown parameter ${key}`);
        graphParams[key] = params[key] as ParamValue;
      }
      Object.assign(values, Object.fromEntries(Object.entries(applyParams(wf, graphParams).values).filter(([k]) => !wf.map.inputs[k]?.hidden)));
    } catch (e) {
      throw new BadRequest((e as Error).message);
    }
    // Galerie-Video (hineingezogen): seine Datei unter data/ ist die Quelle
    const raw = String(values.src).trim();
    const gallery = UUID.test(raw) ? getRow(this.db, raw)?.video_path : undefined;
    if (UUID.test(raw) && !gallery) throw new BadRequest('This gallery item has no finished video');
    const src = gallery ? join(this.dataDir, gallery) : raw;
    // Leer = eigener Ordner je Quelle und Verfahren; ein hineingezogenes Video hat keinen Ort, neben dem das Ergebnis landen könnte
    const dst = String(values.dst ?? '').trim()
      || join(this.dataDir, 'upscaled', `${videoStem(parse(src).base)}_${wf.map.name.split('-')[0] ?? 'video'}`);
    const isVideo = isAbsolute(src) && existsSync(src) && statSync(src).isFile() && isVideoFile(src);
    if (!isAbsolute(src) || !existsSync(src) || !(isVideo || statSync(src).isDirectory())) {
      throw new BadRequest(`Source not found – folder of frames or video file (mp4, mov, mkv, webm): ${src}`);
    }
    if (!isAbsolute(dst)) throw new BadRequest('Give the target folder as a full path');
    const hasFfmpeg = () => spawnSync(toolPath('ffmpeg'), ['-version'], { stdio: 'ignore' }).status === 0;
    let ours: (f: string) => boolean = () => false;
    if (isVideo) {
      if (!hasFfmpeg()) throw new BadRequest('A video file as source needs ffmpeg – install.bat sets it up');
      const marker = markerOf(dst, src);
      const stem = `${videoStem(parse(src).base)}_`.toLowerCase();
      // Ohne Marker, aber mit Frames gleichen Namens: Herkunft unbekannt, also auch ablehnen
      ours = (f) => f.toLowerCase().startsWith(stem) && !isVideoFile(f);
      const foreign = existsSync(marker)
        ? readFileSync(marker, 'utf8').trim() !== sourceId(src)
        : existsSync(dst) && readdirSync(dst).some(ours);
      if (foreign) throw new BadRequest('The target folder holds frames of another video with the same name – choose another target folder');
    } else {
      // Gleicher Ordner: die Ergebnisse trügen die Namen der Quelle und überschrieben PNG-Originale
      if (samePath(src, dst)) throw new BadRequest('Target folder must differ from the source folder');
      const frames = listFrames(readdirSync(src), String(values.pattern));
      if (frames.length === 0) throw new BadRequest(`No images in ${src} match "${String(values.pattern)}"`);
      const bases = new Set(frames.map((f) => parse(f).name.toLowerCase()));
      ours = (f) => bases.has(parse(f).name.toLowerCase());
      const twice = sameBase(frames);
      if (twice.length) throw new BadRequest(`Same name, different extension – would give the same target file: ${twice.slice(0, 3).join(', ')}`);
      if (values.format !== 'png' && !hasFfmpeg()) throw new BadRequest('A video needs ffmpeg – install.bat sets it up');
      if ((values.format !== 'png' || factorOf(values) > 1) && !sequencePattern(frames.map((f) => parse(f).name))) {
        throw new BadRequest(factorOf(values) > 1 ? 'Interpolation needs consecutively numbered frames'
          : 'Video only with consecutively numbered frames – otherwise choose PNG output');
      }
    }
    const run = runId(wf.map.name, values);
    const known = existsSync(runOf(dst)) ? readFileSync(runOf(dst), 'utf8').trim() : null;
    // Ohne Vermerk, aber mit Frames passender Namen: Verfahren unbekannt (z. B. SeedVR2 bis 0.54), also auch ablehnen
    if (known !== null ? known !== run : existsSync(dst) && readdirSync(dst).some(ours)) {
      throw new BadRequest('The target folder holds frames of another method, size or factor – choose another target folder');
    }
    values.src = src;
    values.dst = dst;

    const id = randomUUID();
    insertGeneration(this.db, { id, workflow: wf.map.name, prompt: `${src} → ${dst}`, params: values, into });
    this.waiting.push(id);
    broadcast({ type: 'status', id, status: 'queued' });
    this.onQueue();
    void this.next();
    return id;
  }

  /** „Danach“ an einem fertigen Video der Galerie: ein Eintrag für beide Schritte. Die Quelle bleibt als ID stehen, so öffnet Remix sie im Formular. */
  after(id: string, sourceId: string, { upscale, interp }: After): void {
    const row = getRow(this.db, sourceId);
    const wf = this.wfs.get(upscale ?? interp ?? '');
    if (!row?.video_path || !wf) throw new Error('No finished video or unknown workflow');
    const size: Record<string, ParamValue> = upscale ? { size: afterSize(Math.max(row.width ?? 0, row.height ?? 0), wf.map.scale ?? 1) } : {};
    insertGeneration(this.db, {
      id, workflow: wf.map.name, prompt: row.prompt, parentId: sourceId, into: { like: sourceId },
      params: { src: sourceId, still: 'jpg', format: 'mp4', ...size, ...(upscale && interp ? { afterInterp: interp } : {}) },
    });
    this.waiting.push(id);
    broadcast({ type: 'status', id, status: 'queued' });
    this.onQueue();
    void this.next();
  }

  /** Ein wartender oder laufender „Danach“-Schritt liest dieses Video noch (Bild am Anfang, Ton am Ende). */
  uses(sourceId: string): boolean {
    return [...this.waiting, this.running?.id].some((id) => id !== undefined && getRow(this.db, id)?.parent_id === sourceId);
  }

  /** true, wenn der Job zu diesem Modul gehört. */
  async cancel(id: string): Promise<boolean> {
    const i = this.waiting.indexOf(id);
    if (i >= 0) {
      this.waiting.splice(i, 1);
      finishError(this.db, id, 'Cancelled', 'cancelled');
      broadcast({ type: 'status', id, status: 'cancelled' });
      this.onQueue();
      return true;
    }
    if (this.running?.id !== id) return false;
    this.running.cancel = true;
    this.running.child?.kill();
    if (this.running.pid) await this.drop(this.running.pid);
    return true;
  }

  private async drop(pid: string): Promise<void> {
    const q = await this.comfy.queue();
    if (q.running.includes(pid)) await this.comfy.interrupt(pid);
    else await this.comfy.deleteFromQueue(pid);
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const id = this.waiting.shift();
    if (!id) return;
    this.running = { id, pid: null, cancel: false, child: null };
    const tmp = join(this.dataDir, 'video-tmp', id);
    try {
      await this.run(this.running, tmp);
    } catch (e) {
      const cancelled = e instanceof Cancelled;
      const msg = cancelled ? 'Cancelled' : (e as Error).message;
      finishError(this.db, id, msg, cancelled ? 'cancelled' : 'error');
      if (!cancelled) broadcast({ type: 'error', id, error: msg });
      broadcast({ type: 'status', id, status: cancelled ? 'cancelled' : 'error' });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      this.running = null;
      this.onQueue();
      void this.next();
    }
  }

  private async run(job: Running, tmp: string): Promise<void> {
    const row = getRow(this.db, job.id);
    if (!row) throw new Error('Job vanished');
    const p = JSON.parse(row.params_json) as Record<string, ParamValue>;
    const wf = this.wfs.get(row.workflow);
    if (!wf) throw new Error(`Workflow ${row.workflow} no longer exists`);
    const after = isAfter(p);
    const gallery = after ? getRow(this.db, String(p.src))?.video_path : undefined;
    if (after && !gallery) throw new Error('The original video is gone');
    const src = gallery ? join(this.dataDir, gallery) : String(p.src);
    // Videodatei: erst in Einzelbilder zerlegen, danach läuft alles wie bei einem Ordner; Bildrate und Ton aus der Datei
    let dir = src;
    let fps = Number(p.fps);
    let audio: string | null = null;
    if (statSync(src).isFile()) {
      const info = await probe(src);
      fps = info.fps;
      if (info.hasAudio) audio = src;
      dir = join(tmp, 'src');
      mkdirSync(dir, { recursive: true });
      setStatus(this.db, job.id, 'running');
      broadcast({ type: 'status', id: job.id, status: 'running' });
      broadcast({ type: 'progress', id: job.id, value: 0, max: 0, stage: 'extract' });
      // 0:V ohne Cover-Bild; feste Rate, damit Bildzahl und Ton auch bei variabler Bildrate (Handy, OBS) zusammenpassen
      await ffmpeg(['-i', src, '-map', '0:V:0', '-fps_mode', 'cfr', '-r', String(fps), join(dir, `${videoStem(parse(src).base)}_%06d.png`)],
        (c) => { job.child = c; }).catch((e: unknown) => { throw job.cancel ? new Cancelled() : e; });
      if (job.cancel) throw new Cancelled();
      if (!after) {
        mkdirSync(String(p.dst), { recursive: true });
        writeFileSync(markerOf(String(p.dst), src), sourceId(src));
      }
    }
    let frames = listFrames(readdirSync(dir), dir === src ? String(p.pattern) : '*');
    if (frames.length === 0) throw new Error(dir === src ? 'No matching frames left in the source folder' : 'ffmpeg returned no frames');
    const still = STILL[String(p.still)] ?? STILL.png16 as { ext: string; depth: string };
    const passes = after ? this.afterPasses(wf, p, fps) : [{ wf, params: p, m: factorOf(p) }];

    const started = Date.now();
    setStatus(this.db, job.id, 'running');
    broadcast({ type: 'status', id: job.id, status: 'running' });
    let names: string[] = [];
    for (const [i, pass] of passes.entries()) {
      const dst = after ? join(tmp, `pass${i + 1}`) : String(p.dst);
      mkdirSync(dst, { recursive: true });
      if (!after) writeFileSync(runOf(dst), runId(wf.map.name, p));
      names = await this.pass(job, pass, dir, frames, dst, tmp, still, passes.length > 1 ? { pass: i + 1, passes: passes.length } : {});
      // Zwischenstände in 4K sind je Durchgang schnell über 1 GB
      if (after) rmSync(dir, { recursive: true, force: true });
      dir = dst;
      frames = names.map((n) => `${n}.${still.ext}`);
      fps *= pass.m;
    }

    let videoPath: string | null = null;
    if (p.format !== 'png') {
      if (job.cancel) throw new Cancelled();
      broadcast({ type: 'progress', id: job.id, value: 0, max: 0, stage: 'encode' });
      const file = await encode(dir, names, still.ext, String(p.format), fps, audio, (c) => { job.child = c; })
        .catch((e: unknown) => { throw job.cancel ? new Cancelled() : e; });
      // Kopie für die Galerie (abspielen, herunterladen); Löschen des Eintrags trifft nur sie, nie das Ergebnis im Ziel
      if (p.format === 'mp4') {
        mkdirSync(join(this.dataDir, 'videos'), { recursive: true });
        videoPath = `videos/${job.id}.mp4`;
        copyFileSync(file, join(this.dataDir, videoPath));
      }
    }
    // „Danach“ zeigt wie das Original den mittleren Frame, ein Shot den letzten
    const poster = frames[after ? Math.floor(frames.length / 2) : frames.length - 1] as string;
    const saved = await saveOutput(this.dataDir, job.id, readFileSync(join(dir, poster)));
    finishDone(this.db, job.id, { ...saved, videoPath, expandedPrompt: null, durationMs: Date.now() - started });
    const fin = getRow(this.db, job.id);
    if (fin) broadcast({ type: 'done', generation: toApi(fin) });
  }

  /** Durchgänge eines „Danach“: erst hochskalieren, dann Zwischenbilder – andersherum rechnete der Upscaler doppelt so viele Bilder. */
  private afterPasses(wf: Workflow, p: Record<string, ParamValue>, fps: number): Pass[] {
    const up = wf.map.scale ? wf : null;
    const interp = up ? this.wfs.get(String(p.afterInterp ?? '')) : wf;
    if (p.afterInterp !== undefined && !interp) throw new Error(`Workflow ${String(p.afterInterp)} no longer exists`);
    const m = afterFactor(fps);
    const passes = [...(up ? [{ wf: up, params: p, m: 1 }] : []), ...(interp && m > 1 ? [{ wf: interp, params: { multiplier: m }, m }] : [])];
    if (passes.length === 0) throw new Error(`The video already runs at ${Math.round(fps)} fps (target ${AFTER_FPS})`);
    return passes;
  }

  /** Alle Frames eines Ordners durch einen Workflow, blockweise; was im Ziel schon liegt, wird übersprungen. Liefert die Namen der Ausgabe. */
  private async pass(job: Running, { wf, params: p, m }: Pass, dir: string, frames: string[], dst: string, tmp: string,
    still: { ext: string; depth: string }, step: { pass?: number; passes?: number }): Promise<string[]> {
    const bases = frames.map((f) => parse(f).name);
    const names = m > 1 ? interpNames(bases, m) : bases;
    if (!names) throw new Error('Interpolation needs consecutively numbered frames');
    const out = (idx: number) => join(dst, `${names[idx] as string}.${still.ext}`);
    const first = await sharp(join(dir, frames[0] as string)).metadata();
    const plan = wf.map.blocks ?? { budget: 150, context: 0 };
    const per = blockSize(first.width ?? 1920, first.height ?? 1080, plan.budget, plan.step, m);
    // Zwischenbilder an der Blockgrenze brauchen den Frame davor
    const context = Math.max(plan.context, m > 1 ? 1 : 0);
    const blocks = planBlocks(frames.length, (i) => ownedOutputs(i, m).every((idx) => existsSync(out(idx))), per, context);
    let done = frames.length - blocks.reduce((n, b) => n + b.frames.length, 0);
    const report = () => broadcast({ type: 'progress', id: job.id, value: done, max: frames.length, stage: 'video', ...step });
    report();

    for (const b of blocks) {
      if (job.cancel) throw new Cancelled();
      const all = [...b.ctx, ...b.frames];
      // Eigener Ordner je Block und Lauf: gleiche Eingaben beantwortete ComfyUI aus dem Cache, ohne zu speichern
      const stage = join(tmp, `b${String(b.frames[0])}-${randomUUID().slice(0, 8)}`);
      mkdirSync(stage, { recursive: true });
      all.forEach((fi, k) => copyFileSync(join(dir, frames[fi] as string), join(stage, `${String(k).padStart(6, '0')}${extname(frames[fi] as string)}`)));
      const tmpNames = Array.from({ length: (all.length - 1) * m + 1 }, (_, k) => `f${String(k).padStart(5, '0')}`);
      const graphParams: Record<string, ParamValue> = { frames: stage, names: tmpNames.join('\n'), ext: still.ext, bitdepth: still.depth };
      for (const [k, v] of Object.entries(p)) if (k in wf.map.inputs && !wf.map.inputs[k]?.hidden) graphParams[k] = v;
      const { graph } = applyParams(wf, graphParams);
      job.pid = await this.comfy.queuePrompt(graph);
      // Abbruch, während der Block unterwegs war: cancel() kannte die pid noch nicht, er liefe sonst zu Ende
      if (job.cancel) await this.drop(job.pid);
      this.onQueue(); // ComfyUIs Status-Meldung kann vor der pid kommen, der Block zählte sonst doppelt
      await this.waitFor(job);
      job.pid = null;
      for (const { k, idx } of blockOutputs(all, b.frames[0] as number, m)) {
        const png = await this.comfy.view({ filename: `${tmpNames[k] as string}.${still.ext}`, subfolder: TEMP_SUB, type: 'temp' });
        const target = out(idx);
        // Erst vollständig schreiben, dann umbenennen: ein halber Frame zählte sonst beim Fortsetzen als fertig
        writeFileSync(`${target}.part`, png);
        renameSync(`${target}.part`, target);
      }
      rmSync(stage, { recursive: true, force: true });
      done += b.frames.length;
      report();
    }
    return names;
  }

  /** Wartet auf den Block in der History; Aussetzer von ComfyUI überbrückt, ein verlorener Prompt ist ein Fehler. */
  private async waitFor(job: Running): Promise<void> {
    const pid = job.pid as string;
    let lost = 0;
    for (;;) {
      await sleep(POLL_MS);
      let entry: Awaited<ReturnType<ComfyClient['history']>>;
      let queued = false;
      try {
        entry = await this.comfy.history(pid);
        if (!entry) {
          const q = await this.comfy.queue();
          queued = q.running.includes(pid) || q.pending.includes(pid);
        }
      } catch {
        if (job.cancel) throw new Cancelled(); // sonst bliebe ein Abbruch bei totem ComfyUI ewig hängen
        continue; // ComfyUI kurz weg, weiter warten
      }
      if (entry) {
        if (entry.status?.status_str !== 'error') return;
        if (job.cancel || entry.status.messages?.some(([t]) => t === 'execution_interrupted')) throw new Cancelled();
        const err = entry.status.messages?.find(([t]) => t === 'execution_error')?.[1];
        throw new Error(`${String(err?.node_type ?? 'ComfyUI')}: ${String(err?.exception_message ?? 'Error')}`);
      }
      if (queued) { lost = 0; continue; }
      if (job.cancel) throw new Cancelled();
      if (++lost >= 3) throw new Error('ComfyUI lost the block (restarted?) – starting again resumes');
    }
  }
}

/** Bildfolge → Video neben den Frames; Name aus dem Präfix der Frames, mit Zähler statt zu überschreiben. */
async function encode(dst: string, bases: string[], ext: string, format: string, fps: number, audio: string | null,
  onChild: (c: ChildProcess | null) => void): Promise<string> {
  const seq = sequencePattern(bases);
  if (!seq) throw new Error('Frames not consecutively numbered – video skipped');
  const name = seq.prefix.replace(/[_\-. ]+$/, '') || 'video';
  // apad: ist der Ton etwas kürzer als das Bild, schnitte -shortest sonst die letzten Bilder ab
  const sound = audio ? ['-i', audio, '-map', '0:v', '-map', '1:a:0', '-af', 'apad', '-c:a', format === 'prores' ? 'pcm_s16le' : 'aac', '-b:a', '256k', '-shortest'] : [];
  const file = join(dst, freeName((f) => existsSync(join(dst, f)), name, format === 'prores' ? 'mov' : 'mp4'));
  // -frames:v: ältere, längere Folgen mit gleichem Namen im Ziel liest image2 sonst weiter mit ein
  await ffmpeg(['-framerate', String(fps), '-start_number', String(seq.start), '-i', join(dst, `${seq.pattern}.${ext}`),
    ...sound, '-frames:v', String(bases.length), ...sequenceVideoArgs(format, MP4_CRF), file], onChild)
    .catch((e: unknown) => { rmSync(file, { force: true }); throw e; }); // Abbruch: kein halbes Video im Zielordner
  return file;
}

async function ffmpeg(args: string[], onChild: (c: ChildProcess | null) => void = () => {}): Promise<void> {
  args = ['-hide_banner', '-loglevel', 'error', '-y', ...args];
  await new Promise<void>((ok, fail) => {
    const child = spawn(toolPath('ffmpeg'), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    onChild(child);
    child.on('close', () => onChild(null));
    let err = '';
    child.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    child.on('error', (e) => fail(new Error(`ffmpeg: ${e.message}`)));
    child.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg Code ${String(code)}: ${err.trim()}`))));
  });
}
