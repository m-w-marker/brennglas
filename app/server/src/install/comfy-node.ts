// Eigener ComfyUI-Node für Cover: legt ihn nach custom_nodes und hält ihn aktuell (→ comfy.md, Musik).
// Nur Bordmittel: läuft aus start.bat, bevor ComfyUI startet, und aus dem Installer.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPortableComfy, readEnv } from './setup.ts';

const APP = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE = join(APP, 'comfy-nodes', '__init__.py');
export const NODE_DIR = 'brennglas-nodes';

export const nodePath = (comfy: string): string => join(comfy, 'ComfyUI', 'custom_nodes', NODE_DIR);

/** true, wenn etwas geschrieben wurde: ein schon laufendes ComfyUI kennt den Node erst nach einem Neustart. */
export function placeNode(comfy: string, source = SOURCE): boolean {
  const want = readFileSync(source);
  const file = join(nodePath(comfy), '__init__.py');
  if (existsSync(file) && readFileSync(file).equals(want)) return false;
  mkdirSync(nodePath(comfy), { recursive: true });
  writeFileSync(`${file}.part`, want);
  renameSync(`${file}.part`, file);
  return true;
}

/** Ablegen samt Meldung; scheitert es, läuft alles außer Covern trotzdem, darum nie werfen. */
export function placeNodeSafe(dir: string | undefined | null): void {
  try {
    if (!dir) console.log(`Covers need the Brennglas node: copy ${join(APP, 'comfy-nodes')} to ComfyUI\\custom_nodes\\${NODE_DIR}.`);
    else if (placeNode(resolve(dir))) console.log('Brennglas node for ComfyUI is up to date now. If ComfyUI is already running, restart it once.');
  } catch (e) {
    console.log(`Could not place the Brennglas node for ComfyUI (${(e as Error).message}). Covers will not work until then.`);
  }
}

// realpath: über eine Junction gestartet nennt argv den Pfad der Verknüpfung
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync.native(process.argv[1])) {
  // .env zuerst: start.bat zerlegt sie gröber und reicht Kommentare und Hochkommas in COMFY_DIR weiter
  placeNodeSafe([readEnv(join(APP, '.env'), 'COMFY_DIR'), process.env.COMFY_DIR].find((d) => d && isPortableComfy(d)));
}
