import { createReadStream, createWriteStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, '.build', 'sim-bundle');
const assets = path.join(root, 'assets');
const archive = path.join(assets, 'sim-bundle.tar.gz');
const chunkSize = 50 * 1024 * 1024;

await fs.mkdir(assets, { recursive: true });
await fs.rm(archive, { force: true });
await tar.c({ cwd: source, file: archive, gzip: true, portable: true }, ['.']);
const entries = (await fs.readdir(assets)).filter((name) => name.startsWith('sim-bundle.tar.gz.part'));
await Promise.all(entries.map((name) => fs.rm(path.join(assets, name), { force: true })));
const stat = await fs.stat(archive);
let partIndex = 0;
for (let offset = 0; offset < stat.size; offset += chunkSize) {
  const part = `${archive}.part${String(partIndex++).padStart(3, '0')}`;
  await pipeline(
    createReadStream(archive, { start: offset, end: Math.min(offset + chunkSize, stat.size) - 1 }),
    createWriteStream(part),
  );
}
await fs.rm(archive, { force: true });
console.log(JSON.stringify({ chunks: partIndex, bytes: stat.size, chunkSize }, null, 2));
