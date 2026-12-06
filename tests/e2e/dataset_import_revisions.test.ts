import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium, type Page } from 'playwright';
import { createServer } from 'vite';
import text from '../../config/ui/dataset-import.json';
import type { DatasetDocument } from '../../shared/workbench';
import { resolveChromium } from '../helpers/browser';

const labels = text.languages.en;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function fillMetadata(page: Page) {
  for (const [label, value] of [
    [labels.field_name, 'Local test dataset'], [labels.field_description, 'Test import'],
    [labels.field_measure, 'Count'], [labels.field_comparison_scope, 'One table'],
    [labels.source_url, 'https://example.invalid/table'], [labels.source_title, 'First source'],
    [labels.source_publisher, 'Test publisher'], [labels.source_record_id, 'first-source'],
    [labels.source_license, 'Test only'],
  ]) await page.getByLabel(label, { exact: true }).fill(value);
}

test('CSV source revisions, mapping decisions and independent JSON imports on the mounted form', async t => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'wd-import-vite-'));
  const vite = await createServer({ configFile: false, cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    optimizeDeps: { entries: [], include: ['react', 'react/jsx-runtime', 'react-dom/client', 'react-router-dom', 'zod'] } });
  t.after(async () => { await vite.close(); rmSync(cacheDir, { recursive: true, force: true }); });
  await vite.listen();
  const origin = new URL(vite.resolvedUrls!.local[0]).origin;
  const html = await vite.transformIndexHtml('/import-test.html', `<div id="root"></div><script type="module">
    import { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MemoryRouter } from 'react-router-dom';
    import { WorkspacePreferencesProvider } from '/src/lib/workspace_preferences.tsx';
    import { UiLanguageProvider } from '/src/lib/ui_text.ts';
    import { DatasetImport } from '/src/components/DatasetImport.tsx';
    import profile from '/config/workbench/default.json';
    window.imports = [];
    createRoot(document.querySelector('#root')).render(h(MemoryRouter, null, h(WorkspacePreferencesProvider, null,
      h(UiLanguageProvider, { lang: 'en' }, h(DatasetImport, { profile, busy: false, onImport: d => window.imports.push(d) })))));
    </script>`);
  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());
  async function openForm() {
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/import-test.html') return route.fulfill({ contentType: 'text/html', body: html });
      return route.continue();
    });
    await page.goto(origin + '/import-test.html');
    await page.getByText(labels.summary, { exact: true }).click();
    return page;
  }
  const getImports = (page: Page) => page.evaluate<DatasetDocument[]>(() => Reflect.get(window, 'imports'));

  await t.test('changing CSV, header or delimiter requires review, while explicitly imported JSON has its own source', async t => {
    const page = await openForm();
    t.after(() => page.close());
    const csv = page.getByLabel(labels.source_csv);
    const json = page.getByLabel(labels.mapped_json);
    const header = page.getByLabel(labels.header_record);
    const delimiter = page.getByLabel(labels.delimiter, { exact: true });
    const prepare = button(page, labels.prepare_mapping);
    const copy = button(page, labels.copy_to_json);
    const submit = button(page, labels.import_reviewed);
    const original = 'place,count\na,1\nb,2';
    const revised = 'title,version\nplace,count\nc,7';
    await csv.fill(original);
    await prepare.click();
    await fillMetadata(page);
    await copy.click();
    const originalJson = await json.inputValue();
    const originalDoc: DatasetDocument = JSON.parse(originalJson);
    assert.equal(originalDoc.rawInput?.text, original);
    await submit.click();

    async function checkStale(count: number) {
      assert.ok(await copy.isDisabled());
      assert.ok(await submit.isDisabled());
      // Enter/programmatic submission also goes through the form handler.
      await page.locator('form').evaluate(form => (form as HTMLFormElement).requestSubmit());
      assert.equal((await getImports(page)).length, count);
    }
    await csv.fill(revised);
    await checkStale(1);
    assert.equal(await json.inputValue(), originalJson);
    const intentional = { ...originalDoc, name: 'Explicit JSON, original CSV' };
    await json.fill(JSON.stringify(intentional));
    await button(page, labels.import_json).click();
    assert.deepEqual((await getImports(page))[1], intentional);
    await prepare.click();
    await header.fill('2');
    await checkStale(2);
    await prepare.click();
    await delimiter.selectOption(';');
    await checkStale(2);
    await prepare.click();
    assert.ok(await page.getByText(labels.error_csv_header, { exact: true }).isVisible());
    await checkStale(2);
    const final = revised.replaceAll(',', ';');
    await csv.fill(final);
    await prepare.click();
    await fillMetadata(page);
    await submit.click();
    const imports = await getImports(page);
    assert.equal(imports.length, 3);
    assert.deepEqual(imports[2].rawInput, { mediaType: 'text/csv', text: final, separator: ';', headerRecord: 2 });
    assert.deepEqual(imports[2].rows.map(row => row.values), [{ c1: 'c', c2: 7 }]);
  });

  await t.test('late local file reads cannot replace a newer file or manual input; failed reads are visible', async t => {
    const page = await openForm();
    t.after(() => page.close());
    await page.evaluate(() => {
      const readBytes = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function () {
        if (this.name === 'unreadable.csv') throw new Error('test read failed');
        const content = await readBytes.call(this);
        if (this.name.startsWith('slow-')) {
          document.documentElement.dataset.pendingFile = this.name;
          await new Promise<void>(resolve => window.addEventListener('finish-test-file', () => resolve(), { once: true }));
        }
        return content;
      };
    });
    const files = page.getByLabel(labels.read_file);
    const csv = page.getByLabel(labels.source_csv);
    const first = 'location,count\nA,1';
    const second = 'place,total\nB,2';
    const selectFile = (name: string, value: string) => files.setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(value) });
    async function delayRead(name: string) {
      await selectFile(name, first);
      await page.waitForFunction(file => document.documentElement.dataset.pendingFile === file, name);
    }
    async function finishRead() {
      await page.evaluate(() => {
        window.dispatchEvent(new Event('finish-test-file'));
        return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
    }
    await csv.fill(first);
    await button(page, labels.prepare_mapping).click();
    await fillMetadata(page);
    await delayRead('slow-first.csv');
    await selectFile('second.csv', second);
    await page.waitForFunction(value => [...document.querySelectorAll('textarea')].some(box => box.value === value), second);
    await finishRead();
    assert.equal(await csv.inputValue(), second);
    assert.ok(await button(page, labels.import_reviewed).isDisabled());
    await button(page, labels.prepare_mapping).click();
    assert.notEqual(await page.getByLabel(labels.source_record_id, { exact: true }).inputValue(), 'first-source');
    await delayRead('slow-second.csv');
    const manual = 'manual,value\nC,3';
    await csv.fill(manual);
    await finishRead();
    assert.equal(await csv.inputValue(), manual);
    await selectFile('unreadable.csv', 'unused');
    const failure = page.getByRole('alert').filter({ hasText: /unreadable\.csv|test read failed/i });
    await failure.waitFor();
    assert.equal(await csv.inputValue(), manual);
    assert.deepEqual(await getImports(page), []);
  });
});
