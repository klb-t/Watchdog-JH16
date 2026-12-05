import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express from 'express';
import { chromium } from 'playwright';
import wizard from '../../config/ui/configuration-wizard.json';
import { resolveChromium } from '../helpers/browser';

const root = fileURLToPath(new URL('../../', import.meta.url));
const owner = 'badacz@example.test';
const other = 'inne-konto@example.test';
const plansPath = '/api/settings/plans';
const pl = wizard.languages.pl;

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
  const token = session(owner);
  const otherToken = session(other);

  app.use(express.static(path.join(root, 'dist')));
  app.get('/setup', (_req, res) => res.sendFile(path.join(root, 'dist/index.html')));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { Cookie: `${SESSION_COOKIE_NAME}=${token}`, 'Content-Type': 'application/json' };

  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'pl-PL', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const signIn = (value: string) => context.addCookies([{ name: SESSION_COOKIE_NAME, value, url: origin, httpOnly: true }]);
  await signIn(token);
  await context.route(url => url.origin !== origin, route => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('response', response => {
    if (response.status() >= 400 && new URL(response.url()).pathname.startsWith('/api/')) {
      t.diagnostic(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
    }
  });
  const browserErrors: string[] = [];
  const planPosts: string[] = [];
  const exactReads: string[] = [];
  page.on('pageerror', err => browserErrors.push(err.message));
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (!pathname.startsWith(plansPath)) return;
    if (request.method() === 'POST') planPosts.push(pathname);
    if (request.method() === 'GET' && pathname.startsWith(plansPath + '/')) exactReads.push(pathname);
  });

  const planName = 'Plan kontroli obliczeń JH16';
  const archivedName = 'Starszy plan kontroli obliczeń JH16';
  const wizardPanel = page.getByTestId('configuration-wizard');
  const recent = wizardPanel.getByRole('combobox', { name: pl.recent_plans, exact: true });
  const idInput = wizardPanel.getByRole('textbox', { name: pl.full_plan_id, exact: true });
  const approval = wizardPanel.getByTestId('approve-wizard-method');
  const launchButton = wizardPanel.getByTestId('launch-research-plan');
  const step3 = wizardPanel.getByRole('button', { name: pl.step_3, exact: true });
  const recentOpen = wizardPanel.getByRole('button', { name: pl.open_plan, exact: true });
  const receipt = wizardPanel.getByTestId('research-plan-launch-receipt');

  await page.goto(origin + '/setup');
  await wizardPanel.getByRole('button', { name: pl.next_scope, exact: true }).click();
  await wizardPanel.getByLabel(pl.plan_name, { exact: true }).fill(planName);
  const refreshMemory = wizardPanel.getByLabel(pl.refresh_memory, { exact: true });
  if (await refreshMemory.count()) await refreshMemory.uncheck();
  await wizardPanel.getByLabel(pl.scan_papers, { exact: true }).uncheck();
  const [prepared] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + plansPath && r.request().method() === 'POST'),
    wizardPanel.getByTestId('prepare-research-plan').click(),
  ]);
  assert.equal(prepared.status(), 201);
  const { plan } = await prepared.json();
  assert.equal(plan.body.baseline.mode, 'fixture');
  assert.deepEqual(plan.body.jobs, []);
  await approval.check();
  assert.equal(await launchButton.isEnabled(), true);

  // Changing the selected row is inert. Opening it uses the exact route and resets review.
  await recent.selectOption(plan.id);
  assert.deepEqual(exactReads, []);
  await recentOpen.click();
  await recentOpen.waitFor();
  await page.waitForFunction(() => {
    const item = document.querySelector<HTMLInputElement>('[data-testid="approve-wizard-method"]');
    return item && !item.checked;
  });
  assert.equal(await launchButton.isDisabled(), true);
  assert.deepEqual(exactReads, [`${plansPath}/${plan.id}`]);
  await approval.check();

  await page.reload();
  await step3.click();
  await recent.selectOption(plan.id);
  assert.equal(await wizardPanel.getByText(pl.plan_missing, { exact: true }).isVisible(), true);
  await recentOpen.click();
  await wizardPanel.getByText(planName, { exact: true }).waitFor();
  assert.equal(await approval.isChecked(), false);
  assert.equal(await launchButton.isDisabled(), true);
  assert.equal(await wizardPanel.getByText(plan.id, { exact: true }).isVisible(), true);

  const repo = new SettingsRepository(sqlite, new LocalFileSystemStore(path.resolve('store')));
  const archiveDate = '2025-01-10T12:00:00.000Z';
  const archived = repo.savePlan(owner, { ...plan.body, name: archivedName, preparedAt: archiveDate });
  sqlite.prepare('UPDATE research_plans SET created_at=? WHERE id=?').run(archiveDate, archived.id);
  for (let n = 1; n <= 30; n++) repo.savePlan(owner, { ...plan.body, name: `Nowszy plan testowy ${n}` });
  // Only the harness launches a plan, explicitly, against the bundled JH16 fixture.
  const accepted = await fetch(`${origin}${plansPath}/${archived.id}/launch`, {
    method: 'POST', headers,
    body: JSON.stringify({ expectedHash: archived.hash, approvedMethodHash: plan.body.baseline.methodHash, consent: true }),
  });
  assert.equal(accepted.status, 200);
  const { launch } = await accepted.json();
  assert.ok(launch.runId);
  assert.deepEqual(launch.jobs, []);
  let runStatus: string | undefined;
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await fetch(`${origin}/api/runs/${launch.runId}`, { headers });
    assert.equal(response.status, 200);
    runStatus = (await response.json()).run.status;
    if (runStatus === 'COMPLETED' || runStatus === 'FAILED') break;
    await delay(100);
  }
  assert.equal(runStatus, 'COMPLETED');

  await page.reload();
  await step3.click();
  await recent.waitFor();
  assert.equal(await recent.getByRole('option').count(), 31);
  assert.equal(await recent.getByRole('option', { name: new RegExp(archivedName) }).count(), 0);
  await idInput.fill(`  ${archived.id}  `);
  await idInput.press('Enter');
  await wizardPanel.getByText(archivedName, { exact: true }).waitFor();
  await receipt.getByText(pl.launched, { exact: true }).waitFor();
  const resultLink = receipt.getByRole('link', { name: pl.link_results, exact: true });
  assert.equal(await resultLink.getAttribute('href'), `/runs/${launch.runId}/results`);
  assert.equal(await launchButton.isDisabled(), true);
  assert.equal(await approval.count(), 0);
  assert.equal(exactReads.at(-1), `${plansPath}/${archived.id}`);

  const reportDir = process.env.WATCHDOG_TEST_REPORT_DIR;
  if (reportDir) {
    await mkdir(reportDir, { recursive: true });
    await wizardPanel.locator('summary').filter({ hasText: pl.method_summary.split('{queries}')[0] }).click();
    await wizardPanel.getByRole('heading', { name: pl.saved_plans }).evaluate(node => node.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: path.join(reportDir, 'WatchDog-zapisany-plan-na-telefonie.png') });
  }

  const unavailable = wizardPanel.getByRole('alert').filter({ hasText: pl.plan_unavailable });
  await idInput.fill('0'.repeat(64));
  await idInput.press('Enter');
  await unavailable.waitFor();
  assert.equal(await resultLink.getAttribute('href'), `/runs/${launch.runId}/results`);

  // Hold a real response for the owner. It must not restore the plan after switching accounts.
  let markHeld!: (status: number) => void;
  const held = new Promise<number>(resolve => { markHeld = resolve; });
  let release!: () => void;
  const releaseResponse = new Promise<void>(resolve => { release = resolve; });
  const exactUrl = `${origin}${plansPath}/${archived.id}`;
  await page.route(exactUrl, async route => {
    const response = await route.fetch();
    markHeld(response.status());
    await releaseResponse;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await idInput.fill(archived.id);
    await idInput.press('Enter');
    assert.equal(await held, 200);
    await signIn(otherToken);
    await page.evaluate(() => window.dispatchEvent(new Event('watchdog-session-changed')));
    await wizardPanel.getByRole('button', { name: pl.next_scope, exact: true }).waitFor();
    await step3.click();
    await wizardPanel.getByText(pl.plans_empty, { exact: true }).waitFor();
    const delivered = page.waitForResponse(exactUrl);
    release();
    assert.equal((await delivered).status(), 200);
    assert.equal(await wizardPanel.getByText(pl.plan_missing, { exact: true }).isVisible(), true);
    assert.equal(await receipt.count(), 0);
  } finally {
    release();
  }
  await idInput.fill(archived.id);
  await idInput.press('Enter');
  await unavailable.waitFor();
  assert.equal(await receipt.count(), 0);
  assert.deepEqual(planPosts, [plansPath], 'reopening never sends a launch POST');
  assert.deepEqual(browserErrors, []);
}

if (process.argv[2] === '--fixture') {
  test('saved setup plans on the offline application', { timeout: 55_000 }, roundTrip);
} else {
  test('reopens recent and archived plans under the signed-in researcher', { timeout: 65_000 }, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'wd-setup-plan-resume-'));
    try {
      await cp(path.join(root, 'config'), path.join(dir, 'config'), { recursive: true });
      await symlink(path.join(root, 'fixtures'), path.join(dir, 'fixtures'), 'dir');
      await promisify(execFile)(process.execPath, [
        '--import', import.meta.resolve('tsx'), fileURLToPath(import.meta.url), '--fixture',
      ], {
        cwd: dir, timeout: 60_000,
        env: {
          PATH: process.env.PATH, HOME: dir, NODE_ENV: 'test',
          DB_PATH: path.join(dir, 'db.sqlite'), STORE_PATH: path.join(dir, 'store'), STORE_BACKEND: 'local',
          WATCHDOG_AUTH: 'accounts', SESSION_SIGNING_KEY: randomBytes(32).toString('hex'),
          WATCHDOG_GRANTS: JSON.stringify({ [owner]: 'researcher', [other]: 'researcher' }),
          WATCHDOG_DIAGNOSTICS_MODE: 'OFF',
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH
            ? path.resolve(process.env.PLAYWRIGHT_BROWSERS_PATH) : undefined,
          WATCHDOG_TEST_REPORT_DIR: process.env.WATCHDOG_TEST_REPORT_DIR
            ? path.resolve(process.env.WATCHDOG_TEST_REPORT_DIR) : undefined,
        },
      }).catch(error => { throw new Error(`${error.stdout}\n${error.stderr}`); });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
