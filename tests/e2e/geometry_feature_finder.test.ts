import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { compile } from 'tailwindcss';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import text from '../../config/ui/geometry-layers.json';
import { validateGeometryLayer, type GeometryLayerRecord } from '../../shared/geography';
import { resolveChromium } from '../helpers/browser';

const ownerId = 'local-layer-reviewer';
const geometryList = '/api/workbench/geometry-layers';

function retainedVersion(revision: string, features: [id: string, name: string][], approved: boolean): GeometryLayerRecord {
  const document = validateGeometryLayer({
    version: 'workbench-geometry-1',
    key: 'test-meadow',
    name: 'Granice łąk',
    description: 'Przykładowe granice do testu wyszukiwania.',
    coordinateReferenceSystem: 'OGC:CRS84',
    coordinatePrecisionDegrees: null,
    source: {
      url: 'https://example.invalid/meadow/' + revision,
      title: 'Granice łąk · ' + revision,
      publisher: 'Dane testowe',
      license: 'Przykład',
      retrievedAt: '2026-01-01',
      sourceRecordId: revision,
      upstreamSha256: null,
    },
    features: features.map(([id, name]) => ({
      id, name, geometry: { type: 'Polygon', coordinates: [[[1, 1], [3, 1], [2, 2], [1, 1]]] },
    })),
  });
  const contentHash = canonicalHash(document);
  return {
    id: `geometry-${contentHash}-${canonicalHash(ownerId).slice(0, 10)}`,
    document, contentHash, ownerId,
    visibility: approved ? 'shared_aggregate' : 'private',
    approvalState: approved ? 'APPROVED' : 'PROPOSED',
    approvedHash: approved ? contentHash : null,
    approvedBy: approved ? ownerId : null,
    approvedAt: approved ? '2026-02-01T10:00:00Z' : null,
  };
}

test('mounted geometry finder keeps exact retained IDs and the selected version without writes', { timeout: 90_000 }, async t => {
  // Synthetic versions with the same layer key and name, overlapping identifiers and similar source labels.
  const earlier = retainedVersion('pierwsza wersja', [
    ['PL-007', 'Łąka Północna'], ['PL-0070', 'Łąka Zachodnia'], ['PL-040', 'PL-040'],
  ], true);
  const later = retainedVersion('druga wersja', [
    ['PL-0007', 'Łąka Południowa'], ['PL-0070', 'Łąka Wschodnia'], ['PL-041', 'PL-041'],
  ], false);
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const bundle = await build({
    absWorkingDir: root, bundle: true, write: false, jsx: 'automatic', outfile: 'panel.js', conditions: ['style'],
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { loader: 'tsx', sourcefile: 'panel.tsx', resolveDir: root, contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import { AccessProvider, AdmissionGate } from './src/lib/access';
      import { WorkspacePreferencesProvider } from './src/lib/workspace_preferences';
      import { UiLanguageProvider } from './src/lib/ui_text';
      import { workbenchApi } from './src/lib/workbench_client';
      import { GeometryLayers } from './src/components/GeometryLayers';
      import './src/index.css';
      const lang = location.search === '?pl' ? 'pl' : 'en';
      document.documentElement.lang = lang;
      const root = createRoot(document.querySelector('#root'));
      workbenchApi('geometry-layers').then(({ records }) => root.render(
        <MemoryRouter><AccessProvider><AdmissionGate><WorkspacePreferencesProvider>
          <UiLanguageProvider lang={lang}>
            <GeometryLayers records={records} busy={false} act={fn => fn()} onChanged={async () => {}} />
          </UiLanguageProvider>
        </WorkspacePreferencesProvider></AdmissionGate></AccessProvider></MemoryRouter>
      ));
    ` },
  });
  const styles = bundle.outputFiles.find(file => file.path.endsWith('/panel.css'))!;
  const panelSource = await readFile(join(root, 'src/components/GeometryLayers.tsx'), 'utf8');
  const classes = Array.from(panelSource.matchAll(/className="([^"]+)"/g)).flatMap(match => match[1].split(' '));
  const css = (await compile(styles.text)).build(classes);
  const requests: string[] = [], unexpected: string[] = [], pageErrors: Error[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const request = req.method + ' ' + url.pathname;
    if (request === 'GET /api/auth/config' || request === 'GET /api/auth/me') {
      const body = url.pathname.endsWith('/config') ? { mode: 'local' }
        : { principal: { id: ownerId, roles: [] }, capabilities: ['dataset.approve'] };
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    }
    if (url.pathname.startsWith('/api/')) requests.push(request);
    if (request === 'GET ' + geometryList) return res.writeHead(200, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    }).end(JSON.stringify({ records: [later, earlier] }));
    if (request === 'GET /workbench') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/panel.css"><main id="root" class="field-page"></main><script src="/panel.js"></script>',
    );
    if (request === 'GET /favicon.ico') return res.writeHead(204).end();
    if (request === 'GET /panel.css') return res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    if (request === 'GET /panel.js') {
      const script = bundle.outputFiles.find(file => file.path.endsWith('/panel.js'))!;
      return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script.contents);
    }
    unexpected.push(request);
    return res.writeHead(404).end();
  });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const browser = await chromium.launch({ executablePath: resolveChromium() });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin === origin) return route.continue();
      unexpected.push(request.method() + ' ' + request.url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7_000);
    page.on('pageerror', error => pageErrors.push(error));
    const screenshots = process.env.WATCHDOG_GEOMETRY_ARTIFACTS;
    if (screenshots) await mkdir(screenshots, { recursive: true });

    for (const [index, lang] of (['pl', 'en'] as const).entries()) {
      const labels = text.languages[lang];
      await page.goto(origin + '/workbench?' + lang);
      await page.getByText(labels.summary, { exact: true }).click();
      const version = page.getByLabel(labels.review_version, { exact: true });
      const review = page.getByRole('region', { name: labels.boundary_review, exact: true });
      const search = review.getByRole('searchbox', { name: labels.feature_filter, exact: true });
      const clear = review.getByRole('button', { name: labels.clear_feature_filter, exact: true });
      const reviewed = review.getByRole('checkbox', { name: labels.review_check, exact: true });
      const shared = review.getByRole('checkbox', { name: labels.share, exact: true });
      const ids = () => review.locator('tbody td:first-child').allTextContents();
      async function expectVersion(record: GeometryLayerRecord, expectedIds: string[]) {
        assert.equal(await version.inputValue(), record.id);
        assert.deepEqual(await ids(), expectedIds);
        await review.getByText(record.contentHash, { exact: false }).waitFor();
      }

      assert.equal(await search.count(), 0);
      await version.selectOption(earlier.id);
      await review.getByText(labels.ids_summary, { exact: true }).click();
      await expectVersion(earlier, ['PL-007', 'PL-0070', 'PL-040']);
      assert.ok(await shared.isChecked());
      const updateSharing = review.getByRole('button', { name: labels.update_sharing, exact: true });
      assert.ok(await updateSharing.isDisabled());
      await reviewed.check();
      await search.fill(' pl-007 ');
      await expectVersion(earlier, ['PL-007', 'PL-0070']);
      assert.ok(await updateSharing.isEnabled());
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        review.getByRole('button', { name: labels.download, exact: true }).click(),
      ]);
      assert.deepEqual(JSON.parse(await readFile(await download.path(), 'utf8')), earlier.document);

      // Lowercase and Unicode normalization apply only to matching, never to the rendered IDs and labels.
      await search.fill('ŁA\u0328KA PÓŁ');
      await expectVersion(earlier, ['PL-007']);
      await review.getByRole('cell', { name: 'Łąka Północna', exact: true }).waitFor();
      if (screenshots && lang === 'pl') await page.screenshot({ path: join(screenshots, '01-wynik.png') });

      await version.selectOption(later.id);
      assert.equal(await search.inputValue(), 'ŁA\u0328KA PÓŁ');
      const status = review.getByRole('status');
      assert.equal(await status.textContent(), labels.feature_no_match);
      await expectVersion(later, []);
      assert.equal(await reviewed.isChecked(), false);
      assert.equal(await shared.isChecked(), false);
      assert.ok(await review.getByRole('button', { name: labels.approve, exact: true }).isDisabled());
      if (screenshots && lang === 'pl') await page.screenshot({ path: join(screenshots, '02-brak-dopasowania.png') });
      await clear.click();
      assert.equal(await search.inputValue(), '');
      assert.ok(await search.evaluate(input => input === document.activeElement));
      assert.equal(await status.textContent(), '');
      await expectVersion(later, ['PL-0007', 'PL-0070', 'PL-041']);
      if (screenshots && lang === 'pl') await page.screenshot({ path: join(screenshots, '03-po-wyczyszczeniu.png') });

      await search.fill('PL-041');
      await expectVersion(later, ['PL-041']);
      await search.fill('pl-0070');
      await expectVersion(later, ['PL-0070']);
      await review.getByRole('cell', { name: 'Łąka Wschodnia', exact: true }).waitFor();
      await version.selectOption(earlier.id);
      await expectVersion(earlier, ['PL-0070']);
      await review.getByRole('cell', { name: 'Łąka Zachodnia', exact: true }).waitFor();
      await clear.click();
      await expectVersion(earlier, ['PL-007', 'PL-0070', 'PL-040']);
      assert.deepEqual(requests, Array(index + 1).fill('GET ' + geometryList));
    }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
});
