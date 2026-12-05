import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const owner = 'plan-owner@example.test';
const other = 'other-researcher@example.test';
const viewer = 'viewer@example.test';

async function roundTrip(t: TestContext) {
  const { configureApp } = await import('../../server');
  const { sqlite } = await import('../../backend/watchdog_api/db/client');
  const { AdmissionRepository } = await import('../../backend/watchdog_api/db/repositories/admission');
  const { SettingsRepository } = await import('../../backend/watchdog_api/db/repositories/settings');
  const { LocalFileSystemStore } = await import('../../backend/watchdog_api/storage/object_store');
  const { SESSION_COOKIE_NAME } = await import('../../backend/watchdog_api/identity');
  t.after(() => sqlite.close());

  const { app, identity } = await configureApp();
  assert.equal(identity.mode, 'accounts');
  const codec = identity.accountCodec;
  assert.ok(codec);
  const accounts = new AdmissionRepository(sqlite);
  const session = (email: string) => {
    const now = Date.now();
    accounts.createPrincipal({ id: email, email, displayName: null, provenance: 'fixture', at: new Date(now).toISOString() });
    return codec.sign({ pid: email, sv: 1, iat: now, exp: now + 60_000 });
  };
  const ownerSession = session(owner);
  const otherSession = session(other);
  const viewerSession = session(viewer);

  const repo = new SettingsRepository(sqlite, new LocalFileSystemStore(path.resolve('store')));
  const planBody = { version: 'research-plan-1', name: 'Archived test plan', jobs: [] };
  const saved = repo.savePlan(owner, planBody);
  const createdAt = '2026-01-01T12:00:00.000Z';
  sqlite.prepare('UPDATE research_plans SET created_at=? WHERE id=?').run(createdAt, saved.id);
  // Persist an existing receipt with the production fields without executing any of its work.
  const launch = {
    runId: randomUUID(), extensionRunIds: [randomUUID()], trendsRunIds: [randomUUID()],
    jobs: [randomUUID()], scheduleId: randomUUID(), launchedAt: '2026-01-01T12:01:00.000Z',
  };
  repo.launchPlan(owner, saved.id, saved.hash, () => launch);
  for (let i = 0; i < 30; i++) {
    repo.savePlan(owner, { ...planBody, name: `Newer test plan ${i + 1}` });
  }

  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/settings/plans`;
  const get = (suffix: string, token?: string) => fetch(base + suffix, {
    headers: token ? { Cookie: `${SESSION_COOKIE_NAME}=${token}` } : {},
  });

  const list = await get('', ownerSession);
  assert.equal(list.status, 200);
  const { plans } = await list.json();
  assert.equal(plans.length, 30);
  assert.ok(plans.every((plan: { id: string }) => plan.id !== saved.id));

  const suffix = `/${saved.id}`;
  const exact = await get(suffix, ownerSession);
  assert.equal(exact.status, 200);
  assert.equal(exact.headers.get('cache-control'), 'no-store');
  assert.match(saved.id, /^[0-9a-f]{64}$/);
  assert.match(saved.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(await exact.json(), { plan: { id: saved.id, hash: saved.hash, body: planBody, createdAt, launch } });

  const otherList = await get('', otherSession);
  assert.equal(otherList.status, 200);
  assert.deepEqual(await otherList.json(), { plans: [] });
  const missing = await get(`/${'0'.repeat(64)}`, ownerSession);
  const foreign = await get(suffix, otherSession);
  const prefix = await get(`/${saved.id.slice(0, 12)}`, ownerSession);
  const notFound = { error: 'automation_error', message: 'Plan not found' };
  for (const response of [missing, foreign, prefix]) {
    assert.equal(response.status, 404);
    const { trace_id: _requestTrace, ...body } = await response.json();
    assert.deepEqual(body, notFound);
  }
  assert.equal((await get(suffix)).status, 401);
  assert.equal((await get('', viewerSession)).status, 403);
  assert.equal((await get(suffix, viewerSession)).status, 403);
}

if (process.argv[2] === '--fixture') {
  test('saved plan read on the mounted application', roundTrip);
} else {
  test('reads a saved plan outside the bounded list by its exact ID for the owner', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'wd-saved-plan-read-'));
    try {
      await cp(path.join(root, 'config'), path.join(dir, 'config'), { recursive: true });
      // Server policy, storage and SQLite are initialised on import.
      await promisify(execFile)(process.execPath, [
        '--import', import.meta.resolve('tsx'), fileURLToPath(import.meta.url), '--fixture',
      ], {
        cwd: dir,
        timeout: 60_000,
        env: {
          PATH: process.env.PATH, HOME: dir, NODE_ENV: 'test',
          DB_PATH: path.join(dir, 'db.sqlite'), STORE_PATH: path.join(dir, 'store'), STORE_BACKEND: 'local',
          WATCHDOG_AUTH: 'accounts', SESSION_SIGNING_KEY: randomBytes(32).toString('hex'),
          WATCHDOG_GRANTS: JSON.stringify({ [owner]: 'researcher', [other]: 'researcher', [viewer]: 'viewer' }),
          WATCHDOG_DIAGNOSTICS_MODE: 'OFF',
        },
      }).catch(error => { throw new Error(`${error.stdout}\n${error.stderr}`); });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
