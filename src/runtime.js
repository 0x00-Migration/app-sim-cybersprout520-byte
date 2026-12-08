import { promises as fs } from 'node:fs';
import path from 'node:path';
import { bundleDir, dataDir, ensureSecrets, extractBundle } from './assets.js';
import { stopServices, startServices } from './services.js';

const basePort = 3400 + (process.pid % 1000);
const ports = {
  postgres: basePort,
  redis: basePort + 1,
  mock: basePort + 2,
  realtime: basePort + 3,
  app: basePort + 4,
};

let state = null;
let stopping = false;

export async function startRuntime() {
  if (stopping) throw new Error('Runtime is shutting down');
  await fs.mkdir(dataDir, { recursive: true });
  await extractBundle();
  const secrets = await ensureSecrets();
  state = await startServices(bundleDir, dataDir, secrets, ports);
  return { ...ports, bundleDir, dataDir };
}

export async function stopRuntime() {
  if (stopping) return;
  stopping = true;
  await stopServices(state);
  state = null;
}
