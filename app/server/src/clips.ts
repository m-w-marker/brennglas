import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { encodeArgs, frameRate, planConcat, type ClipInfo, type ConcatExtras, type CutFormat, type Join, type ShotEdit } from './concat-plan.ts';
import type { Grade } from '@brennglas/shared';
import { missingEncoders, toolPath } from './tools.ts';
import { frameCount, frameSeconds, loaderSeek } from './video-input.ts';

function run(tool: 'ffmpeg' | 'ffprobe', args: string[]): Promise<string> {
  const cmd = toolPath(tool);
  return new Promise((ok, fail) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', (e) => fail(new Error(`${tool}: ${e.message} – install.bat sets it up`)));
    child.on('close', (code) => (code === 0 ? ok(out) : fail(new Error(`${tool} Code ${String(code)}: ${err.trim().slice(-600)}`))));
  });
}

/** channels: Kanäle der ersten Tonspur, 0 = keine. */
export async function probe(file: string): Promise<ClipInfo & { channels: number }> {
  const raw = await run('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,width,height,r_frame_rate,avg_frame_rate,duration,channels:stream_disposition=attached_pic:format=duration', '-of', 'json', file]);
  type Stream = { codec_type?: string; width?: number; height?: number; r_frame_rate?: string; avg_frame_rate?: string; duration?: string; channels?: number; disposition?: { attached_pic?: number } };
  const j = JSON.parse(raw) as { streams?: Stream[]; format?: { duration?: string } };
  // Cover-Bild in mp4/m4a zählt als Video-Stream, ist aber keins
  const v = j.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  // Länge der Videospur: ist sie kürzer als der Container, setzte xfade sonst hinter ihr Ende an und verlöre den Rest still
  const own = Number(v?.duration);
  const duration = own > 0 ? own : Number(j.format?.duration);
  if (!v?.width || !v.height || !Number.isFinite(duration)) throw new Error(`No readable video: ${file}`);
  const audio = j.streams?.find((s) => s.codec_type === 'audio');
  return { duration, width: v.width, height: v.height, fps: frameRate(v.avg_frame_rate, v.r_frame_rate), hasAudio: !!audio, channels: audio ? Number(audio.channels) || 2 : 0 };
}

const MUXER: Record<string, string> = { '.mp4': 'mp4', '.mov': 'mov', '.webm': 'webm' };

/** Stereo-Kopie (Bild kopiert) unter inputs/, einmal je Quelle: VHS liest nur Mono/Stereo, 5.1 käme mit „Originalton“ zerhackt an. */
export async function stereoSource(dataDir: string, rel: string): Promise<string> {
  const ext = extname(rel).toLowerCase();
  const out = `inputs/${basename(rel, extname(rel))}.stereo${ext}`;
  if (existsSync(join(dataDir, out))) return out;
  // Zwei Jobs mit derselben Quelle schrieben sonst dieselbe .part (Windows: EBUSY, ein Job scheitert)
  const key = join(dataDir, out);
  const running = stereoRuns.get(key);
  if (running) return running;
  const job = (async () => {
    mkdirSync(join(dataDir, 'inputs'), { recursive: true });
    const part = join(dataDir, `${out}.part`);
    try {
      await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', join(dataDir, rel), '-map', '0:V:0', '-map', '0:a:0', '-c:v', 'copy',
        '-ac', '2', '-c:a', ext === '.webm' ? 'libopus' : 'aac', '-b:a', '256k', '-f', MUXER[ext] ?? 'mp4', part]);
      renameSync(part, join(dataDir, out));
    } finally {
      rmSync(part, { force: true });
    }
    return out;
  })().finally(() => stereoRuns.delete(key));
  stereoRuns.set(key, job);
  return job;
}
const stereoRuns = new Map<string, Promise<string>>();

export interface ConcatOptions {
  fade: number;
  /** Übergang je Shot-Paar; fehlt er, gilt fade als Überblendung. Zur Endkarte endJoin, sonst fade. */
  joins?: Join[];
  endJoin?: Join;
  /** Kürzen und Tempo je Shot, gleiche Reihenfolge wie files. */
  edits?: ShotEdit[];
  /** Standbild am Ende (z. B. Logo-Karte), wird wie ein stummer Shot angehängt. */
  endcard?: { file: string; seconds: number };
  music?: { file: string; volume: number; shotVolume: number };
  logo?: { file: string; scale: number; position: 'tl' | 'tr' | 'bl' | 'br' };
  fadeIn?: number;
  fadeOut?: number;
  /** Über alle Shots, nicht über Endkarte und Logo. */
  grade?: Grade;
  format?: CutFormat;
  /** Klein und schnell, zum Ansehen vor dem Rendern. */
  preview?: boolean;
}

async function probeImage(file: string): Promise<{ width: number; height: number }> {
  const raw = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', file]);
  const s = (JSON.parse(raw) as { streams?: { width?: number; height?: number }[] }).streams?.[0];
  if (!s?.width || !s.height) throw new Error(`No readable image: ${file}`);
  return { width: s.width, height: s.height };
}

/** Shots zu einem MP4 (H.264 + AAC) oder WebM (VP9 + Opus); fade in Sekunden, 0 = harter Schnitt; optional Endkarte, Musik, Logo. */
export async function concatClips(files: string[], o: ConcatOptions, out: string): Promise<{ duration: number; width: number; height: number }> {
  const clips: ClipInfo[] = await Promise.all(files.map(probe));
  const inputs = files.flatMap((f) => ['-i', f]);
  const fps = clips[0]?.fps ?? 24;
  if (o.endcard) {
    clips.push({ ...(await probeImage(o.endcard.file)), duration: o.endcard.seconds, fps, hasAudio: false });
    inputs.push('-loop', '1', '-framerate', String(fps), '-t', String(o.endcard.seconds), '-i', o.endcard.file);
  }
  const extras: ConcatExtras = {
    ...(o.fadeIn ? { fadeIn: o.fadeIn } : {}), ...(o.fadeOut ? { fadeOut: o.fadeOut } : {}), ...(o.preview ? { maxHeight: 480 } : {}),
    ...(o.grade ? { grade: o.grade, endcard: !!o.endcard } : {}),
  };
  if (o.music) {
    if (!(await probeHasAudio(o.music.file))) throw new Error(`No audio track in ${o.music.file}`);
    extras.music = { input: clips.length, volume: o.music.volume, shotVolume: o.music.shotVolume };
    inputs.push('-i', o.music.file);
  }
  if (o.logo) {
    await probeImage(o.logo.file);
    extras.logo = { input: clips.length + (o.music ? 1 : 0), scale: o.logo.scale, position: o.logo.position };
    inputs.push('-i', o.logo.file);
  }
  const joins: Join[] = [...(o.joins ?? files.slice(1).map(() => ({ duration: o.fade }))), ...(o.endcard ? [o.endJoin ?? { duration: o.fade }] : [])];
  const plan = planConcat(clips, joins, extras, o.edits);
  const enc = encodeArgs(o.format ?? 'mp4', o.preview);
  try {
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', plan.filter, '-map', '[v]', '-map', '[a]', ...enc, out]);
  } catch (e) {
    // fehlt VP9, meldet ffmpeg nur „Unrecognized option 'deadline'“
    const need = enc.filter((a, i) => /^-c:[va]$/.test(enc[i - 1] ?? '') && a.startsWith('lib'));
    const fehlt = missingEncoders(await run('ffmpeg', ['-hide_banner', '-encoders']).catch(() => ''), need);
    if (fehlt.length) throw new Error(`ffmpeg (${toolPath('ffmpeg')}) has no ${fehlt.join(' and ')}: run install.bat again, it sets up a complete one`);
    throw e;
  }
  return plan;
}

async function probeHasAudio(file: string): Promise<boolean> {
  const raw = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', file]);
  return !!(JSON.parse(raw) as { streams?: { codec_type?: string }[] }).streams?.some((x) => x.codec_type === 'audio');
}

/** Ein Frame als PNG; at = Sekunden ab Anfang, null = der letzte. */
/** Erster Frame so, wie ihn der Video-Loader im Graphen bei 24 fps liefert: das Bildfeld zeigt dann genau den ersten Steuer-Frame. */
export async function loaderFrame(file: string, at: number): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'brennglas-frame-'));
  const png = join(dir, 'f.png');
  const { pre, post } = loaderSeek(at);
  try {
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-an', ...pre, '-i', file, ...post, '-vf', 'fps=fps=24', '-frames:v', '1', png]);
    // Letzte Frames bei 50–120 fps verwirft der fps-Filter (der Loader hätte dort auch keinen): dann der Quell-Frame selbst
    if (!existsSync(png)) await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-an', ...pre, '-i', file, ...post, '-frames:v', '1', png]);
    if (!existsSync(png)) throw new RangeError(`No frame at ${at.toFixed(3)} s – past the end of the video`);
    return readFileSync(png);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Frame N in der Bildrate der Quelle, genau wie Video zu Video bei Start = N (Bildfeld und /api/video-frame); RangeError hinter dem Ende. */
export async function sourceFrame(file: string, frame: number, info?: { duration: number; fps: number }): Promise<Buffer> {
  const { duration, fps } = info ?? await probe(file);
  const frames = frameCount({ duration, fps });
  if (frame >= frames) throw new RangeError(`Frame ${frame} is past the end (the video has ${frames} frames, counted from 0)`);
  return loaderFrame(file, frameSeconds(frame, fps));
}

export async function frameAt(file: string, at: number | null): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'brennglas-frame-'));
  const png = join(dir, 'f.png');
  try {
    // -update 1 überschreibt je Frame: übrig bleibt der letzte der letzten Sekunde
    const seek = at === null ? ['-sseof', '-1'] : ['-ss', String(at)];
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...seek, '-i', file, ...(at === null ? ['-update', '1'] : ['-frames:v', '1']), png]);
    return readFileSync(png);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
