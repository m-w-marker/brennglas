import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import { config } from './config.ts';
import { cleanCutTemp } from './clips.ts';
import { ComfyClient } from './comfy/client.ts';
import { loadLoras, loadWorkflow, type Workflow } from './comfy/workflow.ts';
import { adoptLegacyDb, licenseAcked, openDb } from './db.ts';
import { Jobs } from './jobs.ts';
import { Loras } from './loras.ts';
import { licenseBlock, loadModels } from './models.ts';
import { registerApi } from './routes/api.ts';
import { seedFigures, seedSamples } from './samples.ts';
import { VideoJobs } from './video.ts';

const loras = loadLoras(config.modelsDir);
const workflows = new Map<string, Workflow>();
for (const f of readdirSync(config.workflowsDir).filter((n) => n.endsWith('.map.json'))) {
  const name = f.slice(0, -'.map.json'.length);
  workflows.set(name, loadWorkflow(config.workflowsDir, name, loras));
}

const models = loadModels(config.modelsDir, workflows);

const dbFile = join(config.dataDir, 'brennglas.db');
if (adoptLegacyDb(dbFile, join(config.dataDir, 'h3studio.db'))) console.log('Galerie aus h3studio.db übernommen');
// Beispiele nur beim allerersten Start: wer seine Galerie später leert, bekommt sie nicht zurück.
const firstStart = !existsSync(dbFile);
const db = openDb(dbFile);
if (firstStart) {
  try {
    console.log(`${await seedSamples(db, config.dataDir, config.samplesDir)} Beispielbilder in die Galerie gelegt`);
  } catch (e) {
    console.warn(`Beispielbilder übersprungen: ${(e as Error).message}`);
  }
}
try {
  const n = await seedFigures(db, config.dataDir, config.samplesDir);
  if (n) console.log(`${n} Beispiel-Figuren angelegt`);
} catch (e) {
  console.warn(`Beispiel-Figuren übersprungen: ${(e as Error).message}`);
}
const comfy = new ComfyClient(config.comfyUrl);
// grenze: nur der Standardordner, extra_model_paths.yaml unbeachtet – bei Bedarf dort mitlesen
const loraDir = config.comfyDir ? join(config.comfyDir, 'ComfyUI', 'models', 'loras') : null;
const loraLib = new Loras(loras, models.map((m) => m.spec), loraDir, () => comfy.listModels('loras'));
const jobs = new Jobs(db, comfy, workflows, config.dataDir, () => loraLib.refresh(workflows.values()),
  (wf) => licenseBlock(models, wf, (key) => licenseAcked(db, key)));
const videoWfs = [...workflows.values()].filter((w) => w.map.kind === 'video');
const video = videoWfs.length ? new VideoJobs(db, comfy, videoWfs, config.dataDir, () => void jobs.pushQueue()) : null;
if (video) {
  jobs.addOwnQueue(() => video.queued());
  jobs.onVideoAfter((id, source, after) => video.after(id, source, after));
}

const app = Fastify({ logger: { level: 'warn' } });
registerApi(app, { db, jobs, video, workflows, models, loras: loraLib, listFolder: (f) => comfy.listModels(f), dataDir: config.dataDir });

comfy.connect();
await app.listen({ host: config.host, port: config.port });
console.log(`Brennglas-Backend auf http://${config.host}:${config.port} · ComfyUI ${config.comfyUrl} · Workflows: ${[...workflows.keys()].join(', ')}`);

void cleanCutTemp();

const stop = async () => {
  comfy.close();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
