import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import ui from '../../config/ui/geometry-layers.json';
import workbenchUi from '../../config/ui/workbench-shared.json';
import type { GeometryLayerRecord } from '../../shared/geography';
import { fillText } from '../../shared/ui_text';
import { resolveChromium } from '../helpers/browser';
import { freePort, waitForServer } from '../helpers/server';

const listPath = '/api/workbench/geometry-layers';
const approvalPath = new RegExp(`^${listPath}/[^/]+/approve$`);
const labels = ui.languages.pl;

test('the workbench retains the accepted boundary version when its follow-up read fails', { timeout: 60_000 }, async t => {
  const storage = mkdtempSync(join(tmpdir(), 'wd-geometry-approval-'));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['dist/server.cjs'], { env: {
    PATH: process.env.PATH, NODE_ENV: 'production', PORT: String(port), WATCHDOG_HOST: '127.0.0.1',
    WATCHDOG_ALLOW_OPEN_INSTANCE: 'true', WATCHDOG_ALLOW_EPHEMERAL_STORAGE: 'true', WATCHDOG_DIAGNOSTICS_MODE: 'OFF',
    DB_PATH: join(storage, 'test.sqlite'), STORE_PATH: join(storage, 'blobs'),
  }, stdio: 'pipe' });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill('SIGTERM');
      await exited;
    }
    rmSync(storage, { recursive: true, force: true });
  });
  await waitForServer(server, origin, '/api/auth/config', 25_000);

  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());
  const page = await browser.newPage({
    locale: 'pl-PL', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  });
  page.setDefaultTimeout(7500);
  const posts: { path: string; body: unknown }[] = [];
  const unexpected: string[] = [];
  const pageErrors: Error[] = [];
  let releaseRead!: () => void;
  const holdRead = new Promise<void>(resolve => { releaseRead = resolve; });
  let postApprovalReads = 0;
  page.on('pageerror', error => pageErrors.push(error));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.origin === origin) {
      if (method === 'GET') {
        if (url.pathname === listPath && posts.length && ++postApprovalReads === 1) {
          await holdRead;
          return route.fulfill({ status: 503, json: { message: 'Chwilowa przerwa w odczycie listy.' } });
        }
        return route.continue();
      }
      if (method === 'POST' && approvalPath.test(url.pathname)) {
        posts.push({ path: url.pathname, body: request.postDataJSON() });
        return route.continue();
      }
      if (method === 'POST' && url.pathname === listPath) return route.continue();
      if (method === 'POST' && url.pathname === '/api/client-errors') return route.fulfill({ status: 204 });
    }
    unexpected.push(`${method} ${request.url()}`);
    return route.abort();
  });

  await page.goto(`${origin}/workbench`);
  await page.getByText(labels.summary, { exact: true }).click();
  const importedResponse = page.waitForResponse(response => response.url() === origin + listPath && response.request().method() === 'POST');
  await page.getByRole('button', { name: labels.import_world, exact: true }).click();
  const imported = await importedResponse;
  assert.equal(imported.status(), 201);
  const { record: proposal }: { record: GeometryLayerRecord } = await imported.json();
  assert.equal(proposal.approvalState, 'PROPOSED');
  assert.equal(proposal.ownerId, 'local-user');
  assert.equal(proposal.document.source.publisher, 'Natural Earth');
  assert.ok(proposal.document.features.length > 0);

  const picker = page.getByRole('combobox', { name: labels.review_version });
  const review = page.getByRole('region', { name: labels.boundary_review });
  const check = review.getByRole('checkbox', { name: labels.review_check });
  const sharing = review.getByRole('checkbox', { name: labels.share });
  const approve = review.getByRole('button', { name: labels.approve, exact: true });
  await review.waitFor();
  assert.equal(await picker.inputValue(), proposal.id);
  await check.check();
  await sharing.check();
  const acceptedResponse = page.waitForResponse(response => approvalPath.test(new URL(response.url()).pathname) && response.request().method() === 'POST');
  const followingRead = page.waitForRequest(request => request.url() === origin + listPath && request.method() === 'GET');
  const approvePath = `${listPath}/${proposal.id}/approve`;
  await approve.click();
  const accepted = await acceptedResponse;
  assert.equal(accepted.status(), 200);
  const { record: saved }: { record: GeometryLayerRecord } = await accepted.json();
  assert.equal(saved.id, proposal.id);
  assert.equal(saved.contentHash, proposal.contentHash);
  assert.equal(saved.approvedHash, proposal.contentHash);
  assert.equal(saved.approvedBy, proposal.ownerId);
  assert.equal(saved.approvalState, 'APPROVED');
  assert.equal(saved.visibility, 'shared_aggregate');
  const receipt = page.getByRole('status').filter({
    hasText: fillText(ui, 'pl', 'approval_receipt', { name: saved.document.name }),
  });
  try {
    await followingRead;
    await receipt.waitFor();
    assert.ok((await receipt.innerText()).includes(saved.id));
    assert.ok((await receipt.innerText()).includes(saved.contentHash));
    assert.ok((await receipt.innerText()).includes(workbenchUi.languages.pl.visibility_shared_aggregate));
    assert.equal(await check.isChecked(), false);
    assert.ok(await approve.isDisabled());
  } finally {
    releaseRead();
  }
  const warning = page.getByRole('alert').filter({ hasText: labels.approval_read_failed });
  const retry = page.getByRole('button', { name: labels.approval_read_retry, exact: true });
  await warning.waitFor();
  await receipt.waitFor();
  assert.equal(await picker.inputValue(), proposal.id);
  assert.ok(await check.isDisabled());
  assert.ok(await approve.isDisabled());
  // Activation of the controls for the outdated version cannot confirm another write.
  await check.evaluate((input: HTMLInputElement) => input.click());
  await approve.evaluate((button: HTMLButtonElement) => button.click());
  assert.equal(await check.isChecked(), false);

  const report = process.env.WATCHDOG_TEST_REPORT_DIR;
  if (report) {
    await receipt.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.screenshot({ path: join(report, 'odczyt-przerwany.png') });
  }

  const retryResponse = page.waitForResponse(response => response.url() === origin + listPath && response.request().method() === 'GET');
  await retry.click();
  const read = await retryResponse;
  assert.equal(read.status(), 200);
  const { records }: { records: GeometryLayerRecord[] } = await read.json();
  assert.deepEqual(records.find(record => record.id === saved.id), saved);
  await warning.waitFor({ state: 'hidden' });
  const updateSharing = review.getByRole('button', { name: labels.update_sharing, exact: true });
  await updateSharing.waitFor();
  await receipt.waitFor();
  assert.equal(await picker.inputValue(), saved.id);
  assert.equal(await check.isChecked(), false);
  assert.equal(await sharing.isChecked(), true);
  assert.ok(await updateSharing.isDisabled());
  if (report) {
    await receipt.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.screenshot({ path: join(report, 'odczyt-przywrocony.png') });
  }
  await check.check();
  assert.ok(await updateSharing.isEnabled());
  assert.deepEqual(posts, [{ path: approvePath, body: { expectedHash: proposal.contentHash, shareAggregate: true } }]);
  assert.equal(postApprovalReads, 2);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(pageErrors, []);
});
