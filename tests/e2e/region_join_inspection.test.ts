import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { chromium, type Browser } from 'playwright';
import type { GeometryLayerRecord } from '../../shared/geography';
import type { DatasetRecord, SavedFigure, WorkbenchProfile } from '../../shared/workbench';
import { chooseInterfaceLanguage, resolveChromium } from '../helpers/browser';
import { regionDataset, regionFigure, testGeometry } from '../helpers/geography';
import { freePort, waitForServer } from '../helpers/server';

test('workbench diagnostics open the exact contributing observation and follow facet changes without writes', { timeout: 60_000 }, async t => {
  const base = `http://127.0.0.1:${await freePort()}`;
  const scratch = mkdtempSync(path.join(tmpdir(), 'watchdog-region-join-'));
  const dbPath = path.join(scratch, 'watchdog.sqlite');
  const server = spawn(process.execPath, ['dist/server.cjs'], {
    stdio: 'pipe',
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      PORT: new URL(base).port,
      WATCHDOG_HOST: '127.0.0.1',
      DB_PATH: dbPath,
      STORE_PATH: path.join(scratch, 'blobs'),
      WATCHDOG_DIAGNOSTICS_DIR: path.join(scratch, 'diagnostics'),
      WATCHDOG_DIAGNOSTICS_MODE: 'OFF',
      WATCHDOG_ALLOW_OPEN_INSTANCE: 'true',
      WATCHDOG_ALLOW_EPHEMERAL_STORAGE: 'true',
    },
  });
  const serverClosed = once(server, 'close');
  let browser: Browser | undefined;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      server.kill();
      await serverClosed;
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  await waitForServer(server, base, '/api/auth/me', 15_000);
  async function workbench<T>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(`${base}/api/workbench/${route}`, body === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const payload = await response.json();
    assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(payload)}`);
    return payload;
  }

  // Synthetic rows: C has two observations in the first date panel and one in the second.
  // The language panels regroup C, so the detailed list must also change membership.
  const document = regionDataset();
  const [single, , first, second] = document.rows;
  document.rows.forEach((row, i) => {
    if (row.values.interest !== null) row.values.interest = 1 + i * 0.00000001;
  });
  single.values.language = first.values.language = 'pl';
  second.values = { ...second.values, date: first.values.date, language: 'en', region: 'source-C' };
  document.rows.push({ ...first, id: 'region-row-6', values: { ...first.values, date: '2026-09-02', language: 'en', interest: 1.00000006 } });
  const { record: importedDataset } = await workbench<{ record: DatasetRecord }>('datasets', document);
  const { record: dataset } = await workbench<{ record: DatasetRecord }>(`datasets/${importedDataset.id}/approve`,
    { expectedHash: importedDataset.contentHash, shareAggregate: false });
  const { record: importedLayer } = await workbench<{ record: GeometryLayerRecord }>('geometry-layers', testGeometry());
  const { record: layer } = await workbench<{ record: GeometryLayerRecord }>(`geometry-layers/${importedLayer.id}/approve`,
    { expectedHash: importedLayer.contentHash, shareAggregate: false });
  const spec = regionFigure(dataset, layer, await workbench<WorkbenchProfile>('profile'));
  spec.channels.facet = 'date';
  spec.geography!.mappings['source-C'] = 'C';
  spec.selectedIds = [single.id];
  const { figure } = await workbench<{ figure: SavedFigure }>('figures', { spec, favorite: false });

  browser = await chromium.launch({ executablePath: resolveChromium() });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'pl-PL', serviceWorkers: 'block' });
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === base ? route.continue() : route.abort('blockedbyclient'));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/workbench?figure=${figure.id}`);

  const inspector = page.getByRole('region', { name: 'Inspekcja złączeń regionów', exact: true });
  const dateDiagnostics = inspector.getByText('Diagnostyka złączeń · panele: 2', { exact: true });
  await dateDiagnostics.waitFor();
  const writes: string[] = [];
  context.on('request', request => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${request.url()}`);
  });
  const db = new Database(dbPath, { readonly: true });
  const version = db.pragma('data_version', { simple: true });
  const panel = (label: string) => inspector.getByRole('heading', { name: label, exact: true }).locator('..');
  const region = (id: string, state: string) => page.locator(`[data-region-id="${id}"][data-join-state="${state}"]`);
  const regionOutline = (id: string, state: string) => region(id, state).locator('path').first().getAttribute('stroke');
  const observation = page.getByRole('complementary', { name: 'Badana obserwacja', exact: true });
  const artifacts = process.env.WATCHDOG_REGION_JOIN_ARTIFACTS ?? 'test-artifacts';
  mkdirSync(artifacts, { recursive: true });
  const screenshot = async (target: ReturnType<typeof page.locator>, name: string) => {
    await target.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.screenshot({ path: path.join(artifacts, name) });
  };

  try {
    await dateDiagnostics.click();
    const firstDate = panel('date: 2026-09-01');
    const secondDate = panel('date: 2026-09-02');
    const details = firstDate.getByRole('listitem');
    await details.getByText('Identyfikator regionu: C', { exact: true }).waitFor();
    assert.deepEqual(await details.getByRole('button').allTextContents(), [
      'region-row-2 · pokaż źródło', 'region-row-3 · pokaż źródło',
    ]);
    assert.equal(await firstDate.getByRole('listitem').count(), 1);
    assert.equal(await secondDate.getByRole('listitem').count(), 0);
    await firstDate.getByText('Regiony z wieloma obserwacjami', { exact: true }).waitFor();
    await firstDate.getByText('Brak dokładnie pasującej geometrii dla "unmatched"', { exact: false }).waitFor();
    await firstDate.getByRole('button', { name: 'region-row-5 · pokaż źródło', exact: true }).waitFor();
    assert.equal(await regionOutline('A', 'value'), '#0f172a');
    const ambiguousOutline = await regionOutline('C', 'ambiguous');
    assert.equal(ambiguousOutline, '#64748b');
    assert.equal(await region('C', 'value').count(), 1);
    assert.equal(await observation.count(), 0);
    await screenshot(details, '01-diagnostyka-daty.png');

    const search = inspector.getByRole('searchbox', { name: 'Szukaj w niedopasowanych wierszach po ID' });
    await search.fill('REGION-ROW-5');
    await firstDate.getByRole('button', { name: 'region-row-5 · pokaż źródło', exact: true }).waitFor();
    await screenshot(search, '04-szukaj-wiersza.png');
    await firstDate.getByRole('button', { name: 'region-row-5 · pokaż źródło', exact: true }).click();
    await observation.getByText('region-row-5', { exact: true }).waitFor();
    await inspector.getByRole('button', { name: 'Wyczyść wyszukiwanie', exact: true }).click();

    await details.getByRole('button', { name: 'region-row-3 · pokaż źródło', exact: true }).click();
    await observation.getByText('region-row-3', { exact: true }).waitFor();
    await observation.getByText('source-C', { exact: true }).waitFor();
    assert.equal(await regionOutline('C', 'ambiguous'), ambiguousOutline);
    await screenshot(observation, '02-wiersz-zrodlowy.png');

    await page.getByLabel('Kanał FACET', { exact: true }).selectOption('language');
    const englishRows = panel('language: en').getByRole('listitem');
    await englishRows.getByText('Identyfikator regionu: C', { exact: true }).waitFor();
    assert.deepEqual(await englishRows.getByRole('button').allTextContents(), [
      'region-row-3 · pokaż źródło', 'region-row-6 · pokaż źródło',
    ]);
    assert.equal(await firstDate.count(), 0);
    assert.equal(await panel('language: pl').getByRole('listitem').count(), 0);
    await englishRows.getByRole('button', { name: 'region-row-6 · pokaż źródło', exact: true }).click();
    await observation.getByText('region-row-6', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Klasyfikacja kolorów', { exact: true }).inputValue(), 'equal_interval');
    assert.equal(await regionOutline('A', 'value'), '#0f172a');
    assert.equal(await regionOutline('C', 'ambiguous'), ambiguousOutline);
    await screenshot(englishRows, '03-diagnostyka-jezyki.png');

    const firstClass = page.locator('svg text').filter({ hasText: /^1 ≤ value < 1\.000000/ });
    await firstClass.waitFor();
    await screenshot(firstClass, '05-legenda.png');

    assert.deepEqual(writes, [], 'inspection and facet changes sent no mutation requests');
    assert.equal(db.pragma('data_version', { simple: true }), version, 'the isolated SQLite database received no commits');
  } finally {
    db.close();
  }

  await chooseInterfaceLanguage(page, 'en');
  const english = page.getByRole('region', { name: 'Region join inspection', exact: true });
  await english.getByText('Join diagnostics · 2 panels', { exact: true }).click();
  await english.getByRole('heading', { name: 'Regions with multiple observations', exact: true }).waitFor();
  await english.getByText('Region ID: C', { exact: true }).waitFor();
  await english.getByRole('button', { name: 'region-row-3 · inspect source', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
