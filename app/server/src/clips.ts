import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readdir, rm, stat } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { encodeArgs, frameRate, planConcat, type AudioTrack, type ClipInfo, type ConcatExtras, type ConcatPlan, type CutFormat, type Join, type LightInput, type ShotEdit } from './concat-plan.ts';
import sharp from 'sharp';
import { FRAME_ZOOM_MAX, fxFrame, lightSvg, textSvg, type CutAspect, type CutEffect, type CutText, type Grade } from '@brennglas/shared';
import { missingEncoders, toolPath } from './tools.ts';
import { frameCount, frameSeconds, loaderSeek } from './video-input.ts';

/** feed: Daten für die Standardeingabe. */
export function run(tool: 'ffmpeg' | 'ffprobe', args: string[], cwd?: string, feed?: AsyncIterable<Buffer>): Promise<string> {
  const cmd = toolPath(tool);
  return new Promise((ok, fail) => {
    const child = spawn(cmd, args, { stdio: [feed ? 'pipe' : 'ignore', 'pipe', 'pipe'], ...(cwd ? { cwd } : {}) });
    let out = '';
    let err = '';
    // bricht ffmpeg ab, nennt close den Grund, nicht die gerissene Leitung
    if (feed && child.stdin) pipeline(feed, child.stdin).catch(() => {});
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', (e) => fail(new Error(`${tool}: ${e.message} – install.bat sets it up`)));
    child.on('close', (code) => (code === 0 ? ok(out) : fail(new Error(`${tool} Code ${String(code)}: ${err.trim().slice(-600)}`))));
  });
}

/** channels: Kanäle der ersten Tonspur, 0 = keine. */
export async function probe(file: string): Promise<ClipInfo & { channels: number }> {
  const raw = await run('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,width,height,r_frame_rate,avg_frame_rate,duration,channels:stream_disposition=attached_pic:stream_tags=DURATION:format=duration', '-of', 'json', file]);
  type Stream = { codec_type?: string; width?: number; height?: number; r_frame_rate?: string; avg_frame_rate?: string; duration?: string; channels?: number; disposition?: { attached_pic?: number }; tags?: { DURATION?: string } };
  const j = JSON.parse(raw) as { streams?: Stream[]; format?: { duration?: string } };
  // Cover-Bild in mp4/m4a zählt als Video-Stream, ist aber keins
  const v = j.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  // Länge der Videospur: ist sie kürzer als der Container, setzte xfade sonst hinter ihr Ende an und verlöre den Rest still
  // MKV und WebM nennen sie nur als Text „00:00:03.000“
  const own = Number(v?.duration) || (v?.tags?.DURATION ?? '').split(':').reduce((s, x) => s * 60 + Number(x), 0);
  const duration = own > 0 ? own : Number(j.format?.duration);
  if (!v?.width || !v.height || !Number.isFinite(duration)) throw new Error(`No readable video: ${file}`);
  const audio = j.streams?.find((s) => s.codec_type === 'audio');
  return { duration, width: v.width, height: v.height, fps: frameRate(v.avg_frame_rate, v.r_frame_rate), hasAudio: !!audio, channels: audio ? Number(audio.channels) || 2 : 0 };
}

const MUXER: Record<string, string> = { '.mp4': 'mp4', '.mov': 'mov', '.webm': 'webm' };
/** Windows nimmt 32767 Zeichen Kommandozeile; Rand für Programmpfad und Anführungszeichen. */
const CMD_MAX = 30000;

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
  /** Ein durchgehender Track ab 0 (MCP, alte Schnitte); wird zum ersten Audioclip. */
  music?: { file: string; volume: number; shotVolume: number };
  /** Audiospur: Datei, Start im Film, Ausschnitt der Datei (end null = bis zum Ende), Lautstärke, Blenden. */
  audio?: { file: string; at: number; start: number; end: number | null; volume: number; fadeIn: number; fadeOut: number }[];
  /** Ton der Shots unter der Audiospur. */
  shotVolume?: number;
  texts?: CutText[];
  logo?: { file: string; scale: number; position: 'tl' | 'tr' | 'bl' | 'br' };
  fadeIn?: number;
  fadeOut?: number;
  /** Über alle Shots, nicht über Endkarte und Logo. */
  grade?: Grade;
  format?: CutFormat;
  /** Seitenverhältnis; fehlt es, das des ersten Videos. */
  aspect?: CutAspect;
  /** Effekt-Clips, die wirken sollen (ausgeblendete Spuren schon weggelassen). */
  effects?: CutEffect[];
  /** Klein und schnell, zum Ansehen vor dem Rendern. */
  preview?: boolean;
}

async function probeImage(file: string): Promise<{ width: number; height: number }> {
  const raw = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', file]);
  const s = (JSON.parse(raw) as { streams?: { width?: number; height?: number }[] }).streams?.[0];
  if (!s?.width || !s.height) throw new Error(`No readable image: ${file}`);
  return { width: s.width, height: s.height };
}

/** Bild mit langer Seite über cap verkleinert nach out, sonst unverändert file. */
async function capImage(file: string, cap: number, out: string): Promise<string> {
  const m = await sharp(file, { limitInputPixels: false }).metadata();
  if (!m.width || !m.height || Math.max(m.width, m.height) <= cap) return file;
  await sharp(file, { limitInputPixels: false }).resize({ width: cap, height: cap, fit: 'inside' }).png().toFile(out);
  return out;
}

/** Shots zu einem MP4 (H.264 + AAC) oder WebM (VP9 + Opus); fade in Sekunden, 0 = harter Schnitt; optional Endkarte, Musik, Logo.
 *  Ein Shot mit edits[i].still ist ein Bild (files[i]) oder mit at ein eingefrorener Frame des Videos files[i]. */
export async function concatClips(files: string[], o: ConcatOptions, out: string): Promise<ConcatPlan> {
  const tmp = mkdtempSync(join(tmpdir(), CUT_TMP));
  // ffmpeg läuft im tmp-Ordner: alles von außen absolut
  const abs = <T extends { file: string }>(x: T): T => ({ ...x, file: resolve(x.file) });
  try {
    return await concatIn(tmp, files.map((f) => (f ? resolve(f) : f)), {
      ...o, ...(o.endcard ? { endcard: abs(o.endcard) } : {}), ...(o.music ? { music: abs(o.music) } : {}), ...(o.audio ? { audio: o.audio.map(abs) } : {}), ...(o.logo ? { logo: abs(o.logo) } : {}),
    }, resolve(out));
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const CUT_TMP = 'brennglas-cut-';
/** Render-Ordner, die ein beendetes Backend liegen ließ, löschen; erst nach einem Tag, ein zweites Backend könnte gerade rendern. Wirft nie. */
export async function cleanCutTemp(dir = tmpdir(), now = Date.now()): Promise<number> {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !/^brennglas-cut-[A-Za-z0-9]{6}$/.test(e.name)) continue;
    try {
      if (now - (await stat(join(dir, e.name))).mtimeMs < 86_400_000) continue;
      await rm(join(dir, e.name), { recursive: true, force: true });
      n++;
    } catch {
      // gesperrt: beim nächsten Start
    }
  }
  return n;
}

async function concatIn(tmp: string, files: string[], o: ConcatOptions, out: string): Promise<ConcatPlan> {
  const stills = await Promise.all(files.map(async (f, i) => {
    const still = o.edits?.[i]?.still;
    if (o.edits?.[i]?.gap) {
      const png = join(tmp, `gap${i}.png`);
      await sharp({ create: { width: 16, height: 16, channels: 3, background: '#000' } }).png().toFile(png);
      return png;
    }
    if (!still || still.at === undefined) return still ? f : null;
    const png = join(tmp, `still${i}.png`);
    writeFileSync(png, await frameAt(f, still.at));
    return png;
  }));
  const videos = await Promise.all(files.map((f, i) => (stills[i] === null ? probe(f) : null)));
  // Bildrate des Films = erstes Video, wie bisher; nur Standbilder → 24
  const fps = videos.find((v) => v)?.fps ?? 24;
  // Riesige Standbilder (16k-Upscale) lehnt ffmpeg ab, -loop dekodiert sie je Frame: auf das 4-Fache des Films (Zoom 4×) verkleinern
  const film = videos.find((v) => v);
  const cap = FRAME_ZOOM_MAX * (film ? Math.max(film.width, film.height) : 1920);
  for (const [i, img] of stills.entries()) if (img) stills[i] = await capImage(img, cap, join(tmp, `cap${i}.png`));
  const endcard = o.endcard ? await capImage(o.endcard.file, cap, join(tmp, 'capend.png')) : null;
  const clips: ClipInfo[] = await Promise.all(files.map(async (_, i) => {
    const img = stills[i];
    return img ? { ...(await probeImage(img)), duration: o.edits?.[i]?.still?.seconds ?? 1, fps, hasAudio: false } : videos[i] as ClipInfo;
  }));
  const inputs = files.flatMap((f, i) => {
    const img = stills[i];
    return img ? ['-loop', '1', '-framerate', String(fps), '-t', String(clips[i]?.duration), '-i', img] : ['-i', f];
  });
  if (o.endcard && endcard) {
    clips.push({ ...(await probeImage(endcard)), duration: o.endcard.seconds, fps, hasAudio: false });
    inputs.push('-loop', '1', '-framerate', String(fps), '-t', String(o.endcard.seconds), '-i', endcard);
  }
  const extras: ConcatExtras = {
    ...(o.fadeIn ? { fadeIn: o.fadeIn } : {}), ...(o.fadeOut ? { fadeOut: o.fadeOut } : {}), ...(o.preview ? { maxHeight: 480 } : {}),
    ...(o.grade ? { grade: o.grade } : {}), ...(o.endcard ? { endcard: true } : {}), ...(o.aspect ? { aspect: o.aspect } : {}),
    ...(o.effects?.length ? { effects: o.effects } : {}),
  };
  // Eingaben nach den Shots: Audioclips, Logo, Texte; next = Index der nächsten
  let next = clips.length;
  const tracks = [...(o.music ? [{ file: o.music.file, at: 0, start: 0, end: null, volume: o.music.volume, fadeIn: 0.3, fadeOut: 1.5 }] : []), ...(o.audio ?? [])];
  const audio: AudioTrack[] = [];
  for (const a of tracks) {
    const len = await audioLength(a.file);
    if (len === null) throw new Error(`No audio track in ${a.file}`);
    audio.push({ input: next++, at: a.at, start: a.start, len: Math.max(0, Math.min(a.end ?? len, len) - a.start), volume: a.volume, fadeIn: a.fadeIn, fadeOut: a.fadeOut });
    inputs.push('-i', a.file);
  }
  if (audio.length) {
    extras.audio = audio;
    extras.shotVolume = o.music?.shotVolume ?? o.shotVolume ?? 1;
  }
  if (o.logo) {
    await probeImage(o.logo.file);
    extras.logo = { input: next++, scale: o.logo.scale, position: o.logo.position };
    inputs.push('-i', o.logo.file);
  }
  const texts = (o.texts ?? []).filter((x) => x.text.trim());
  extras.texts = texts.map((x) => ({ input: next++, at: x.at, len: x.len, fadeIn: x.fadeIn, fadeOut: x.fadeOut }));
  extras.lightInput = next;
  const joins: Join[] = [...(o.joins ?? files.slice(1).map(() => ({ duration: o.fade }))), ...(o.endcard ? [o.endJoin ?? { duration: o.fade }] : [])];
  const plan = planConcat(clips, joins, extras, o.edits);
  // Texte erst jetzt: ihre Bilder brauchen die Filmgröße aus dem Plan
  for (const [k, x] of texts.entries()) {
    const png = join(tmp, `text${k}.png`);
    await sharp(Buffer.from(textSvg(x, plan.width, plan.height))).png().toFile(png);
    // nie übers Filmende: overlay hielte sonst das letzte Filmbild, solange der Text noch Bilder hat (→ plan_abnahme_nacharbeit S-01)
    inputs.push('-loop', '1', '-framerate', String(fps), '-t', String(Math.min(Math.round((x.at + x.len) * 1000) / 1000 + 0.1, plan.duration - 0.5 / plan.fps)), '-i', basename(png));
  }
  // relativ zum tmp-Ordner: 200 absolute Pfade sprengten die Kommandozeile; ein Thread je Licht, sonst öffnete jedes einen je Kern
  for (const [k, l] of plan.lights.entries()) {
    await lightVideo(join(tmp, `light${k}.mkv`), l, plan);
    inputs.push('-threads', '1', '-i', `light${k}.mkv`);
  }
  const enc = encodeArgs(o.format ?? 'mp4', o.preview);
  for (const [k, t] of plan.fxCmds.entries()) writeFileSync(join(tmp, `fx${k}.cmd`), t);
  let graph = ['-filter_complex', plan.filter];
  // Graph aus einer Datei, wenn der Aufruf zu lang würde: 30 Clips mit Film-Look scheiterten an spawn ENAMETOOLONG (ein Wackeln allein hat 5,7 KB)
  if ([...inputs, plan.filter, ...enc, out].join(' ').length > CMD_MAX) {
    writeFileSync(join(tmp, 'graph.txt'), plan.filter);
    graph = ['-/filter_complex', 'graph.txt'];
  }
  try {
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, ...graph, '-map', '[v]', '-map', '[a]', ...enc, out], tmp);
  } catch (e) {
    // fehlt VP9, meldet ffmpeg nur „Unrecognized option 'deadline'“
    const need = enc.filter((a, i) => /^-c:[va]$/.test(enc[i - 1] ?? '') && a.startsWith('lib'));
    const fehlt = missingEncoders(await run('ffmpeg', ['-hide_banner', '-encoders']).catch(() => ''), need);
    if (fehlt.length) throw new Error(`ffmpeg (${toolPath('ffmpeg')}) has no ${fehlt.join(' and ')}: run install.bat again, it sets up a complete one`);
    throw e;
  }
  return plan;
}

/** Lens Flare/Light Leak als kleines, fast verlustfreies Zwischenvideo (die Verläufe sind weich, ffmpeg skaliert hoch), Bild 0 = l.first. */
export async function lightVideo(file: string, l: LightInput, plan: Pick<ConcatPlan, 'width' | 'height' | 'fps'>): Promise<void> {
  const k = Math.min(1, (l.effect.kind === 'leak' ? 480 : 960) / Math.max(plan.width, plan.height));
  const w = Math.max(1, Math.round(plan.width * k));
  const h = Math.max(1, Math.round(plan.height * k));
  const draw = async (n: number) => sharp(Buffer.from(lightSvg(fxFrame(l.effect, n, plan.fps)?.light ?? [], w, h))).removeAlpha().raw().toBuffer();
  let bad: unknown;
  async function* frames() {
    try {
      for (let n = l.first; n < l.end; n += 8) yield* await Promise.all(Array.from({ length: Math.min(8, l.end - n) }, (_, j) => draw(n + j)));
    } catch (e) {
      bad = e;
    }
  }
  // direkt in ffmpeg statt als PNG je Bild: 10 min Flare waren 3 GB im tmp-Ordner, so rund 0,25 GB
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-framerate', String(plan.fps), '-i', '-',
    '-c:v', 'libx264rgb', '-crf', '8', '-preset', 'veryfast', file], undefined, frames()).catch((e: unknown) => { throw bad ?? e; });
  if (bad) throw bad;
}

/** Länge (Sekunden) und Kanäle einer Tondatei, null ohne Tonspur. */
export async function audioInfo(file: string): Promise<{ duration: number; channels: number } | null> {
  const raw = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration,channels:format=duration', '-of', 'json', file]);
  const j = JSON.parse(raw) as { streams?: { codec_type?: string; duration?: string; channels?: number }[]; format?: { duration?: string } };
  const a = j.streams?.find((x) => x.codec_type === 'audio');
  if (!a) return null;
  const d = Number(a.duration);
  return { duration: d > 0 ? d : Number(j.format?.duration) || 0, channels: Number(a.channels) || 2 };
}
const audioLength = async (file: string): Promise<number | null> => (await audioInfo(file))?.duration ?? null;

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

/** Ab dieser kurzen Kante rechnet Weiterführen kleiner; mehr geht nicht erst hoch und durch reverse, das alle Bilder im Speicher hält. */
const TAIL_EDGE = 1088;
/** Abtastrate und Samples je Latent des LTX-Ton-Encoders (comfy/sd.py). */
const LTX_RATE = 44100, LTX_HOP = 4096;

/** Das Ende eines Videos, `frames` Bilder in 24 fps samt Ton (Weiterführen), verlustfrei als MKV. Rückwärts gezählt: so ist das letzte Bild
 *  bei jeder Bildrate das letzte der Quelle, sonst spränge die Fortsetzung. */
export async function tailClip(file: string, frames: number, info: { duration: number; width: number; height: number }): Promise<Buffer> {
  const start = Math.max(0, info.duration - frames / 24);
  const from = Math.max(0, start - 0.25);
  // grenze: andere Bildraten als 24/48 werden auf 24 gerastert (doppelte oder fehlende Bilder), minterpolate davor, falls die Bewegung dort stockt
  // +0,4 Bild: genau auf der Rastergrenze nahm fps=24 bei 30 und 60 fps das vorletzte Bild
  const video = [...shrink(info, TAIL_EDGE), 'reverse', 'setpts=PTS-STARTPTS+0.4/(24*TB)', 'fps=24', `trim=end_frame=${frames}`, 'setpts=PTS-STARTPTS', 'reverse'];
  // Der Ton-Encoder von LTX schneidet mittig auf ganze Latente: ungerade Längen lägen 40 ms zu früh. apad: endet der Ton vor dem Bild, folgt Stille
  const samples = Math.floor((frames / 24) * (LTX_RATE / LTX_HOP)) * LTX_HOP;
  const sound = `atrim=start=${(start - from).toFixed(6)},asetpts=PTS-STARTPTS,aresample=${LTX_RATE},apad,atrim=end_sample=${samples}`;
  return losslessClip(['-ss', from.toFixed(6), '-i', file], video, ['-af', sound]);
}

/** Der Anfang eines Videos als Referenz, wie tailClip. Etwas länger als das Ergebnis: H3 rundet die Länge auf und schneidet selbst; größer als 768 rechnet der Node ohnehin klein. */
export const headClip = (file: string, seconds: number, info: { width: number; height: number }): Promise<Buffer> =>
  losslessClip(['-t', String(seconds + 0.75), '-i', file], [...shrink(info, 768), 'fps=24']);

/** Über iw/ih statt über die Maße aus probe: ein Handyvideo steht quer in der Datei und kommt erst gedreht im Filter an. */
const shrink = ({ width, height }: { width: number; height: number }, edge: number): string[] => {
  const k = edge / Math.min(width, height);
  return k < 1 ? [`scale=w=2*round(iw*${k.toFixed(6)}/2):h=2*round(ih*${k.toFixed(6)}/2):flags=lanczos`] : [];
};

async function losslessClip(input: string[], video: string[], audio: string[] = []): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'brennglas-tail-'));
  const out = join(dir, 't.mkv');
  try {
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...input, '-map', '0:V:0', '-map', '0:a:0?', '-vf', video.join(','), ...audio,
      '-c:v', 'libx264', '-qp', '0', '-preset', 'veryfast', '-c:a', 'pcm_s16le', '-ac', '2', '-map_metadata', '-1', '-fflags', '+bitexact', out]);
    return readFileSync(out);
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
    // -update 1 überschreibt je Frame: übrig bleibt der letzte der letzten Sekunde. Bei at das Bild, das dort zu sehen ist (das letzte
    // bis at, wie im Browser); -ss allein nähme das erste danach (→ plan_abnahme_nacharbeit S-05)
    // grenze: Fenster 0,5 s, ein Video unter 2 fps (Diashow) fiele aufs letzte Bild zurück – dann Fenster aus der Bildrate
    const from = at === null ? 0 : Math.max(0, at - 0.5);
    const seek = at === null ? ['-sseof', '-1'] : from > 0 ? ['-ss', String(from)] : [];
    const pick = at === null ? ['-update', '1'] : ['-vf', `trim=end=${Math.round((at - from + 0.0005) * 1e6) / 1e6},reverse`, '-frames:v', '1'];
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...seek, '-i', file, '-an', ...pick, png]);
    // hinter dem letzten Bild (Container länger als die Videospur) schreibt ffmpeg still nichts: dann das letzte Bild
    if (!existsSync(png)) await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-1', '-i', file, '-update', '1', png]);
    return readFileSync(png);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
