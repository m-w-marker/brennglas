// Installer: die Seite im Browser wählt, dieses Skript arbeitet (→ docs/erledigt/plan_installer.md Phase 5).
// Start über install.bat in der Wurzel; jeder Lauf prüft den Stand und ergänzt nur, was fehlt.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalog, download, ensureDir, extraFiles, filesToLoad, GatedError, gatedRepos, isPresent, licenseGroups, pickModels, ramNeed, rateMeter, remoteSize, repoPage, selectModels, type CatalogModel } from './files.ts';
import { COMFY_ASSET, COMFY_MIN, COMFY_RELEASE, comfyVersion, FFMPEG_RELEASE, isPortableComfy, pickComfyAsset, pickFfmpegAsset, readEnv, spaceAt, versionAtLeast, writeEnv } from './setup.ts';
import { BadRequest, startServer, type InstallerServer } from './web.ts';
import { FFMPEG_DIR, missingEncoders, toolPath } from '../tools.ts';
import { placeNodeSafe } from './comfy-node.ts';
import { prebuildCommand, sqliteLoads } from './native.ts';

const APP = fileURLToPath(new URL('../../../', import.meta.url));
const ENV = join(APP, '.env');
const EXAMPLE = join(APP, '.env.example');
const PAGE = fileURLToPath(new URL('page.html', import.meta.url));
// ComfyUI neben den Brennglas-Ordner, nicht hinein: ein Update von Brennglas fasst es so nie an.
const FALLBACK = resolve(APP, '..', '..', 'ComfyUI_windows_portable');
const UA = { 'User-Agent': 'brennglas-installer' };

// Windows bringt tar mit, es entpackt auch 7z und zip.
const TAR = (() => { const root = process.env.SystemRoot ?? process.env.windir; return root ? join(root, 'System32', 'tar.exe') : 'tar.exe'; })();

const NODES: { name: string; url: string }[] = [
  { name: 'ComfyUI-VideoHelperSuite', url: 'https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite' },
  { name: 'was-node-suite-comfyui', url: 'https://github.com/WASasquatch/was-node-suite-comfyui' },
];

/** Aus .env, sonst ein portables neben Brennglas (neue ZIP-Fassung ohne .env daneben entpackt), nie stattdessen neu laden. */
function comfyDir(): string | null {
  const d = process.env.COMFY_DIR ?? readEnv(ENV, 'COMFY_DIR');
  if (d && isPortableComfy(d)) return d;
  return isPortableComfy(FALLBACK) ? FALLBACK : null;
}
/** Auch in die laufende Umgebung: ein ungültiges COMFY_DIR von außen hätte sonst Vorrang vor der .env. */
function useComfy(dir: string): void {
  writeEnv(ENV, EXAMPLE, 'COMFY_DIR', dir);
  process.env.COMFY_DIR = dir;
}
const modelsDirOf = (comfy: string) => join(comfy, 'ComfyUI', 'models');
// Nicht nur „startet“: ein ffmpeg im PATH ohne VP9 ließ das WebM aus dem Schnitt scheitern
const ffmpegPresent = () => !missingEncoders(spawnSync(toolPath('ffmpeg'), ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? '').length;
const gitPresent = () => spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;

/** Lange Schritte asynchron, damit der Fortschritt in der Zwischenzeit zur Seite fließt; die Ausgabe landet in der Konsole. */
function run(cmd: string, args: string[], opts: { cwd?: string; shell?: boolean } = {}): Promise<number> {
  return new Promise((done) => {
    const p = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' }, ...opts });
    p.on('error', () => done(-1));
    p.on('close', (code) => done(code ?? -1));
  });
}

let releases: Promise<[ReturnType<typeof pickComfyAsset>, ReturnType<typeof pickFfmpegAsset>]> | null = null;
const getJson = (url: string) => fetch(url, { headers: UA }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const assets = () => (releases ??= Promise.all([getJson(COMFY_RELEASE).then(pickComfyAsset), getJson(FFMPEG_RELEASE).then(pickFfmpegAsset)]));

const all = catalog(APP);
const appVersion = (JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { version?: string }).version ?? '?';

function present(): Set<string> {
  const dir = comfyDir();
  if (!dir) return new Set();
  return new Set(all.flatMap((m) => m.files).filter((f) => isPresent(modelsDirOf(dir), f)).map((f) => f.key));
}
function status(have: Set<string>, m: CatalogModel): 'installed' | 'partial' | 'missing' {
  const n = m.files.filter((f) => have.has(f.key)).length;
  return n === m.files.length ? 'installed' : n ? 'partial' : 'missing';
}

// --- Anfragen der Seite ---
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
function ids(v: unknown, what: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new BadRequest(`${what}: list expected`);
  return v as string[];
}
function selection(b: Record<string, unknown>): CatalogModel[] {
  try {
    return selectModels(all, ids(b.models, 'models'), ids(b.special, 'special'));
  } catch (e) {
    throw e instanceof BadRequest ? e : new BadRequest((e as Error).message);
  }
}

async function state() {
  const dir = comfyDir();
  const have = present();
  const v = dir ? comfyVersion(dir) : null;
  const [comfyAsset, ffAsset] = await assets();
  const ff = ffmpegPresent();
  const space = spaceAt(dir ? modelsDirOf(dir) : dirname(FALLBACK));
  return {
    version: appVersion,
    comfy: dir ? { dir, version: v, old: !v || !versionAtLeast(v, COMFY_MIN), min: COMFY_MIN }
      : { dir: null, fallback: FALLBACK, asset: comfyAsset && { version: comfyAsset.version, size: comfyAsset.size } },
    git: gitPresent(),
    nodesMissing: NODES.filter((n) => !dir || !existsSync(join(dir, 'ComfyUI', 'custom_nodes', n.name))).map((n) => n.name),
    ffmpeg: { present: ff, size: ff ? null : ffAsset?.size ?? null },
    free: space.free,
    ramTotal: totalmem(),
    drive: space.drive,
    tokenSet: Boolean(readEnv(ENV, 'HF_TOKEN')),
    running,
    pick: { rec: pickModels(all, 'rec').map((m) => m.spec.id), all: pickModels(all, 'all').map((m) => m.spec.id) },
    models: all.map((m) => ({
      id: m.spec.id, name: m.spec.name, hint: m.spec.hint ?? null, recommended: m.spec.recommended === true,
      modes: Object.keys(m.spec.modes), license: m.spec.license, needsNodes: m.needsNodes, status: status(have, m),
      ram: ramNeed(m, totalmem()),
    })),
  };
}

/** Größen und Lizenzen zur aktuellen Auswahl; die Seite rechnet nichts selbst, die Logik prüft der Harness. */
function plan(body: unknown) {
  const have = present();
  const chosen = selection(asObj(body)).filter((m) => status(have, m) !== 'installed');
  const sizes: Record<string, { extra: number; unknown: boolean; shared: number; hasShared: boolean; gated: boolean }> = {};
  for (const m of all) {
    if (status(have, m) === 'installed') continue;
    const { extra, shared } = extraFiles(m, chosen, have);
    const sum = (fs: typeof extra) => fs.reduce((s, f) => s + (f.size ?? 0), 0);
    sizes[m.spec.id] = { extra: sum(extra), unknown: extra.some((f) => f.size == null), shared: sum(shared), hasShared: shared.length > 0, gated: extra.some((f) => f.gated) };
  }
  const todo = filesToLoad(modelsDirOf(comfyDir() ?? FALLBACK), chosen);
  return {
    sizes,
    total: todo.reduce((s, f) => s + (f.size ?? 0), 0),
    unknown: todo.some((f) => f.size == null),
    gated: chosen.filter((m) => m.files.some((f) => f.gated && !have.has(f.key))).map((m) => m.spec.id),
    gatedRepos: gatedRepos(chosen, have),
    groups: licenseGroups(chosen),
  };
}

function setComfy(body: unknown) {
  const p = asObj(body).path;
  if (typeof p !== 'string' || !p.trim()) throw new BadRequest('path missing');
  // Ein Lauf hat seine Schritte für das bisherige ComfyUI geplant
  if (running) throw new BadRequest('installation running');
  const dir = resolve(p.trim().replace(/^"|"$/g, ''));
  if (!isPortableComfy(dir)) throw new BadRequest('no portable ComfyUI here');
  useComfy(dir);
  return state();
}

let running = false;
let server: InstallerServer;

interface Options { comfy: 'keep' | 'download'; update: boolean; nodes: boolean; ffmpeg: boolean; models: CatalogModel[]; token?: string }

function install(body: unknown) {
  if (running) throw new BadRequest('already running');
  const b = asObj(body);
  const have = present();
  const models = selection(b).filter((m) => status(have, m) !== 'installed');
  const accepted = new Set(ids(b.accepted, 'accepted'));
  const specialOk = new Set(ids(b.specialOk, 'specialOk'));
  const open = licenseGroups(models).filter((g) => !accepted.has(g.key)).map((g) => g.key);
  const notOk = models.filter((m) => m.spec.license.request && !specialOk.has(m.spec.id)).map((m) => m.spec.id);
  if (open.length || notOk.length) throw new BadRequest(`not accepted: ${[...open, ...notOk].join(', ')}`);
  const comfy = asObj(b.comfy).mode === 'download' ? 'download' : 'keep';
  const dir = comfyDir();
  if (comfy === 'keep' && !dir) throw new BadRequest('ComfyUI missing');
  if (comfy === 'download' && dir) throw new BadRequest('ComfyUI is already there');
  // start.bat liest den Pfad aus der .env, auch für das neben Brennglas gefundene
  if (dir && readEnv(ENV, 'COMFY_DIR') !== dir) useComfy(dir);
  const token = typeof b.token === 'string' && b.token.trim() ? b.token.trim() : undefined;
  if (token) writeEnv(ENV, EXAMPLE, 'HF_TOKEN', token);
  running = true;
  void work({ comfy, update: b.update === true, nodes: b.nodes === true, ffmpeg: b.ffmpeg === true, models, token: token ?? readEnv(ENV, 'HF_TOKEN') })
    .catch((e: Error) => server.send({ type: 'fatal', error: e.message }))
    .finally(() => { running = false; });
  return { ok: true };
}

// --- Der Lauf ---
interface Step { id: string; key: string; en: string; v?: string; size?: number | null; file?: string }

function progress(id: string) {
  let last = 0;
  const meter = rateMeter();
  return (done: number, total: number | null) => {
    if (Date.now() - last < 300) return;
    last = Date.now();
    server.send({ type: 'progress', id, done, total, rate: meter(done, last) });
  };
}

/** Ziel des Laufs, einmal festgelegt: COMFY_DIR kann sich sonst zwischen zwei Schritten ändern. */
interface Ctx { dir: string | null; comfyFailed: boolean; skippedRepos: Set<string> }

async function work(o: Options): Promise<void> {
  const [comfyAsset, ffAsset] = await assets();
  const ctx: Ctx = { dir: comfyDir(), comfyFailed: false, skippedRepos: new Set() };
  const missingNodes = NODES.filter((n) => !ctx.dir || !existsSync(join(ctx.dir, 'ComfyUI', 'custom_nodes', n.name)));
  const files = filesToLoad(modelsDirOf(ctx.dir ?? FALLBACK), o.models);
  const steps: Step[] = [];
  if (o.comfy === 'download') steps.push({ id: 'comfy', key: 'stDl', en: 'Download ComfyUI', v: comfyAsset?.version, size: comfyAsset?.size ?? null }, { id: 'unpack', key: 'stUnpack', en: 'Unpack ComfyUI' });
  if (o.update && o.comfy === 'keep') steps.push({ id: 'update', key: 'stUpdate', en: 'Update ComfyUI' });
  if (o.nodes && missingNodes.length) steps.push({ id: 'nodes', key: 'stNodes', en: 'Custom nodes' });
  if (o.ffmpeg && !ffmpegPresent()) steps.push({ id: 'ffmpeg', key: 'stFfmpeg', en: 'ffmpeg', size: ffAsset?.size ?? null });
  steps.push({ id: 'deps', key: 'stPkg', en: 'Brennglas packages' });
  for (const f of files) steps.push({ id: `f:${f.key}`, key: 'stFile', en: f.name, file: f.name, size: f.size });
  server.send({ type: 'plan', steps });

  let errors = 0;
  for (const s of steps) {
    server.send({ type: 'step', id: s.id, state: 'run' });
    console.log(`\n> ${s.en}`);
    try {
      const r = await doStep(s, o, ctx, comfyAsset, ffAsset, missingNodes);
      server.send({ type: 'step', id: s.id, state: r === 'skip' ? 'skip' : 'done' });
      if (r === 'skip') { errors++; console.log('  skipped'); }
    } catch (e) {
      errors++;
      const gated = e instanceof GatedError;
      if (gated && s.file) ctx.skippedRepos.add(repoPage((e as GatedError).message));
      // Ohne ComfyUI fehlt Nodes und Modellen das Ziel; ffmpeg und die Pakete laufen trotzdem
      if (s.id === 'comfy' || s.id === 'unpack') ctx.comfyFailed = true;
      server.send({ type: 'step', id: s.id, state: 'error', error: gated ? 'gated' : (e as Error).message });
      console.log(`  failed: ${gated ? 'gated repo, token missing or terms not accepted' : (e as Error).message}`);
    }
  }
  server.send({ type: 'done', errors, claude: claudeConfig() });
  console.log(errors ? `\nFinished with ${errors} problem(s), see the page. Run install.bat again to retry.` : '\nDone. Start Brennglas with start.bat. You can close this window.');
}

async function doStep(s: Step, o: Options, ctx: Ctx, comfyAsset: ReturnType<typeof pickComfyAsset>, ffAsset: ReturnType<typeof pickFfmpegAsset>,
  missingNodes: typeof NODES): Promise<'done' | 'skip'> {
  const parent = dirname(FALLBACK);
  const archive = join(parent, COMFY_ASSET);
  switch (s.id) {
    case 'comfy': {
      if (!comfyAsset) throw new Error('ComfyUI download not found on GitHub, try again later');
      // Archiv und entpackter Ordner liegen kurz nebeneinander.
      if (spaceAt(parent).free < comfyAsset.size * 4) throw new Error(`not enough space in ${parent}`);
      await download(comfyAsset.url, archive, undefined, progress(s.id));
      return 'done';
    }
    case 'unpack': {
      if (ctx.comfyFailed) return 'skip';
      if (await run(TAR, ['-xf', archive, '-C', parent]) !== 0) throw new Error(`unpacking failed, unpack ${archive} with 7-Zip into ${parent}`);
      rmSync(archive, { force: true });
      if (!isPortableComfy(FALLBACK)) throw new Error(`no portable ComfyUI in ${FALLBACK} after unpacking`);
      useComfy(FALLBACK);
      ctx.dir = FALLBACK;
      return 'done';
    }
    case 'update': {
      if (!ctx.dir) return 'skip';
      if (await run('cmd', ['/c', 'update_comfyui_stable.bat', 'nopause'], { cwd: join(ctx.dir, 'update') }) !== 0) throw new Error('update failed, see the console');
      return 'done';
    }
    case 'nodes': {
      if (!ctx.dir) return 'skip';
      if (!gitPresent()) throw new Error('git missing: https://git-scm.com/');
      const nodesDir = join(ctx.dir, 'ComfyUI', 'custom_nodes');
      const failed: string[] = [];
      for (const n of missingNodes) {
        const target = join(nodesDir, n.name);
        if (await run('git', ['clone', '--depth', '1', n.url, target]) !== 0) {
          // Halber Klon gälte beim nächsten Lauf als installiert
          rmSync(target, { recursive: true, force: true });
          failed.push(n.name);
          continue;
        }
        const req = join(target, 'requirements.txt');
        if (existsSync(req) && await run(join(ctx.dir, 'python_embeded', 'python.exe'), ['-s', '-m', 'pip', 'install', '-r', req]) !== 0) failed.push(`${n.name} (pip)`);
      }
      if (failed.length) throw new Error(`could not install ${failed.join(', ')}`);
      return 'done';
    }
    case 'ffmpeg': return installFfmpeg(ffAsset, s.id);
    case 'deps': {
      if (ctx.dir) placeNodeSafe(ctx.dir);
      return installDeps();
    }
    default: {
      const f = s.file && o.models.flatMap((m) => m.files).find((x) => `f:${x.key}` === s.id);
      if (!f || !f.url || !ctx.dir) return 'skip';
      if (ctx.skippedRepos.has(repoPage(f.url))) throw new GatedError(f.url);
      const dest = join(modelsDirOf(ctx.dir), f.folder, f.name);
      // Eine angefangene .part braucht nur noch den Rest
      const have = existsSync(`${dest}.part`) ? statSync(`${dest}.part`).size : 0;
      if (f.size && f.size - have > spaceAt(dirname(dest)).free) throw new Error('not enough space for this file');
      await download(f.url, dest, o.token, progress(s.id));
      return 'done';
    }
  }
}

// ffmpeg: Schnitt, Videodateien als Quelle, MP4 aus Sequenzen; portabel nach app/runtime/ffmpeg
async function installFfmpeg(asset: ReturnType<typeof pickFfmpegAsset>, id: string): Promise<'done'> {
  if (!asset) throw new Error('ffmpeg download not found on GitHub, try again later');
  const runtime = dirname(FFMPEG_DIR);
  const zip = join(runtime, asset.name);
  // Der Build unter diesem Namen wird täglich neu gebaut: eine halbe Datei von gestern nicht fortsetzen
  rmSync(`${zip}.part`, { force: true });
  await download(asset.url, zip, undefined, progress(id));
  const tmp = join(runtime, 'ffmpeg-tmp');
  rmSync(tmp, { recursive: true, force: true });
  ensureDir(tmp);
  if (await run(TAR, ['-xf', zip, '-C', tmp]) !== 0) {
    rmSync(zip, { force: true });
    throw new Error('unpacking failed');
  }
  rmSync(FFMPEG_DIR, { recursive: true, force: true });
  renameSync(join(tmp, asset.name.replace(/\.zip$/, '')), FFMPEG_DIR);
  rmSync(tmp, { recursive: true, force: true });
  rmSync(zip, { force: true });
  return 'done';
}

// Abhängigkeiten von Brennglas; corepack holt pnpm selbst, nichts wird global installiert
async function installDeps(): Promise<'done'> {
  const marker = join(APP, 'node_modules', '.modules.yaml');
  const fresh = existsSync(marker) && statSync(marker).mtimeMs >= statSync(join(APP, 'pnpm-lock.yaml')).mtimeMs;
  if (!fresh && await run('corepack pnpm install --frozen-lockfile', [], { cwd: APP, shell: true }) !== 0) throw new Error('pnpm install failed, see the console');
  // Nach einem Node-Wechsel baut pnpm install nichts neu
  if (!sqliteLoads()) {
    const { args, cwd } = prebuildCommand();
    if (await run(process.execPath, args, { cwd }) !== 0 || !sqliteLoads()) throw new Error(`better-sqlite3 has no build for Node.js ${process.version}`);
  }
  return 'done';
}

// Fertiger Block mit den echten Pfaden; process.execPath ist das Node, das gerade läuft (auch das portable).
function claudeConfig(): string {
  return JSON.stringify({ mcpServers: { brennglas: { command: process.execPath, args: [join(APP, 'mcp', 'src', 'index.ts')] } } }, null, 2);
}

function openBrowser(url: string): void {
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
}

try {
  console.log(`Brennglas installer ${appVersion}. Run it again any time: it only adds what is missing.`);
  // Größen fehlen nur bei Einträgen ohne size in der Liste; gesperrte bleiben ohne Anmeldung unbekannt.
  await Promise.all(all.flatMap((m) => m.files).filter((f) => f.size == null && f.url && !f.gated)
    .map(async (f) => { f.size = await remoteSize(f.url as string); }));
  server = await startServer({ page: () => readFileSync(PAGE, 'utf8'), get: { state }, post: { plan, comfy: setComfy, install } });
  console.log(`\nThe installer opens in your browser. If it does not, open this address:\n  ${server.url}\n`);
  console.log('Keep this window open while installing. Closing it stops the installer; downloads continue on the next run.');
  openBrowser(server.url);
} catch (e) {
  console.log(`\n${(e as Error).message}`);
  process.exitCode = 1;
}
