import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium, type Browser, type Locator } from 'playwright';
import text from '../../config/ui/dataset-import.json';
import type { DatasetRecord } from '../../shared/workbench';
import { resolveChromium } from '../helpers/browser';
import { freePort, waitForServer } from '../helpers/server';

const labels = text.languages.pl;
const tsv = '\uFEFFMiejsce\tLiczba\r\n"Łódź\tPółnoc"\t0\r\nŁódź Południe\t\r\nŁódź Zachód\t***\r\n';
const tsvBytes = Buffer.from(tsv, 'utf8');

test('Workbench reviews a TSV and saves its exact source as one private proposal', { timeout: 60_000 }, async t => {
  const base = `http://127.0.0.1:${await freePort()}`;
  const endpoint = `${base}/api/workbench/datasets`;
  const scratch = await mkdtemp(join(tmpdir(), 'wd-tsv-'));
  const server = spawn(process.execPath, ['dist/server.cjs'], {
    stdio: 'pipe',
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      PORT: new URL(base).port,
      WATCHDOG_HOST: '127.0.0.1',
      DB_PATH: join(scratch, 'watchdog.sqlite'),
      STORE_PATH: join(scratch, 'blobs'),
      WATCHDOG_DIAGNOSTICS_DIR: join(scratch, 'diagnostics'),
      WATCHDOG_DIAGNOSTICS_MODE: 'OFF',
      WATCHDOG_ALLOW_OPEN_INSTANCE: 'true',
      WATCHDOG_ALLOW_EPHEMERAL_STORAGE: 'true',
    },
  });
  const closed = once(server, 'close');
  let browser: Browser | undefined;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      server.kill();
      await closed;
      await rm(scratch, { recursive: true, force: true });
    }
  });

  await waitForServer(server, base, '/api/auth/me', 15_000);
  browser = await chromium.launch({ executablePath: resolveChromium() });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'pl-PL', serviceWorkers: 'block' });
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort('blockedbyclient'));
  const page = await context.newPage();
  const pageErrors: Error[] = [];
  page.on('pageerror', error => pageErrors.push(error));
  page.setDefaultTimeout(10_000);
  const shots = process.env.TSV_REVIEW_TEST_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  async function screenshot(target: Locator, name: string) {
    if (!shots) return;
    await target.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.screenshot({ path: join(shots, name) });
  }
  await page.goto(`${base}/workbench`);
  await page.getByText(labels.summary, { exact: true }).click();
  await page.evaluate(() => {
    const readBytes = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'nieczytelny.tsv') throw new Error('test read failed');
      const content = await readBytes.call(this);
      if (this.name === 'porzucony.tsv' || this.name === 'obserwacje.TSV') {
        document.documentElement.dataset.pendingFile = this.name;
        document.documentElement.dataset.pendingText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(content);
        await new Promise<void>(resolve => window.addEventListener('finish-test-file', () => resolve(), { once: true }));
      }
      return content;
    };
  });

  const files = page.getByLabel(labels.read_file, { exact: true });
  const csv = page.getByLabel(labels.source_csv);
  const json = page.getByLabel(labels.mapped_json);
  const separator = page.getByLabel(labels.delimiter, { exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const prepare = button(labels.prepare_mapping);
  const submit = button(labels.import_reviewed);
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url() === endpoint) writes.push(request.url());
  });
  async function readDatasets() {
    const response = await context.request.get(endpoint);
    assert.ok(response.ok());
    return (await response.json() as { records: DatasetRecord[] }).records;
  }
  const upload = (name: string, buffer: Buffer) => files.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  const loading = page.getByText(labels.file_loading, { exact: true });
  const finishRead = () => page.evaluate(() => {
    window.dispatchEvent(new Event('finish-test-file'));
    return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });

  assert.equal(await separator.inputValue(), ',');
  await separator.selectOption(';');
  const original = 'Miejsce;Liczba\nBrzeg;3';
  await upload('katalog.csv', Buffer.from(original));
  await page.waitForFunction(value => [...document.querySelectorAll('textarea')].some(box => box.value === value), original);
  assert.equal(await csv.inputValue(), original);
  assert.equal(await separator.inputValue(), ';');
  const jsonInput = '{"name":"Test JSON"}';
  await upload('katalog.json', Buffer.from(jsonInput));
  await page.waitForFunction(value => [...document.querySelectorAll('textarea')].some(box => box.value === value), jsonInput);
  assert.equal(await json.inputValue(), jsonInput);
  assert.equal(await csv.inputValue(), original);
  assert.equal(await separator.inputValue(), ';');

  await upload('nieczytelny.tsv', tsvBytes);
  await page.getByRole('alert').filter({ hasText: 'nieczytelny.tsv' }).waitFor();
  assert.equal(await csv.inputValue(), original);
  assert.equal(await separator.inputValue(), ';');
  await upload('porzucony.tsv', tsvBytes);
  await page.waitForFunction(() => document.documentElement.dataset.pendingFile === 'porzucony.tsv');
  assert.equal(await csv.inputValue(), original);
  assert.equal(await separator.inputValue(), ';');
  const manual = 'Miejsce;Liczba\nOpole;4';
  await csv.fill(manual);
  await finishRead();
  assert.equal(await csv.inputValue(), manual);
  assert.equal(await separator.inputValue(), ';');

  await upload('obserwacje.TSV', tsvBytes);
  await page.waitForFunction(() => document.documentElement.dataset.pendingFile === 'obserwacje.TSV');
  assert.equal(await page.locator('html').getAttribute('data-pending-text'), tsv);
  assert.equal(await csv.inputValue(), manual);
  assert.equal(await separator.inputValue(), ';');
  assert.ok(await prepare.isDisabled());
  await finishRead();
  await loading.waitFor({ state: 'hidden' });
  // Textareas normalize CRLF on display. The persisted source must match the exact file bytes.
  assert.equal(await csv.inputValue(), tsv.replaceAll('\r\n', '\n'));
  assert.equal(await separator.inputValue(), '\t');
  assert.deepEqual(writes, []);
  await screenshot(prepare, 'wczytany-plik.png');

  await prepare.click();
  const preview = page.getByRole('table');
  assert.match(await preview.innerText(), /Miejsce.*c1/);
  assert.match(await preview.innerText(), /Liczba.*c2/);
  const countColumn = preview.getByRole('row').filter({ hasText: 'Liczba (c2)' });
  await countColumn.getByText('text', { exact: true }).waitFor();
  await countColumn.getByText(labels.markers_candidates.replace('{tokens}', '*** (1)'), { exact: true }).waitFor();
  const marker = page.getByLabel(labels.aria_markers.replace('{label}', 'Liczba'), { exact: true });
  await marker.fill('***');
  await marker.blur();
  await countColumn.getByText('number', { exact: true }).waitFor();
  for (const [label, value] of [
    [labels.field_name, 'Katalog obserwacji'], [labels.field_description, 'Przykładowe dane tabelaryczne'],
    [labels.field_measure, 'Liczba obserwacji'], [labels.field_comparison_scope, 'Trzy lokalizacje'],
    [labels.source_url, 'https://example.invalid/obserwacje.tsv'], [labels.source_title, 'Obserwacje'],
    [labels.source_publisher, 'Lokalna próba'], [labels.source_record_id, 'obserwacje-tsv'],
    [labels.source_license, 'Dane przykładowe'],
  ]) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel('Liczba – jednostka', { exact: true }).fill('obserwacje');
  assert.ok(await submit.isEnabled());
  await separator.selectOption(',');
  const stale = page.getByText(labels.draft_stale, { exact: true });
  await stale.waitFor();
  assert.ok(await button(labels.copy_to_json).isDisabled());
  assert.ok(await submit.isDisabled());
  await submit.locator('xpath=ancestor::form').evaluate(form => (form as HTMLFormElement).requestSubmit());
  assert.deepEqual(writes, []);
  await screenshot(stale, 'mapowanie-do-ponownego-sprawdzenia.png');

  await separator.selectOption('\t');
  await prepare.click();
  assert.ok(await submit.isEnabled());
  const alert = page.getByRole('alert');
  await upload('za-duzy.csv', Buffer.alloc(1_000_001, 0x31));
  await alert.filter({ hasText: 'Nie wczytano pliku „za-duzy.csv”, ponieważ przekracza limit importu 1 MB.' }).waitFor();
  assert.match(await alert.innerText(), /pochodzą z wcześniejszych danych/);
  assert.equal(await csv.inputValue(), tsv.replaceAll('\r\n', '\n'));
  assert.equal(await separator.inputValue(), '\t');
  assert.ok(await submit.isEnabled());
  await screenshot(alert, 'odrzucony-za-duzy-plik.png');

  const invalidUtf8 = Buffer.concat([Buffer.from('Miejsce,Liczba\n'), Buffer.from([0xa3]), Buffer.from('odz,3\n')]);
  // Use a comma separator before trying a TSV so the rejection must also preserve the selection.
  await separator.selectOption(',');
  for (const name of ['inne-kodowanie.csv', 'inne-kodowanie.tsv']) {
    await upload(name, invalidUtf8);
    await alert.filter({ hasText: `Nie wczytano pliku „${name}”. Zapisz tabelę w kodowaniu UTF-8` }).waitFor();
    assert.match(await alert.innerText(), /pochodzą z wcześniejszych danych/);
    assert.equal(await csv.inputValue(), tsv.replaceAll('\r\n', '\n'));
    assert.equal(await separator.inputValue(), ',');
    assert.ok(await submit.isDisabled());
  }
  await screenshot(alert, 'odrzucone-kodowanie-pliku.png');
  assert.deepEqual(writes, []);
  await separator.selectOption('\t');
  await prepare.click();
  assert.ok(await submit.isEnabled());
  await screenshot(submit, 'mapowanie-gotowe.png');
  assert.deepEqual(await readDatasets(), []);
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'POST'),
    submit.click(),
  ]);
  assert.equal(response.status(), 201);
  const savedHeading = page.getByRole('heading', { name: 'Katalog obserwacji', exact: true });
  await savedHeading.waitFor();
  await screenshot(savedHeading, 'zapisana-propozycja.png');
  await page.reload();
  const records = await readDatasets();
  assert.equal(records.length, 1);
  assert.equal(records[0].approvalState, 'PROPOSED');
  assert.equal(records[0].visibility, 'private');
  assert.equal(writes.length, 1);
  const { document: dataset } = records[0];
  assert.equal(dataset.version, 'workbench-dataset-1');
  assert.deepEqual(dataset.rawInput, { mediaType: 'text/csv', text: tsv, separator: '\t', headerRecord: 1 });
  assert.deepEqual(Buffer.from(dataset.rawInput!.text, 'utf8'), tsvBytes);
  assert.deepEqual(dataset.columns.map(({ key, label, type, unit }) => ({ key, label, type, unit })), [
    { key: 'c1', label: 'Miejsce', type: 'text', unit: null },
    { key: 'c2', label: 'Liczba', type: 'number', unit: 'obserwacje' },
  ]);
  assert.deepEqual(dataset.rows.map(({ values, missingReasons }) => ({ values, missingReasons })), [
    { values: { c1: 'Łódź\tPółnoc', c2: 0 }, missingReasons: {} },
    { values: { c1: 'Łódź Południe', c2: null }, missingReasons: { c2: 'Empty source cell' } },
    { values: { c1: 'Łódź Zachód', c2: null }, missingReasons: { c2: 'Source marker "***" declared as missing by the importer; exact value is unavailable' } },
  ]);
  assert.equal(dataset.source.sourceRecordId, 'obserwacje-tsv');
  assert.deepEqual(pageErrors, []);
});
