import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright';
import profile from '../../config/assistant.json';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import { SettingsSchema, type SettingsRecord } from '../../shared/settings';

const first = 'synthetic-ola';
const second = 'synthetic-jan';
const settings = '/api/settings';
const defaults = SettingsSchema.parse(profile.defaults);
const original = { ...defaults, mode: 'standard' as const };
const compact = { ...original, density: 'compact' as const };
const other = { ...defaults, mode: 'expert' as const };
const saved = '2026-12-03T00:00:00.000Z';
const record = (value: SettingsRecord['value'], updatedAt: string | null = null): SettingsRecord => ({
  value, hash: canonicalHash(value), updatedAt,
});
const initial = record(original);
const accepted = record(compact, saved);
const otherAccount = record(other);
const changed = 'Ustawienia zapisane.';
const readError = 'Nie udało się odświeżyć widoku ustawień.';
const saveError = 'Nie udało się zapisać ustawień.';
const retry = 'Ponów odczyt ustawień';
type SettingsRequest = { account: string; method: string; body?: unknown };

const entry = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { BrowserRouter } from 'react-router-dom';
  import { AccessProvider, useAccess } from './src/lib/access';
  import { UiLanguageProvider } from './src/lib/ui_text';
  import { WorkspacePreferencesProvider } from './src/lib/workspace_preferences';
  import { ConfigurationWizard } from './src/components/ConfigurationWizard';

  const notifications = window.settingsNotifications = [];
  function SetupFixture() {
    const { principalId } = useAccess();
    React.useEffect(() => {
      const notify = () => notifications.push(principalId);
      window.addEventListener('watchdog-settings-changed', notify);
      return () => window.removeEventListener('watchdog-settings-changed', notify);
    }, [principalId]);
    return <main className="p-4 max-w-3xl mx-auto">
      <p data-testid="account">{principalId}</p>
      <ConfigurationWizard />
    </main>;
  }
  createRoot(document.getElementById('root')).render(<BrowserRouter>
    <AccessProvider><WorkspacePreferencesProvider>
      <UiLanguageProvider lang="pl"><SetupFixture /></UiLanguageProvider>
    </WorkspacePreferencesProvider></AccessProvider>
  </BrowserRouter>);
`;

const view = (settings: SettingsRecord, reservedOrEstimatedUsd = 0) => ({
  settings, profile, providers: { providers: [{ id: 'openrouter', label: 'Dostawca testowy' }] },
  budget: { reservedOrEstimatedUsd }, credentials: [], routes: [], catalog: null,
});
const json = (res: ServerResponse, body: unknown, status = 200) =>
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

function heldReply() {
  let arrive!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { arrive = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  return { started, release, wait: () => { arrive(); return held; } };
}

async function settleResponse(page: Page, method: string, release: () => void) {
  const response = page.waitForResponse(r => new URL(r.url()).pathname === settings && r.request().method() === method);
  release();
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function reportCss() {
  const { compile } = await import('@tailwindcss/node');
  const { Scanner } = await import('@tailwindcss/oxide');
  const css = await readFile('src/index.css', 'utf8');
  const compiler = await compile(css, { base: join(process.cwd(), 'src'), onDependency() {} });
  const component = await readFile('src/components/ConfigurationWizard.tsx', 'utf8');
  const client = await readFile('src/lib/automation_client.ts', 'utf8');
  const scanner = new Scanner({ sources: [] });
  return compiler.build(scanner.scanFiles([{ content: [entry, component, client].join('\n'), extension: 'tsx' }]));
}

test('mounted configuration wizard keeps accepted settings and scopes late feedback to the account', { timeout: 45_000 }, async t => {
  const reportDir = process.env.WATCHDOG_TEST_REPORT_DIR;
  const bundle = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, jsx: 'automatic', write: false,
  });
  const css = reportDir ? await reportCss() : '';
  if (reportDir) await mkdir(reportDir, { recursive: true });

  const requests: SettingsRequest[] = [];
  const unexpected: string[] = [];
  let respond: (req: SettingsRequest, res: ServerResponse) => unknown | Promise<unknown>;
  const server = createServer(async (req, res) => {
    const { url, method = 'GET' } = req;
    const account = req.headers.cookie?.match(/(?:^|; )test-account=([^;]+)/)?.[1] ?? first;
    res.setHeader('Cache-Control', 'no-store');
    if (url === '/setup') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><html lang="pl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/wizard.css"><div id="root"></div><script src="/wizard.js" defer></script></html>',
    );
    if (url === '/wizard.js') return res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(bundle.outputFiles[0].contents);
    if (url === '/wizard.css') return res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    if (url === '/api/auth/config' && method === 'GET') return json(res, { mode: 'accounts' });
    if (url === '/api/auth/me' && method === 'GET') return json(res, { principal: { id: account, roles: [] }, capabilities: [] });
    if (url !== settings || !['GET', 'POST'].includes(method)) {
      unexpected.push(method + ' ' + url);
      return json(res, { error: 'Unexpected local request' }, 404);
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const incoming = { account, method, ...(method === 'POST' ? { body: JSON.parse(Buffer.concat(chunks).toString()) } : {}) };
    requests.push(incoming);
    await respond(incoming, res);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:' + addr.port;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const expectedPost = { account: first, method: 'POST', body: { value: compact, expectedHash: initial.hash } };
  const get = (account = first) => ({ account, method: 'GET' });
  const offLoopback: string[] = [];
  async function openFixture(subtest: TestContext) {
    requests.length = 0;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    subtest.after(() => page.close());
    page.setDefaultTimeout(7_500);
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/*', route => {
      const url = route.request().url();
      if (new URL(url).origin === origin) return route.continue();
      offLoopback.push(url);
      return route.abort();
    });
    await page.goto(origin + '/setup');
    try {
      await page.getByTestId('settings-save').waitFor();
    } catch (error) {
      throw new Error(JSON.stringify({ pageErrors, requests, unexpected, body: await page.locator('body').innerText() }), { cause: error });
    }
    assert.equal(await page.getByTestId('account').textContent(), first);
    await page.getByLabel('Gęstość interfejsu', { exact: true }).selectOption('compact');
    return page;
  }
  async function switchToOther(page: Page) {
    await page.evaluate(account => {
      document.cookie = 'test-account=' + account + '; Path=/';
      window.dispatchEvent(new Event('watchdog-session-changed'));
    }, second);
    await page.getByText(second, { exact: true }).waitFor();
    await page.locator('[data-testid="interface-mode"] option[value="expert"]:checked').waitFor({ state: 'attached' });
    assert.equal(await page.getByTestId('interface-mode').inputValue(), 'expert');
    assert.equal(await page.getByLabel('Gęstość interfejsu', { exact: true }).inputValue(), 'comfortable');
  }
  const notifications = (page: Page) => page.evaluate(() =>
    (window as Window & { settingsNotifications?: string[] }).settingsNotifications,
  );

  await t.test('accepted response survives a failed read and one GET-only retry', async sub => {
    const followup = heldReply();
    let reads = 0;
    respond = async (req, res) => {
      if (req.method === 'POST') return json(res, { settings: accepted });
      if (++reads === 1) return json(res, view(initial));
      if (reads === 2) {
        await followup.wait();
        return json(res, { error: 'synthetic_read_outage' }, 503);
      }
      return json(res, view(accepted, 0.125));
    };
    const page = await openFixture(sub);
    await page.getByTestId('settings-save').click();
    await followup.started;
    await page.getByText(changed, { exact: true }).waitFor();
    assert.equal(await page.getByRole('status').locator('code').textContent(), accepted.hash);
    assert.equal(await page.getByLabel('Gęstość interfejsu', { exact: true }).inputValue(), 'compact');
    await settleResponse(page, 'GET', followup.release);
    await page.getByRole('alert').filter({ hasText: readError }).waitFor();
    assert.equal(await page.getByRole('status').locator('code').textContent(), accepted.hash);
    assert.deepEqual(requests, [get(), expectedPost, get()]);
    if (reportDir) {
      await page.getByRole('status').evaluate(element => element.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: join(reportDir, '01-zapis-podczas-awarii.png') });
    }

    await page.getByRole('button', { name: retry }).click();
    await page.getByText(/0\.125000 USD/).waitFor();
    await page.getByRole('alert').waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('status').locator('code').textContent(), accepted.hash);
    assert.deepEqual(requests, [get(), expectedPost, get(), get()]);
    assert.deepEqual(await notifications(page), [first]);
    if (reportDir) {
      await page.getByRole('status').evaluate(element => element.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: join(reportDir, '02-odczyt-przywrocony.png') });
    }
  });

  await t.test('write refusal has separate feedback and triggers no follow-up read', async sub => {
    respond = (req, res) => req.method === 'POST'
      ? json(res, { error: 'automation_error', message: 'Settings changed; reload before saving' }, 409)
      : json(res, view(initial));
    const page = await openFixture(sub);
    await page.getByTestId('settings-save').click();
    await page.getByRole('alert').filter({ hasText: saveError }).waitFor();
    assert.equal(await page.getByText(changed, { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: retry }).count(), 0);
    assert.deepEqual(requests, [get(), expectedPost]);
    assert.deepEqual(await notifications(page), []);
  });

  for (const late of ['GET', 'POST']) {
    await t.test('account switch ignores a late settings ' + late, async sub => {
      const reply = heldReply();
      let posted = false;
      respond = async (req, res) => {
        if (req.account === second) return json(res, view(otherAccount));
        if (req.method === 'POST') {
          posted = true;
          if (late === 'POST') await reply.wait();
          return json(res, { settings: accepted });
        }
        if (posted && late === 'GET') await reply.wait();
        return json(res, view(posted ? accepted : initial));
      };
      const page = await openFixture(sub);
      await page.getByTestId('settings-save').click();
      await reply.started;
      if (late === 'GET') await page.getByText(changed, { exact: true }).waitFor();
      await switchToOther(page);
      assert.equal(await page.getByText(changed, { exact: true }).count(), 0);
      assert.equal(await page.getByText(accepted.hash, { exact: true }).count(), 0);
      await settleResponse(page, late, reply.release);
      assert.equal(await page.getByTestId('interface-mode').inputValue(), 'expert');
      assert.equal(await page.getByText(changed, { exact: true }).count(), 0);
      assert.equal(await page.getByText(accepted.hash, { exact: true }).count(), 0);
      assert.equal(await page.getByRole('alert').count(), 0);
      assert.deepEqual(await notifications(page), late === 'GET' ? [first] : []);
      assert.deepEqual(requests, late === 'GET' ? [get(), expectedPost, get(), get(second)] : [get(), expectedPost, get(second)]);
    });
  }
  assert.deepEqual(unexpected, []);
  assert.deepEqual(offLoopback, []);
});
