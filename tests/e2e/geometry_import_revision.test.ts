import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import text from '../../config/ui/geometry-layers.json';
import type { GeometryLayerDocument } from '../../shared/geography';
import { resolveChromium } from '../helpers/browser';

function geoJson(prefix: string) {
  // Deliberate whitespace and non-ASCII text make normalizing the source visible.
  return '  ' + JSON.stringify({
    type: 'FeatureCollection', features: [{
      type: 'Feature', id: prefix, properties: {
        code: prefix + '-1', alternate: prefix + '-2', label: prefix + ' · Łąka', alias: prefix + ' · Las',
      }, geometry: { type: 'Polygon', coordinates: [[[1, 1], [3, 1], [2, 2], [1, 1]]] },
    }],
  }, null, 2) + '\n';
}

test('geometry imports retain the exact prepared file and fields, reject stale copies and allow independent JSON', async t => {
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client';
      import { useState } from 'react';
      import { MemoryRouter } from 'react-router-dom';
      import { AccessProvider, AdmissionGate } from './src/lib/access';
      import { WorkspacePreferencesProvider } from './src/lib/workspace_preferences';
      import { UiLanguageProvider } from './src/lib/ui_text';
      import { GeometryLayers } from './src/components/GeometryLayers';
      function Mount() {
        const [busy, setBusy] = useState(false);
        const act = async fn => {
          setBusy(true);
          try { await fn(); } finally { setBusy(false); }
        };
        return <GeometryLayers records={[]} busy={busy} act={act} onChanged={async () => {}} />;
      }
      const lang = location.search === '?pl' ? 'pl' : 'en';
      createRoot(document.querySelector('#root')).render(<MemoryRouter><AccessProvider><AdmissionGate>
        <WorkspacePreferencesProvider><UiLanguageProvider lang={lang}><Mount /></UiLanguageProvider></WorkspacePreferencesProvider>
      </AdmissionGate></AccessProvider></MemoryRouter>);
    ` } });
  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const imports: GeometryLayerDocument[] = [];
  const origin = 'http://127.0.0.1';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/test.js"></script>' });
    if (url.pathname === '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
    if (route.request().method() === 'GET' && url.pathname === '/api/auth/config') {
      return route.fulfill({ json: { mode: 'local' } });
    }
    if (route.request().method() === 'GET' && url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { principal: { id: 'fixture-owner', roles: [] }, capabilities: ['dataset.import'] } });
    }
    if (url.pathname === '/api/workbench/geometry-layers' && route.request().method() === 'POST') {
      imports.push(route.request().postDataJSON());
      return route.fulfill({ json: { record: { id: 'import-' + imports.length, visibility: 'private' } } });
    }
    return route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });
  await page.addInitScript(() => {
    const original = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === 'slow.geojson') {
        await new Promise<void>(resolve => { (window as any).releaseGeometryRead = resolve; });
        const content = await original.call(this);
        (window as any).finishedGeometryRead = true;
        return content;
      }
      return original.call(this);
    };
  });
  const en = text.languages.en;
  const input = (name: string) => page.getByLabel(name, { exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const file = (name: string, value: string) => ({ name, mimeType: 'application/json', buffer: Buffer.from(value) });
  const raw = input(en.source_geojson), mapped = input(en.mapped_json);
  const prepare = button(en.prepare), copy = button(en.copy_mapping), submit = button(en.import_mapping);
  const importJson = button(en.import_json);
  const completeMetadata = async (version: string) => {
    for (const [label, value] of [
      [en.boundary_name, 'Fictional boundary ' + version], [en.boundary_description, 'Synthetic regression fixture'],
      [en.boundary_source_url, 'https://example.org/' + version], [en.boundary_source_title, 'Fixture ' + version],
      [en.boundary_source_publisher, 'Test fixture'], [en.boundary_source_license, 'Test only'],
      [en.boundary_source_retrieved_at, '2026-01-01'], [en.boundary_source_record_id, version],
    ]) await input(label).fill(value);
  };
  const assertStale = async () => {
    assert.ok(await copy.isDisabled());
    assert.ok(await submit.isDisabled());
  };
  const post = async (name: string) => {
    await Promise.all([
      page.waitForResponse(r => r.url() === origin + '/api/workbench/geometry-layers' && r.ok()),
      button(name).click(),
    ]);
    return imports.at(-1)!;
  };
  const release = async () => {
    await page.evaluate(() => {
      (window as any).finishedGeometryRead = false;
      (window as any).releaseGeometryRead();
      delete (window as any).releaseGeometryRead;
    });
    await page.waitForFunction(() => (window as any).finishedGeometryRead);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  };
  await page.goto(origin);
  await page.getByText(en.summary, { exact: true }).click();
  const first = geoJson('first'), next = geoJson('second');
  await raw.fill(first);
  await input(en.id_property).fill('code');
  await input(en.label_property).fill('label');
  await prepare.click();
  await completeMetadata('first');
  await copy.click();
  const original: GeometryLayerDocument = JSON.parse(await mapped.inputValue());
  assert.deepEqual(original.rawInput, { mediaType: 'application/geo+json', text: first, idProperty: 'code', nameProperty: 'label' });
  assert.deepEqual(original.features.map(f => [f.id, f.name]), [['first-1', 'first · Łąka']]);
  assert.deepEqual(await post(en.import_mapping), original);

  await input(en.id_property).fill('absent-property');
  await assertStale();
  assert.ok(await importJson.isDisabled());
  await prepare.click();
  await page.getByRole('alert').filter({ hasText: en.error_boundary_mapping.split('{reason}')[0].trim() }).waitFor();
  await assertStale();
  const independent = { ...original, key: 'independent' };
  await mapped.fill(JSON.stringify(independent));
  assert.deepEqual(await post(en.import_json), independent);

  await input(en.id_property).fill('alternate');
  await input(en.label_property).fill('alias');
  await prepare.click();
  await completeMetadata('first');
  await copy.click();
  const alternate: GeometryLayerDocument = JSON.parse(await mapped.inputValue());
  assert.deepEqual(alternate.rawInput, { ...original.rawInput, idProperty: 'alternate', nameProperty: 'alias' });
  assert.deepEqual(alternate.features.map(f => [f.id, f.name]), [['first-2', 'first · Las']]);
  await input(en.label_property).fill('label');
  await assertStale();
  await input(en.read_file).setInputFiles(file('next.geojson', next));
  await page.waitForFunction(value => document.querySelectorAll('textarea')[1].value === value, next);
  await assertStale();
  await prepare.click();
  await completeMetadata('second');
  const updated = await post(en.import_mapping);
  assert.deepEqual(updated.rawInput, { mediaType: 'application/geo+json', text: next, idProperty: 'alternate', nameProperty: 'label' });
  assert.deepEqual(updated.features.map(f => [f.id, f.name]), [['second-2', 'second · Łąka']]);
  assert.equal(updated.source.sourceRecordId, 'second');

  for (const replacement of ['file', 'paste']) {
    await input(en.read_file).setInputFiles(file('slow.geojson', first));
    await page.waitForFunction(() => typeof (window as any).releaseGeometryRead === 'function');
    await assertStale();
    const later = geoJson(replacement);
    if (replacement === 'file') await input(en.read_file).setInputFiles(file('later.geojson', later));
    else await raw.fill(later);
    await page.waitForFunction(value => document.querySelectorAll('textarea')[1].value === value, later);
    await release();
    assert.equal(await raw.inputValue(), later);
  }
  for (const lang of ['en', 'pl'] as const) {
    const labels = text.languages[lang];
    await page.goto(origin + '/?' + lang);
    await page.getByText(labels.summary, { exact: true }).click();
    await input(labels.read_file).setInputFiles(file('invalid.json', '{'));
    await page.getByText(labels.error_boundary_file_json, { exact: true }).waitFor();
    await input(labels.source_geojson).fill(first);
    await input(labels.id_property).fill('absent-property');
    await button(labels.prepare).click();
    await page.getByRole('alert').filter({ hasText: labels.error_boundary_mapping.split('{reason}')[0].trim() }).waitFor();
  }
  assert.equal(imports.length, 3);
});
