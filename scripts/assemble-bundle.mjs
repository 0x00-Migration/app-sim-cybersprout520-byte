import { execFileSync } from 'node:child_process';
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

const images = {
  app: 'ghcr.io/simstudioai/simstudio:v0.9.75',
  realtime: 'ghcr.io/simstudioai/realtime:v0.9.75',
  migrations: 'ghcr.io/simstudioai/migrations:v0.9.75',
  postgres: 'pgvector/pgvector:pg17',
  redis: 'redis:7',
};

function docker(...args) {
  const output = execFileSync('docker', args, { encoding: 'utf8' });
  if (output) process.stdout.write(output);
  return output.trim();
}

await fs.rm(source, { recursive: true, force: true });
await fs.mkdir(source, { recursive: true });
await fs.mkdir(path.join(source, 'runtime', 'bin'), { recursive: true });
// Keep Debian's relative layout (lib/postgresql/17/bin next to share/postgresql/17): PostgreSQL only finds its
// share and pkglib directories relative to its own binary when the binary sits under that tail.
await fs.mkdir(path.join(source, 'postgres', 'lib', 'postgresql'), { recursive: true });
await fs.mkdir(path.join(source, 'postgres', 'share', 'postgresql'), { recursive: true });

const containers = [];
try {
  for (const [name, image] of Object.entries(images)) {
    const id = docker('create', '--platform', 'linux/amd64', image);
    containers.push({ name, id });
  }

  const byName = Object.fromEntries(containers.map(({ name, id }) => [name, id]));
  docker('cp', `${byName.app}:/app`, path.join(source, 'sim-app'));
  docker('cp', `${byName.realtime}:/app`, path.join(source, 'sim-realtime'));
  docker('cp', `${byName.migrations}:/app`, path.join(source, 'sim-migrations'));
  docker('cp', `${byName.app}:/usr/local/bin/bun`, path.join(source, 'runtime', 'bin', 'bun'));
  docker('cp', `${byName.app}:/usr/bin/node`, path.join(source, 'runtime', 'bin', 'node'));
  docker('cp', `${byName.postgres}:/usr/lib/postgresql/17`, path.join(source, 'postgres', 'lib', 'postgresql', '17'));
  docker('cp', `${byName.postgres}:/usr/share/postgresql/17`, path.join(source, 'postgres', 'share', 'postgresql', '17'));
  // share/postgresql/17/postgresql.conf.sample is a symlink to ../postgresql.conf.sample in the postgres image
  docker('cp', `${byName.postgres}:/usr/share/postgresql/postgresql.conf.sample`, path.join(source, 'postgres', 'share', 'postgresql', 'postgresql.conf.sample'));
  docker('cp', `${byName.postgres}:/lib/x86_64-linux-gnu`, path.join(source, 'runtime', 'lib'));
  docker('cp', `${byName.redis}:/usr/local/bin/redis-server`, path.join(source, 'redis', 'redis-server'));
} finally {
  for (const { id } of containers) docker('rm', id);
}

await fs.chmod(path.join(source, 'runtime', 'bin', 'bun'), 0o755);
await fs.chmod(path.join(source, 'runtime', 'bin', 'node'), 0o755);
await fs.chmod(path.join(source, 'redis', 'redis-server'), 0o755);
for (const entry of await fs.readdir(path.join(source, 'postgres', 'lib', 'postgresql', '17', 'bin'))) {
  await fs.chmod(path.join(source, 'postgres', 'lib', 'postgresql', '17', 'bin', entry), 0o755);
}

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
