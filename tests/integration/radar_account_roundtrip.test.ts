import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveChromium } from '../helpers/browser';
import { fillText } from '../../shared/ui_text';
import text from '../../config/ui/replication-radar.json';

const root = fileURLToPath(new URL('../../', import.meta.url));
const radarPath = '/api/replication-radar';
const mePath = '/api/auth/me';
const reader = 'reader@example.test';
const other = 'other@example.test';

function latch() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

// The server, DB and policy are module singletons. Give each shipped/test profile its
// own process, working directory, signing key and storage, before loading server.ts.
async function isolatedRun(profile: 'disabled' | 'enabled') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-radar-http-'));
  try {
    await fs.cp(path.join(root, 'config'), path.join(dir, 'config'), { recursive: true });
    const radarFile = path.join(dir, 'config/replication/radar.json');
    const config = JSON.parse(await fs.readFile(radarFile, 'utf8'));
    assert.equal(config.enabled, false, 'shipped profile');
    if (profile === 'enabled') await fs.writeFile(radarFile, JSON.stringify({ ...config, enabled: true,
      concurrency: { ...config.concurrency, maxPerOwner: 1 } }));
    const browserPath = profile === 'enabled' ? resolveChromium() : undefined;
    await promisify(execFile)(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(import.meta.url), '--fixture', profile], {
      cwd: dir, timeout: 90000, env: {
        PATH: process.env.PATH, HOME: dir, NODE_ENV: 'test',
        ...(browserPath ? { WATCHDOG_TEST_CHROMIUM: browserPath } : {}),
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(os.homedir(), '.cache/ms-playwright'),
        DB_PATH: path.join(dir, 'db.sqlite'), STORE_PATH: path.join(dir, 'store'), STORE_BACKEND: 'local',
        WATCHDOG_AUTH: 'accounts', SESSION_SIGNING_KEY: randomBytes(32).toString('hex'),
        WATCHDOG_GRANTS: JSON.stringify({ [reader]: 'researcher', [other]: 'researcher' }),
        WATCHDOG_HOST: '127.0.0.1', WATCHDOG_DIAGNOSTICS_MODE: 'OFF',
      },
    }).catch(error => { throw new Error(`Fixture ${profile} failed:\n${error.stdout}\n${error.stderr}`); });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

async function roundTrip(t: TestContext, enabled: boolean) {
  assert.equal(process.env.DB_PATH, path.resolve('db.sqlite'));
  assert.equal(process.env.STORE_PATH, path.resolve('store'));
  const { configureApp } = await import('../../server');
  const { db, sqlite } = await import('../../backend/watchdog_api/db/client');
  const { RunRepository } = await import('../../backend/watchdog_api/db/repositories/runs');
  const { AcquisitionRepository } = await import('../../backend/watchdog_api/db/repositories/acquisition');
  const { AutomationRepository } = await import('../../backend/watchdog_api/db/repositories/automation');
  const { loadRadarEvidenceLink } = await import('../../backend/watchdog_api/services/radar_frozen_evidence');
  const { AdmissionRepository } = await import('../../backend/watchdog_api/db/repositories/admission');
  const { OwnerPaperRepository, FrozenFetchRepository } = await import('../../backend/watchdog_api/db/repositories/radar_inputs');
  const { LocalFileSystemStore } = await import('../../backend/watchdog_api/storage/object_store');
  // Count calls through to the original methods; no substituted responses or principals.
  const papers = t.mock.method(OwnerPaperRepository.prototype, 'allPapers');
  const frozen = t.mock.method(FrozenFetchRepository.prototype, 'forOwner');
  const blobs = t.mock.method(LocalFileSystemStore.prototype, 'get');
  const { app, identity } = await configureApp(); // never start the automation scheduler
  assert.equal(identity.mode, 'accounts');
  const accounts = new AdmissionRepository(sqlite);
  function session(email: string) {
    accounts.createPrincipal({ id: email, email, displayName: null, provenance: 'fixture', at: new Date().toISOString() });
    const now = Date.now();
    return identity.accountCodec!.sign({ pid: email, sv: 1, iat: now, exp: now + 60_000 });
  }
  const token = session(reader), otherToken = session(other);
  let vite: Awaited<ReturnType<typeof createServer>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await browser?.close();
    await vite?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    sqlite.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (url: string, value: string) => fetch(origin + url, { headers: { Cookie: 'watchdog_session=' + value } });
  assert.equal((await fetch(origin + radarPath)).status, 401);
  assert.deepEqual([papers.mock.callCount(), frozen.mock.callCount(), blobs.mock.callCount()], [0, 0, 0]);
  if (!enabled) {
    assert.equal((await request(radarPath, token)).status, 404);
    assert.deepEqual([papers.mock.callCount(), frozen.mock.callCount(), blobs.mock.callCount()], [0, 0, 0]);
    return;
  }

  const store = new LocalFileSystemStore(process.env.STORE_PATH!);
  const doi = '10.1000/radar-browser-fixture';
  const { providerId } = loadRadarEvidenceLink();
  const runId = new RunRepository(db).createRun({ runType: 'ACQUISITION', config: {}, ownerPrincipalId: reader });
  await new AcquisitionRepository(db, store).recordFetch({
    runId, sourceId: 'fixture', providerId, status: 'SUCCESS',
    payload: Buffer.from(JSON.stringify({ records: [{ cost: 1 }] })),
    provenance: { parameters: { q: doi }, result_path: 'records' },
  });
  sqlite.pragma('foreign_keys = OFF'); // Synthetic discovery receipt.
  try {
    new AutomationRepository(sqlite, store).paper(reader, {
      provider: 'arxiv', sourceId: 'fixture', title: 'Fixture paper', doi, url: 'https://example.test/fixture',
      abstract: null, authors: [], publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null,
      geography: null, receiptId: 'fixture', screening: { version: 'v', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false },
    });
  } finally { sqlite.pragma('foreign_keys = ON'); }
  const hold = latch();
  const archiveRead = latch();
  t.after(hold.release);
  const originalGet = LocalFileSystemStore.prototype.get;
  t.mock.method(LocalFileSystemStore.prototype, 'get', async function (this: InstanceType<typeof LocalFileSystemStore>, uri: string) {
    archiveRead.release();
    await hold.wait;
    return originalGet.call(this, uri);
  });
  const pending = request(radarPath, token);
  await Promise.race([archiveRead.wait, pending.then(response => assert.fail(`First read completed with HTTP ${response.status}`))]);

  // The fixture supplies the browser entry point. API requests go through configureApp.
  const entryUrl = '/radar-test-entry.js';
  const entryId = path.join(root, entryUrl.slice(1));
  const entry = `
    import { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter } from 'react-router-dom';
    import { WorkspacePreferencesProvider } from '/src/lib/workspace_preferences.tsx';
    import { UiLanguageProvider } from '/src/lib/ui_text.ts';
    import { ReplicationRadar } from '/src/pages/ReplicationRadar.tsx';
    const me = await (await fetch('/api/auth/me')).json();
    document.querySelector('#root').dataset.reader = me.principal.email;
    createRoot(document.querySelector('#root')).render(h(MemoryRouter, null, h(WorkspacePreferencesProvider, null,
      h(UiLanguageProvider, { lang: 'en' }, h(ReplicationRadar, { enabled: true })))));
  `;
  vite = await createServer({ root, configFile: false, cacheDir: path.resolve('vite-cache'), envFile: false,
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    optimizeDeps: { entries: [], include: ['react', 'react/jsx-runtime', 'react-dom/client', 'react-router-dom', 'zod'] },
    plugins: [{ name: 'radar-test-entry',
      resolveId: id => id === entryUrl ? entryId : null,
      load: id => id === entryId ? entry : null,
    }],
  });
  app.get('/radar-test.html', (_req, res) => res.type('html').send(`<div id="root"></div><script type="module" src="${entryUrl}"></script>`));
  app.use(vite.middlewares);
  browser = await chromium.launch({ executablePath: process.env.WATCHDOG_TEST_CHROMIUM });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.addCookies([{ name: 'watchdog_session', value: token, url: origin, httpOnly: true }]);
  await context.route(url => url.origin !== origin, route => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => t.diagnostic(error.message));
  page.on('response', response => {
    if (response.status() >= 400) t.diagnostic(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
  });
  const radarRequests: string[] = [];
  page.on('request', req => { if (new URL(req.url()).pathname === radarPath) radarRequests.push(req.url()); });
  const [me, busy] = await Promise.all([page.waitForResponse(origin + mePath), page.waitForResponse(origin + radarPath),
    page.goto(origin + '/radar-test.html')]);
  assert.equal(me.status(), 200);
  assert.equal(await page.locator('#root').getAttribute('data-reader'), reader);
  assert.equal(busy.status(), 429);
  assert.equal((await busy.json()).scope, 'owner');
  const header = busy.headers()['retry-after'];
  assert.match(header ?? '', /^[1-9]\d*$/);
  const seconds = Number(header);
  assert.equal(seconds, 1);
  const alert = page.getByRole('alert');
  assert.equal((await alert.innerText()).trim(), text.languages.en.error_concurrency_owner + ' ' + fillText(text, 'en', 'retry_after', { seconds }));
  assert.deepEqual(papers.mock.calls.map(call => call.arguments), [[reader]], 'the refused request never reaches the paper repository');
  const second = await request(radarPath, otherToken);
  assert.equal(second.status, 200);
  assert.deepEqual((await second.json()).candidates, [], 'a distinct account on the same address reads only its own papers');

  const retry = page.getByRole('button', { name: text.languages.en.retry_load });
  assert.equal(await retry.isEnabled(), true);
  hold.release();
  assert.equal((await pending).status, 200);
  await delay(seconds * 1000 + 100);
  assert.deepEqual(radarRequests, [origin + radarPath], 'no retry after the advertised wait');
  assert.ok(await alert.isVisible());
  const [last] = await Promise.all([page.waitForResponse(origin + radarPath), retry.press('Enter')]);
  assert.equal(last.status(), 200);
  const result = await last.json();
  assert.equal(result.candidates.length, 1);
  assert.equal(result.page.complete, true);
  assert.equal(result.page.nextAfter, null);
  await page.getByRole('status').getByText(fillText(text, 'en', 'last_page_summary', { processed: 1, total: 1 })).waitFor();
  assert.deepEqual(radarRequests, [origin + radarPath, origin + radarPath]);
  assert.deepEqual(papers.mock.calls.map(call => call.arguments), [[reader], [other], [reader]]);
}

if (process.argv[2] === '--fixture') {
  test('disposable application', t => roundTrip(t, process.argv[3] === 'enabled'));
} else {
  test('disabled Radar denies authenticated access before paper, evidence or blob reads', () => isolatedRun('disabled'));
  test('the mounted Radar shows its per-account concurrency wait and retries only on user action', () => isolatedRun('enabled'));
}
