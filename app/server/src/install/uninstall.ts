// Uninstaller: die Seite wählt, dieses Skript löscht (→ docs/plan/015-plan_uninstaller.md). Start über uninstall.bat.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodePath } from './comfy-node.ts';
import { catalog } from './files.ts';
import { envOf, isPortableComfy } from './setup.ts';
import { complete, holds, inside, linkTarget, measure, modelPaths, programPaths, removeTarget, uninstallPlan, works, type Choice, type Places } from './uninstall-plan.ts';
import { BadRequest, PORT, startServer, type InstallerServer } from './web.ts';

const APP = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const ENV = join(APP, '.env');
const here = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
/** uninstall.bat löscht bei diesem Code das portable Node, das bis dahin läuft. */
const EXIT_REMOVE_NODE = 10;

const env = { ...envOf(ENV), ...process.env };
// Ein eingetragener, aber ungültiger Ordner wird gemeldet: das ComfyUI daneben wäre vielleicht nicht das benutzte
const wanted = env.COMFY_DIR || resolve(APP, '..', '..', 'ComfyUI_windows_portable');
const comfy = isPortableComfy(wanted) ? wanted : null;
const DATA = resolve(APP, env.DATA_DIR ?? './data');
const at: Places = { app: APP, data: DATA, models: comfy && join(comfy, 'ComfyUI', 'models'), node: comfy && nodePath(comfy), keep: [DATA, wanted] };
const all = catalog(APP);
const NODE = join(APP, 'runtime', 'node');
// runtime als Verknüpfung: das Node dahinter gehört einer anderen Installation
const nodeGoes = () => existsSync(NODE) && !linkTarget(join(APP, 'runtime')) && !holds(NODE, at.keep ?? []);
const HOME = dirname(APP);
/** Rat zum Löschen des Rests, nie eine Laufwerkswurzel. */
const REST = dirname(HOME) === HOME ? APP : HOME;

/** Laufende Programme halten Dateien offen; beenden muss sie der Nutzer. */
async function running(): Promise<string[]> {
  // Zeitüberschreitung heißt beschäftigt, nicht aus: ComfyUI antwortet beim Laden eines Modells sekundenlang nicht
  const answers = (url: string, has: string, ok = true) => fetch(url, { signal: AbortSignal.timeout(3000) })
    .then(async (r) => r.ok === ok && (await r.text()).includes(has)).catch((e: Error) => e.name === 'TimeoutError');
  const host = !env.HOST || ['0.0.0.0', '::'].includes(env.HOST) ? '127.0.0.1' : env.HOST.includes(':') ? `[${env.HOST}]` : env.HOST;
  const [backend, web, comfyUp, installer] = await Promise.all([
    answers(`http://${host}:${env.PORT || 3000}/api/models`, 'vendor'),
    answers(env.WEB_URL ?? 'http://127.0.0.1:5173/', '<title>Brennglas</title>'),
    answers(`${(env.COMFY_URL || 'http://127.0.0.1:8188').replace(/\/$/, '')}/system_stats`, 'comfyui_version'),
    // den festen Port hat, wer zuerst da war: Installer oder ein zweiter Uninstaller
    server.url.startsWith(`http://127.0.0.1:${WANT}/`) ? false : answers(`http://127.0.0.1:${WANT}/`, 'forbidden', false),
  ]);
  return [...(backend || web ? ['Brennglas'] : []), ...(comfyUp ? ['ComfyUI'] : []), ...(installer ? ['Installer/Uninstaller'] : [])];
}

const sum = (paths: string[]) => paths.map(measure).reduce((a, m) => ({ bytes: a.bytes + m.bytes, files: a.files + m.files }), { bytes: 0, files: 0 });

const linksOf = (paths: string[]) => paths.flatMap((path) => { const to = linkTarget(path); return to ? [{ path, to }] : []; });

/** Was nach dem Löschen noch im Datenordner liegt; liest neu, statt es aus der Auswahl zu schließen. */
function dataLeft(): boolean {
  try {
    return readdirSync(DATA).length > 0;
  } catch {
    return linkTarget(DATA) !== null;
  }
}

async function state() {
  const program = [...programPaths(APP, at.keep), ...(at.node && existsSync(at.node) ? [at.node] : [])];
  const w = works(DATA);
  return {
    comfy, comfyWrong: env.COMFY_DIR && !comfy ? env.COMFY_DIR : null, data: DATA, running: await running(),
    program: { ...sum(program), node: nodeGoes() ? measure(NODE).bytes : 0, any: program.length > 0 || nodeGoes() },
    settings: existsSync(ENV),
    works: {
      ...sum(w.own), any: w.own.length > 0, link: linkTarget(DATA), unreadable: w.unreadable,
      foreign: { count: w.foreign.length, some: w.foreign.slice(0, 5) }, links: linksOf(w.own),
    },
    models: at.models === null ? [] : all.map((m) => ({ id: m.spec.id, name: m.spec.name, paths: modelPaths(at.models as string, m), whole: complete(at.models as string, m) }))
      .filter((m) => m.paths.length).map((m) => ({ id: m.id, name: m.name, whole: m.whole, bytes: sum(m.paths).bytes })),
  };
}

function choice(body: unknown): Choice {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const models = Array.isArray(b.models) ? b.models : [];
  if (!models.every((x): x is string => all.some((m) => m.spec.id === x))) throw new BadRequest('unknown model');
  return { program: b.program === true, settings: b.settings === true, works: b.works === true, models };
}

function plan(body: unknown) {
  const c = choice(body);
  const p = uninstallPlan(at, all, c);
  const node = c.program && nodeGoes() ? measure(NODE).bytes : 0;
  return { bytes: sum(p.remove.map((r) => r.path)).bytes + node, count: p.remove.length + (node ? 1 : 0), kept: p.kept.map((k) => ({ name: k.path.split(/[\\/]/).pop(), by: k.by })) };
}

let busy = false;
let server: InstallerServer;
const WANT = Number(process.env.INSTALLER_PORT) || PORT;

async function remove(body: unknown) {
  if (busy) throw new BadRequest('already running');
  const c = choice(body);
  // Eigene Werke sind nicht wiederzubeschaffen: ohne die zweite Bestätigung passiert gar nichts
  if (c.works && (body as { worksSure?: unknown }).worksSure !== true) throw new BadRequest('own works need a second confirmation');
  busy = true;
  try {
    const open = await running();
    if (open.length) throw new BadRequest(`still running: ${open.join(', ')}`);
    return erase(c);
  } catch (e) {
    busy = false;
    throw e;
  }
}

function erase(c: Choice) {
  const { remove: targets } = uninstallPlan(at, all, c);
  const links = linksOf(targets.map((x) => x.path));
  const failed: { path: string; error: string }[] = [];
  let bytes = 0;
  for (const t of targets) {
    console.log(`  ${t.path}`);
    try {
      const size = measure(t.path).bytes;
      removeTarget(at, t);
      bytes += size;
    } catch (e) {
      failed.push({ path: t.path, error: (e as Error).message });
      console.log(`    failed: ${(e as Error).message}`);
    }
  }
  const node = c.program && nodeGoes();
  console.log(failed.length ? `\nFinished, ${failed.length} item(s) could not be removed.` : '\nDone.');
  // erst antworten, dann enden: danach löscht uninstall.bat das Node
  setTimeout(() => { void server.close().then(() => process.exit(node ? EXIT_REMOVE_NODE : 0)); }, 1500);
  const left = dataLeft();
  return {
    bytes, failed, node, comfy, links, rest: c.program ? REST : null,
    data: left ? DATA : null, dataInside: left && (DATA === REST || inside(REST, DATA)), comfyInside: comfy !== null && inside(REST, comfy),
  };
}

// Gestaltung des Installers mitbenutzen statt ein zweites Mal pflegen
const page = () => here('uninstall.html').replace('/*installer-css*/', () => /<style>([\s\S]*?)<\/style>/.exec(here('page.html'))?.[1] ?? '');

try {
  server = await startServer({ page, get: { state }, post: { plan, remove } }, undefined, WANT);
  console.log(`Nothing is removed until you confirm it on the page. If it does not open, use this address:\n  ${server.url}\n\nClose this window to cancel.\n`);
  // cwd außerhalb: ein so gestarteter Browser hielte den Brennglas-Ordner sonst fest, er ließe sich nicht löschen
  if (!process.argv.includes('--no-browser')) spawn('cmd', ['/c', 'start', '', server.url], { cwd: homedir(), detached: true, stdio: 'ignore' }).unref();
} catch (e) {
  console.log(`\n${(e as Error).message}`);
  process.exitCode = 1;
}
