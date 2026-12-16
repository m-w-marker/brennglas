// better-sqlite3 ist für eine Node-Version gebaut; nach einem Node-Wechsel holt dies das passende Binary (→ installer.md).
// Nur Bordmittel: läuft aus start.bat und dem Installer, auch wenn das Modul gerade nicht lädt.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));

/** In einem eigenen Prozess: ein gescheitertes Laden bliebe sonst in diesem hängen. */
export function sqliteLoads(): boolean {
  return spawnSync(process.execPath, ['-e', "new (require('better-sqlite3'))(':memory:')"], { cwd: SERVER, stdio: 'ignore' }).status === 0;
}

/** prebuild-install liegt als Abhängigkeit neben better-sqlite3; es lädt das Binary für das laufende Node. */
export function prebuildCommand(): { args: string[]; cwd: string } {
  const pkg = createRequire(`${SERVER}package.json`).resolve('better-sqlite3/package.json');
  const bin = createRequire(pkg).resolve('prebuild-install/bin.js');
  return { args: [bin, '-r', 'node'], cwd: dirname(pkg) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!sqliteLoads()) {
    console.log(`Database module does not match Node.js ${process.version} - getting the matching build ...`);
    const { args, cwd } = prebuildCommand();
    spawnSync(process.execPath, args, { cwd, stdio: 'inherit' });
    if (!sqliteLoads()) {
      console.log('Could not get it. Please run install.bat again or use Node.js 22 or 24.');
      process.exit(1);
    }
  }
}
