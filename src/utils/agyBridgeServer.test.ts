// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: any;
}

let tmpDir: string;
let bridge: ChildProcess;
let port: number;

/** Starts the bridge on `requestedPort` with throwaway state files and a PATH that contains no AI CLI. */
function spawnBridge(requestedPort: number): ChildProcess {
  return spawn(process.execPath, [path.resolve('scripts/agy-bridge.mjs')], {
    env: {
      ...process.env,
      PATH: tmpDir,
      POOLDECK_BRIDGE_PORT: String(requestedPort),
      POOLDECK_STATE_FILE: path.join(tmpDir, 'live-state.json'),
      POOLDECK_WORKFLOWS_FILE: path.join(tmpDir, 'workflows.json'),
      POOLDECK_PROJECTS_CONFIG: path.join(tmpDir, 'projects.json'),
      POOLDECK_HOME: tmpDir,
      POOLDECK_DISABLE_LIVE_AGY: '1',
      POOLDECK_DISABLE_LOCAL_PROVIDERS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function request(method: string, rawPath: string, options: { headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers: options.headers }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

const post = (rawPath: string, body: unknown) =>
  request('POST', rawPath, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pooldeck-bridge-'));
  bridge = spawnBridge(0);
  const [banner] = await once(bridge.stdout!, 'data');
  port = Number(/127\.0\.0\.1:(\d+)/.exec(String(banner))?.[1]);
});

afterEach(async () => {
  bridge.kill();
  if (bridge.exitCode === null && bridge.signalCode === null) await once(bridge, 'exit');
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('local bridge access rules', () => {
  it('serves the PoolDeck web app, local dev servers, and local tools', async () => {
    expect(await request('GET', '/health')).toMatchObject({ status: 200, body: { ok: true, service: 'pooldeck-agy-bridge' } });
    for (const origin of ['https://pooldeck.fulcrumstudios.dev', 'http://localhost:5173']) {
      const reply = await request('GET', '/health', { headers: { origin, 'sec-fetch-site': 'cross-site' } });
      expect(reply.status).toBe(200);
      expect(reply.headers['access-control-allow-origin']).toBe(origin);
    }
    const preflight = await request('OPTIONS', '/pool-telemetry', { headers: { origin: 'https://pooldeck.fulcrumstudios.dev' } });
    expect(preflight).toMatchObject({ status: 204, headers: { 'access-control-allow-headers': 'Accept, Content-Type' } });
  });

  it('refuses other websites, whether they show up as an Origin, a rebound Host, or a plain cross-site GET', async () => {
    for (const headers of [{ origin: 'https://evil.example' }, { host: `evil.example:${port}` }, { 'sec-fetch-site': 'cross-site' }]) {
      const reply = await request('GET', '/pool-telemetry', { headers: headers as unknown as Record<string, string> });
      expect(reply.status).toBe(403);
      expect(reply.headers['access-control-allow-origin']).toBeUndefined();
      expect(reply.body).toEqual({ error: expect.stringContaining('not allowed') });
    }
  });
});

describe('local bridge request handling', () => {
  it('answers malformed requests with a clear error and stays up', async () => {
    expect((await request('GET', '//')).status).toBe(400);
    expect((await request('GET', '/nope')).status).toBe(404);
    expect(await request('POST', '/pool-telemetry', { body: 'null' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('JSON object') } });
    expect(await request('POST', '/pool-telemetry', { body: '{"a":' })).toMatchObject({ status: 400, body: { error: 'Invalid JSON request body.' } });
    expect(await request('POST', '/pool-telemetry', { body: 'x'.repeat(200 * 1024) })).toMatchObject({ status: 413 });
    expect((await request('POST', '/session-awareness/install', { body: '{}' })).status).toBe(415);
    expect(await post('/agy-chat', { prompt: '  ' })).toMatchObject({ status: 400, body: { error: 'Missing required `prompt` string.' } });
    expect((await request('GET', '/agy-usage')).status).toBe(502);
    expect((await request('GET', '/health')).status).toBe(200);
  });

  it('stores telemetry and clears depletion flags', async () => {
    const flag = { depleted: true, note: '402 prepay gate' };
    const saved = await post('/pool-telemetry', { pools: { 'google-flow': { used: 120, limit: 1000 } }, poolFlags: { 'cloud-credits': flag } });
    expect(saved).toMatchObject({ status: 200, body: { ok: true, state: { pools: { 'google-flow': { used: 120 } } } } });
    await post('/pool-telemetry/clear-flags', { poolIds: ['cloud-credits'] });
    const { body } = await request('GET', '/pool-telemetry');
    expect(body.poolFlags).toEqual({});
    expect(body.pools['google-flow'].used).toBe(120);
  });

  it('applies each policy patch once, rejects invalid ones, and steps back through snapshots', async () => {
    const patch = (key: string, toValue: unknown = 1.5) => ({ proposal: { kind: 'archetype_weight', key, toValue, reason: `raise ${key}` } });
    for (const invalid of [patch('__proto__'), patch('docs_launch_polish', 'high'), { proposal: { kind: 'toString' } }, {}]) {
      expect(await post('/meta-review/apply', invalid)).toMatchObject({ status: 400, body: { error: 'Invalid Meta Coach patch proposal.' } });
    }
    await Promise.all(['a', 'b', 'c'].map((key) => post('/meta-review/apply', patch(key))));
    const { policy, snapshots } = (await request('GET', '/meta-review')).body;
    expect(policy).toMatchObject({ version: 4, archetypeWeights: { a: 1.1, b: 1.1, c: 1.1 } });
    expect(snapshots).toHaveLength(3);

    expect((await post('/meta-review/rollback', {})).body).toMatchObject({ ok: true, policy: { version: 3 } });
    expect((await post('/meta-review/rollback', {})).body).toMatchObject({ ok: true, policy: { version: 2 } });
    expect((await post('/meta-review/rollback', { version: 9 })).status).toBe(400);
  });

  it('keeps workflow versions so a synced change can be undone', async () => {
    await post('/workflows/sync', { workflows: [{ id: 'first' }], toolRadar: [{ id: 'tool' }] });
    await post('/workflows/sync', { workflows: [{ id: 'second' }], summary: 'Swap' });
    expect((await request('GET', '/workflows')).body).toMatchObject({ workflows: [{ id: 'second' }], toolRadar: [{ id: 'tool' }] });
    expect((await post('/workflows/rollback', {})).body).toMatchObject({ ok: true, restoredSummary: 'Swap', store: { workflows: [{ id: 'first' }], snapshots: [] } });
    expect((await post('/workflows/rollback', {})).body).toMatchObject({ ok: false, store: { workflows: [{ id: 'first' }] } });
  });

  it('explains a port that is already in use', async () => {
    const second = spawnBridge(port);
    let stderr = '';
    second.stderr!.on('data', (chunk) => (stderr += chunk));
    const [code] = await once(second, 'exit');
    expect(code).toBe(1);
    expect(stderr).toContain(`Port ${port} is already in use`);
    expect(stderr).not.toContain('    at ');
  });
});
