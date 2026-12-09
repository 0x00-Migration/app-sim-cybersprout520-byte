import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { run, spawnLogged, stopChild, waitForExit, waitForHttp, waitForPort } from './process.js';

function libraryPath(bundleDir, ...dirs) {
  return [path.join(bundleDir, ...dirs), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
}

async function startPostgres(bundleDir, dataDir, port) {
  const root = path.join(bundleDir, 'postgres');
  const bin = path.join(root, 'lib', 'postgresql', '17', 'bin');
  const pgData = path.join(dataDir, 'postgres-data');
  const socketDir = path.join(dataDir, 'postgres-socket');
  await fs.mkdir(socketDir, { recursive: true });
  const env = { ...process.env, LD_LIBRARY_PATH: libraryPath(bundleDir, 'runtime', 'lib') };
  if (!await fs.access(path.join(pgData, 'PG_VERSION')).then(() => true, () => false)) {
    await run(path.join(bin, 'initdb'), ['-D', pgData, '-L', path.join(root, 'share', 'postgresql', '17'), '--auth=trust', '--username=postgres'], { env });
  }
  await run(path.join(bin, 'pg_ctl'), [
    '-D', pgData,
    '-l', path.join(dataDir, 'postgres.log'),
    '-o', `-p ${port} -h 127.0.0.1 -k ${socketDir}`,
    '-w', '-t', '30', 'start',
  ], { env });
  await waitForPort(port);
  return { root, bin, data: pgData, env };
}

async function startRedis(bundleDir, dataDir, port) {
  const root = path.join(bundleDir, 'redis');
  const redisData = path.join(dataDir, 'redis-data');
  await fs.mkdir(redisData, { recursive: true });
  const child = spawnLogged(path.join(root, 'redis-server'), [
    '--bind', '127.0.0.1', '--port', String(port), '--dir', redisData,
    '--save', '', '--appendonly', 'no',
  ], { env: { ...process.env, LD_LIBRARY_PATH: libraryPath(bundleDir, 'runtime', 'lib') } });
  await waitForPort(port);
  return child;
}

function startMockModel(port) {
  return Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/models')) {
        return Response.json({ object: 'list', data: [{ id: 'local-mock', object: 'model', created: 0, owned_by: 'dopame' }] });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        return Response.json({
          id: 'chatcmpl-dopame-local',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'local-mock',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Local deterministic agent response.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  });
}

function appEnvironment(bundleDir, secrets, ports) {
  const databaseUrl = `postgresql://postgres@127.0.0.1:${ports.postgres}/simstudio`;
  return {
    ...process.env,
    PATH: [path.join(bundleDir, 'runtime', 'bin'), process.env.PATH].filter(Boolean).join(path.delimiter),
    LD_LIBRARY_PATH: libraryPath(bundleDir, 'runtime', 'lib'),
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    VERCEL_TELEMETRY_DISABLED: '1',
    NEXT_MANUAL_SIG_HANDLE: 'true',
    DATABASE_URL: databaseUrl,
    MIGRATION_DATABASE_URL: databaseUrl,
    REDIS_URL: `redis://127.0.0.1:${ports.redis}`,
    BETTER_AUTH_URL: 'http://acde.local',
    NEXT_PUBLIC_APP_URL: 'http://acde.local',
    TRUSTED_ORIGINS: 'http://acde.local',
    ALLOWED_ORIGINS: 'http://acde.local',
    BETTER_AUTH_SECRET: secrets.authSecret,
    ENCRYPTION_KEY: secrets.encryptionKey,
    INTERNAL_API_SECRET: secrets.internalApiSecret,
    API_ENCRYPTION_KEY: secrets.apiEncryptionKey,
    CRON_SECRET: secrets.cronSecret,
    ENCRYPT_ACCOUNT_TOKENS: 'true',
    REGISTRATION_MODE: 'open',
    STORAGE_PROVIDER: 'local',
    SOCKET_SERVER_URL: `http://127.0.0.1:${ports.realtime}`,
    VLLM_BASE_URL: `http://127.0.0.1:${ports.mock}/v1`,
    VLLM_API_KEY: 'local',
    PORT: String(ports.app),
    HOSTNAME: '127.0.0.1',
  };
}

export async function startServices(bundleDir, dataDir, secrets, ports) {
  const postgres = await startPostgres(bundleDir, dataDir, ports.postgres);
  const psql = path.join(postgres.bin, 'psql');
  const exists = execFileSync(psql, [
    '-h', '127.0.0.1', '-p', String(ports.postgres), '-U', 'postgres', '-tAc',
    "SELECT 1 FROM pg_database WHERE datname = 'simstudio'",
  ], { encoding: 'utf8', env: postgres.env }).trim();
  if (!exists) {
    execFileSync(path.join(postgres.bin, 'createdb'), [
      '-h', '127.0.0.1', '-p', String(ports.postgres), '-U', 'postgres', 'simstudio',
    ], { stdio: 'inherit', env: postgres.env });
  }
  const redis = await startRedis(bundleDir, dataDir, ports.redis);
  const mock = startMockModel(ports.mock);
  const env = appEnvironment(bundleDir, secrets, ports);
  const bun = path.join(bundleDir, 'runtime', 'bin', 'bun');
  await run(bun, ['./scripts/migrate.ts'], { cwd: path.join(bundleDir, 'sim-migrations', 'packages', 'db'), env });
  const realtime = spawnLogged(bun, ['apps/realtime/src/bootstrap.ts'], {
    cwd: path.join(bundleDir, 'sim-realtime'),
    env: { ...env, PORT: String(ports.realtime), HOSTNAME: '127.0.0.1', SIM_DB_ROLE: 'realtime' },
  });
  await waitForHttp(`http://127.0.0.1:${ports.realtime}/health`);
  const app = spawnLogged(bun, ['apps/sim/bootstrap.js'], {
    cwd: path.join(bundleDir, 'sim-app'),
    env,
  });
  await waitForHttp(`http://127.0.0.1:${ports.app}/api/health`);
  return { postgres, redis, mock, realtime, app };
}

export async function stopServices(state) {
  if (!state) return;
  if (state.mock) state.mock.stop(true);
  for (const child of [state.app, state.realtime, state.redis]) stopChild(child);
  for (const child of [state.app, state.realtime, state.redis]) await waitForExit(child);
  if (state.postgres?.bin && state.postgres?.data) {
    await run(path.join(state.postgres.bin, 'pg_ctl'), ['-D', state.postgres.data, '-m', 'fast', '-w', 'stop'], {
      env: state.postgres.env,
    }).catch(() => {});
  }
}
