import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright';
import { loadWorkbenchProfile } from '../../backend/watchdog_api/config/workbench';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import type { GeometryLayerRecord } from '../../shared/geography';
import type { DatasetRecord } from '../../shared/workbench';
import { resolveChromium } from '../helpers/browser';
import { regionDataset, regionFigure, testGeometry } from '../helpers/geography';

test('Region Inspector looks up retained unmatched row IDs across facets without changing the figure or making requests', { timeout: 45_000 }, async t => {
  const receipt = { ownerId: 'fixture-owner', visibility: 'private' as const, approvalState: 'APPROVED' as const,
    approvedBy: 'fixture-owner', approvedAt: '2026-09-09T00:00:00Z' };
  const layer = testGeometry();
  const layerHash = canonicalHash(layer);
  const geometry: GeometryLayerRecord = { ...receipt, id: 'fixture-geometry', document: layer,
    contentHash: layerHash, approvedHash: layerHash };
  const dataset = regionDataset();
  const early = '2026-09-01';
  const late = '2026-09-02';
  const first = 'Retained-row-01';
  const second = 'Retained-row-02';
  const other = 'Unmapped-row-03';
  const matched = 'Matched-row-04';
  const rowTemplate = dataset.rows[0];
  const row = (id: string, region: string | null, date: string): DatasetRecord['document']['rows'][number] => ({
    ...rowTemplate,
    id,
    values: { ...rowTemplate.values, region, date },
    missingReasons: region === null ? { region: 'Not reported by the fixture source' } : {},
  });
  const missingRegion = row(second, null, late);
  dataset.rows = [missingRegion, row(other, 'Other region', early), row(matched, 'A', early), row(first, 'Unknown region', early)];
  const datasetHash = canonicalHash(dataset);
  const record: DatasetRecord = { ...receipt, id: 'fixture-dataset', document: dataset,
    contentHash: datasetHash, approvedHash: datasetHash };
  const profile = loadWorkbenchProfile();
  const spec = regionFigure(record, geometry, profile);
  spec.channels.facet = 'date';
  spec.selectedIds = [matched];

  const bundle = await build({ bundle: true, write: false, jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { RegionInspector } from './src/components/RegionControls';
      import { UiLanguageProvider } from './src/lib/ui_text';
      const { record, profile, geometry, spec } = ${JSON.stringify({ record, profile, geometry, spec })};
      function Fixture() {
        const [figure, setFigure] = useState(spec);
        const [inspected, setInspected] = useState(null);
        return <>
          <RegionInspector record={record} spec={figure} profile={profile} geometry={geometry}
            inspectedId={null} onInspect={setInspected} onSelect={id => setFigure(current => ({ ...current, selectedIds: [id] }))} />
          <pre data-testid="fixture-figure">{JSON.stringify(figure)}</pre>
          <pre data-testid="fixture-inspected">{JSON.stringify(inspected)}</pre>
        </>;
      }
      createRoot(document.querySelector('#root')).render(<UiLanguageProvider lang="pl"><Fixture /></UiLanguageProvider>);
    ` } });
  const server = createServer((request, response) => {
    if (request.url === '/') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      return response.end('<!doctype html><link rel="icon" href="data:,"><div id="root"></div><script src="/test.js"></script>');
    }
    if (request.url === '/test.js') {
      response.setHeader('content-type', 'text/javascript');
      return response.end(bundle.outputFiles[0].text);
    }
    response.statusCode = 404;
    response.end();
  });
  let browser: Browser | undefined;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ executablePath: resolveChromium() });
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const requests: string[] = [];
  page.on('request', request => requests.push(`${request.method()} ${request.url()}`));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);

  const inspector = page.getByRole('region', { name: 'Inspekcja złączeń regionów' });
  await inspector.getByText('Diagnostyka złączeń · panele: 2', { exact: true }).click();
  const search = inspector.getByRole('searchbox', { name: 'Szukaj w niedopasowanych wierszach po ID' });
  const noMatch = inspector.getByRole('status');
  const rowButtonName = (id: string) => `${id} · pokaż źródło`;
  const rowButtons = inspector.getByRole('button', { name: /pokaż źródło/ });
  const headings = inspector.getByRole('heading', { level: 3 });
  const counts = inspector.locator('h3 + p');
  const readFigure = async () => JSON.parse((await page.getByTestId('fixture-figure').textContent())!);
  const assertPanels = async () => {
    assert.deepEqual(await headings.allTextContents(), [`date: ${early}`, `date: ${late}`]);
    assert.deepEqual(await counts.allTextContents(), [
      'z wartością liczbową: 1 · brak wartości: 0 · bez obserwacji: 4 · niejednoznaczne: 0 · niedopasowane wiersze: 2',
      'z wartością liczbową: 0 · brak wartości: 0 · bez obserwacji: 5 · niejednoznaczne: 0 · niedopasowane wiersze: 1',
    ]);
  };
  await assertPanels();
  assert.deepEqual(await rowButtons.allTextContents(), [first, other, second].map(rowButtonName));
  assert.deepEqual(await readFigure(), spec);
  const initialRequests = [`GET ${origin}/`, `GET ${origin}/test.js`];
  assert.deepEqual(requests, initialRequests);

  await search.fill('retained-ROW-0');
  assert.deepEqual(await rowButtons.allTextContents(), [first, second].map(rowButtonName));
  assert.deepEqual(await readFigure(), spec);
  await search.fill(second);
  assert.deepEqual(await rowButtons.allTextContents(), [rowButtonName(second)]);
  assert.ok(await inspector.getByText('Brak identyfikatora regionu', { exact: false }).isVisible());
  await inspector.getByRole('button', { name: rowButtonName(second), exact: true }).click();
  assert.deepEqual(JSON.parse((await page.getByTestId('fixture-inspected').textContent())!), missingRegion);
  assert.deepEqual(await readFigure(), spec);

  await search.fill('Unknown region');
  assert.equal(await noMatch.textContent(), 'Żaden niedopasowany wiersz nie ma pasującego ID.');
  assert.equal(await rowButtons.count(), 0);
  await assertPanels();
  assert.deepEqual(await readFigure(), spec);

  await inspector.getByRole('button', { name: 'Wyczyść wyszukiwanie', exact: true }).click();
  assert.equal(await search.inputValue(), '');
  assert.equal(await noMatch.count(), 0);
  assert.deepEqual(await rowButtons.allTextContents(), [first, other, second].map(rowButtonName));
  assert.ok(await inspector.getByText('Brak dokładnie pasującej geometrii dla "Unknown region"', { exact: false }).isVisible());
  await assertPanels();
  assert.deepEqual(await readFigure(), spec);
  assert.deepEqual(requests, initialRequests);
});
