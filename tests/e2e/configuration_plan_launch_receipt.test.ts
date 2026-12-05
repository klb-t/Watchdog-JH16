import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { chromium, type Browser } from 'playwright';
import { PrincipalRepository } from '../../backend/watchdog_api/db/repositories/principals';
import { SessionCodec } from '../../backend/watchdog_api/identity';
import { principalIdFor, SESSION_COOKIE_NAME } from '../../backend/watchdog_api/identity/oidc';
import wizardText from '../../config/ui/configuration-wizard.json';
import type { PersonalSettings, SettingsRecord } from '../../shared/settings';
import { resolveChromium } from '../helpers/browser';
import { freePort, waitForServer } from '../helpers/server';

type SettingsWrite = { value: PersonalSettings; expectedHash: string };

test('accepted offline plan keeps its run links and settings-only recovery after reopening', { timeout: 60_000 }, async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const root = mkdtempSync(path.join(tmpdir(), 'wd-plan-launch-receipt-'));
  const dbPath = path.join(root, 'db.sqlite');
  const signingKey = randomBytes(32).toString('hex');
  const sub = 'plan-launch-fixture';
  const email = 'plan-launch@example.test';
  const principalId = principalIdFor(sub);
  const session = new SessionCodec(signingKey).sign({ sub, email, role: 'developer', exp: Date.now() + 60 * 60 * 1000 });
  const server = spawn(process.execPath, ['dist/server.cjs'], {
    stdio: 'pipe',
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      PORT: String(port),
      WATCHDOG_HOST: '127.0.0.1',
      DB_PATH: dbPath,
      STORE_PATH: path.join(root, 'store'),
      WATCHDOG_ALLOW_EPHEMERAL_STORAGE: 'true',
      WATCHDOG_DIAGNOSTICS_MODE: 'OFF',
      GOOGLE_OAUTH_CLIENT_ID: 'browser-test.apps.googleusercontent.com',
      SESSION_SIGNING_KEY: signingKey,
      WATCHDOG_GRANTS: JSON.stringify({ [email]: 'developer' }),
    },
  });
  const request = (pathname: string, body?: SettingsWrite) => fetch(base + pathname, {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${session}`, 'Content-Type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  const readSettings = async (): Promise<SettingsRecord> => {
    const response = await request('/api/settings');
    assert.equal(response.status, 200);
    return (await response.json()).settings;
  };
  let releaseFirstWrite!: () => void;
  const firstWriteMayProceed = new Promise<void>(resolve => { releaseFirstWrite = resolve; });
  let browser: Browser | undefined;
  try {
    await waitForServer(server, base, '/api/auth/config', 15_000);
    const db = new Database(dbPath);
    try {
      const repo = new PrincipalRepository(db);
      repo.recordIdentity({ id: principalId, email, displayName: null, at: new Date().toISOString() });
      repo.syncRoles(principalId, ['developer']);
    } finally { db.close(); }
    browser = await chromium.launch({ executablePath: resolveChromium() });
    const context = await browser.newContext({ locale: 'pl-PL', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await context.addCookies([{ name: SESSION_COOKIE_NAME, value: session, url: base, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const settingsCalls: Array<{ method: string; body: SettingsWrite | null }> = [];
    const planPosts: string[] = [];
    page.on('request', req => {
      const pathname = new URL(req.url()).pathname;
      if (pathname === '/api/settings') settingsCalls.push({ method: req.method(), body: req.postDataJSON() });
      if (pathname.startsWith('/api/settings/plans') && req.method() === 'POST') planPosts.push(pathname);
    });
    let firstWrite = true;
    await page.route(`${base}/api/settings`, async route => {
      const req = route.request();
      if (firstWrite && req.method() === 'POST' && req.postDataJSON().value.onboardingComplete) {
        firstWrite = false;
        await firstWriteMayProceed;
      }
      await route.fallback();
    });

    await page.goto(`${base}/setup`);
    await page.getByRole('button', { name: 'Dalej: zakres badań', exact: true }).click();
    await page.getByLabel('Nazwa planu', { exact: true }).fill('Próba offline JH16');
    await page.getByLabel('Zasil kartoteki:', { exact: false }).uncheck();
    await page.getByLabel('Przejrzyj arXiv i Europe PMC', { exact: false }).uncheck();
    const prepared = page.waitForResponse(res => res.url() === `${base}/api/settings/plans` && res.request().method() === 'POST');
    await page.getByTestId('prepare-research-plan').click();
    const { plan } = await (await prepared).json();
    await page.getByTestId('approve-wizard-method').check();

    const launchButton = page.getByTestId('launch-research-plan');
    const accepted = page.waitForResponse(res => new URL(res.url()).pathname.endsWith('/launch') && res.request().method() === 'POST');
    await launchButton.click();
    const launchResponse = await accepted;
    assert.equal(launchResponse.status(), 200);
    const { launch } = await launchResponse.json();
    assert.ok(launch.runId);
    assert.deepEqual(launch.jobs, []);
    const receipt = page.getByTestId('research-plan-launch-receipt');
    const confirmed = receipt.getByRole('status').filter({ hasText: 'Plan uruchomiony.' });
    await confirmed.waitFor();
    assert.equal(await launchButton.isDisabled(), true);
    const links = () => receipt.getByRole('link').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
    const runLinks = [`/runs/${launch.runId}/results`, '/automation', '/memory'];
    assert.deepEqual(await links(), runLinks);

    // Another settings save under the same signed-in account makes the pending write stale.
    const before = await readSettings();
    assert.equal(before.value.onboardingComplete, false);
    assert.equal(before.value.density, 'comfortable');
    const concurrent = await request('/api/settings', { value: { ...before.value, density: 'compact' }, expectedHash: before.hash });
    assert.equal(concurrent.status, 200);
    const changed: SettingsRecord = (await concurrent.json()).settings;
    assert.notEqual(changed.hash, before.hash);
    const refused = page.waitForResponse(res => res.url() === `${base}/api/settings` && res.request().method() === 'POST');
    releaseFirstWrite();
    const refusal = await refused;
    assert.equal(refusal.status(), 409);
    assert.deepEqual(refusal.request().postDataJSON(), { value: { ...before.value, onboardingComplete: true }, expectedHash: before.hash });
    const warning = receipt.getByRole('alert').filter({ hasText: 'Nie udało się zapisać ustawienia zakończenia konfiguracji.' });
    await warning.waitFor();
    assert.match(await warning.innerText(), /Ustawienia zmieniły się podczas zapisu\./);
    assert.equal(await confirmed.isVisible(), true);
    assert.deepEqual(await links(), runLinks);
    assert.equal(await launchButton.isDisabled(), true);
    assert.deepEqual(await readSettings(), changed);

    const pl = wizardText.languages.pl;
    const reopen = async () => {
      await page.reload();
      await page.getByRole('button', { name: pl.step_3, exact: true }).click();
      await page.getByRole('combobox', { name: pl.recent_plans, exact: true }).selectOption(plan.id);
      await page.getByRole('button', { name: pl.open_plan, exact: true }).click();
      await confirmed.waitFor();
      assert.deepEqual(await links(), runLinks);
      assert.equal(await launchButton.isDisabled(), true);
    };
    const beforeReopen = settingsCalls.length;
    await reopen();
    assert.deepEqual(settingsCalls.slice(beforeReopen).filter(call => call.method === 'POST'), []);
    assert.deepEqual(await readSettings(), changed);
    const retry = receipt.getByRole('button', { name: pl.onboarding_save_retry, exact: true });
    await retry.waitFor();

    const reportDir = process.env.WATCHDOG_TEST_REPORT_DIR;
    if (reportDir) {
      mkdirSync(reportDir, { recursive: true });
      await receipt.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: path.join(reportDir, 'watchdog-plan-ponow-zapis.png') });
    }

    const beforeRetry = settingsCalls.length;
    const saved = page.waitForResponse(res => res.url() === `${base}/api/settings` && res.request().method() === 'POST');
    await retry.click();
    assert.equal((await saved).status(), 200);
    await retry.waitFor({ state: 'hidden' });
    const retryCalls = settingsCalls.slice(beforeRetry);
    assert.equal(retryCalls[0]?.method, 'GET', 'read latest settings before trying another write');
    const expectedValue = { ...changed.value, onboardingComplete: true };
    assert.deepEqual(retryCalls.filter(call => call.method === 'POST').map(call => call.body),
      [{ value: expectedValue, expectedHash: changed.hash }]);
    assert.deepEqual((await readSettings()).value, expectedValue);
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/auth/me')).json()).principal.id), principalId);
    assert.equal(await confirmed.isVisible(), true);
    await reopen();
    assert.equal(await retry.count(), 0);
    assert.deepEqual(planPosts, ['/api/settings/plans', new URL(launchResponse.url()).pathname], 'one preparation and one launch');
    assert.deepEqual(pageErrors, []);

    let runStatus: string | undefined;
    for (let attempt = 0; attempt < 60; attempt++) {
      const response = await request(`/api/runs/${launch.runId}`);
      assert.equal(response.status, 200);
      runStatus = (await response.json()).run.status;
      if (runStatus === 'COMPLETED' || runStatus === 'FAILED') break;
      await delay(100);
    }
    assert.equal(runStatus, 'COMPLETED');
    if (reportDir) {
      await receipt.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: path.join(reportDir, 'watchdog-plan-zapisany.png') });
    }
  } finally {
    releaseFirstWrite();
    try { await browser?.close(); } finally {
      if (server.exitCode === null && server.signalCode === null) {
        const exited = once(server, 'exit');
        server.kill();
        await exited;
      }
      rmSync(root, { recursive: true, force: true });
    }
  }
});
