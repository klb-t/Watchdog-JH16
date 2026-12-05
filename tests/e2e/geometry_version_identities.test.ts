import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import ui from '../../config/ui/geometry-layers.json';
import workbenchUi from '../../config/ui/workbench-shared.json';
import { validateGeometryLayer, type GeometryLayerRecord } from '../../shared/geography';
import { fillText } from '../../shared/ui_text';
import { resolveChromium } from '../helpers/browser';

const origin = 'http://127.0.0.1';
const geometryList = '/api/workbench/geometry-layers';
const ownerId = 'local-layer-reviewer';
const name = 'Granice łąk';

function retainedVersion(variant: 'A' | 'B', visibility: GeometryLayerRecord['visibility']): GeometryLayerRecord {
  const document = validateGeometryLayer({
    version: 'workbench-geometry-1', key: 'test-meadow', name,
    description: 'Przykładowe granice na danych testowych.',
    coordinateReferenceSystem: 'OGC:CRS84', coordinatePrecisionDegrees: null,
    source: {
      url: 'https://example.invalid/meadow', title: 'Granice łąk', publisher: 'Dane testowe',
      license: 'Przykład', retrievedAt: '2026-01-01', sourceRecordId: 'test-meadow', upstreamSha256: null,
    },
    features: [
      { id: 'PL-007', name: `Łąka centralna ${variant}` },
      { id: `PL-040-${variant}`, name: `Łąka północna ${variant}` },
    ].map(feature => ({ ...feature, geometry: { type: 'Polygon', coordinates: [[[1, 1], [3, 1], [2, 2], [1, 1]]] } })),
  });
  // Synthetic hashes intentionally share the prefix previously displayed in the chooser.
  const contentHash = '0123456789ab' + canonicalHash(document).slice(12);
  return {
    id: `geometry-${contentHash}-${canonicalHash(ownerId).slice(0, 10)}`,
    document, contentHash, ownerId, visibility, approvalState: 'APPROVED',
    approvedHash: contentHash, approvedBy: ownerId, approvedAt: '2026-02-01T10:00:00Z',
  };
}

test('the geometry chooser distinguishes same-name retained versions with matching hash prefixes', { timeout: 45_000 }, async t => {
  const first = retainedVersion('A', 'shared_aggregate');
  const second = retainedVersion('B', 'private');
  const records = [first, second];
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.contentHash, second.contentHash);
  assert.equal(first.contentHash.slice(0, 12), second.contentHash.slice(0, 12));

  const { outputFiles } = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import {createRoot} from 'react-dom/client';
    import {MemoryRouter} from 'react-router-dom';
    import { AccessProvider, AdmissionGate } from './src/lib/access';
    import {WorkspacePreferencesProvider} from './src/lib/workspace_preferences';
    import {UiLanguageProvider} from './src/lib/ui_text';
    import {workbenchApi} from './src/lib/workbench_client';
    import {GeometryLayers} from './src/components/GeometryLayers';
    const root = createRoot(document.querySelector('main'));
    workbenchApi('geometry-layers').then(({records}) => root.render(
      <MemoryRouter><AccessProvider><AdmissionGate><WorkspacePreferencesProvider>
        <UiLanguageProvider lang={document.documentElement.lang}>
          <GeometryLayers records={records} busy={false} act={fn => fn()} onChanged={async () => {}}/>
        </UiLanguageProvider>
      </WorkspacePreferencesProvider></AdmissionGate></AccessProvider></MemoryRouter>
    ));
  ` }, bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  const script = outputFiles[0].text;
  const stylesheet = new URL('../../src/index.css', import.meta.url);
  const css = await compile(await readFile(stylesheet, 'utf8'), {
    base: fileURLToPath(new URL('.', stylesheet)), onDependency: () => {},
  });
  const styles = css.build(new Scanner({ sources: [] }).scanFiles([{ content: script, extension: 'js' }]));

  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());
  for (const language of ['pl', 'en'] as const) {
    await t.test(language, async subtest => {
      const page = await browser.newPage({
        locale: language, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
      });
      subtest.after(() => page.close());
      page.setDefaultTimeout(7500);
      const gets: string[] = [], writes: string[] = [], unexpected: string[] = [], pageErrors: Error[] = [];
      page.on('pageerror', error => pageErrors.push(error));
      await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url()), path = url.pathname + url.search;
        if (request.method() !== 'GET') {
          writes.push(`${request.method()} ${request.url()}`);
        } else if (url.origin === origin) {
          switch (path) {
            case '/': return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
              <html lang="${language}"><meta name="viewport" content="width=device-width, initial-scale=1">
              <link rel="stylesheet" href="/styles.css"><main class="field-page"></main><script src="/mount.js"></script></html>` });
            case '/styles.css': return route.fulfill({ contentType: 'text/css', body: styles });
            case '/mount.js': return route.fulfill({ contentType: 'text/javascript', body: script });
            case '/api/auth/config': return route.fulfill({ json: { mode: 'local' } });
            case '/api/auth/me': return route.fulfill({ json: {
              principal: { id: ownerId, roles: [] }, capabilities: ['dataset.approve'],
            } });
            case geometryList:
              gets.push(path);
              return route.fulfill({ json: { records } });
          }
        }
        unexpected.push(`${request.method()} ${request.url()}`);
        return route.abort();
      });

      await page.goto(origin);
      const labels = ui.languages[language];
      await page.getByText(labels.summary, { exact: true }).click();
      const picker = page.getByRole('combobox', { name: labels.review_version, exact: true });
      const review = page.getByRole('region', { name: labels.boundary_review, exact: true });
      const finder = review.getByRole('searchbox', { name: labels.feature_filter, exact: true });
      const checked = review.getByRole('checkbox', { name: labels.review_check, exact: true });
      const shared = review.getByRole('checkbox', { name: labels.share, exact: true });
      const updateSharing = review.getByRole('button', { name: labels.update_sharing, exact: true });
      const approval = workbenchUi.languages[language].approval_approved;
      const choices = records.map(record => picker.getByRole('option', {
        name: `${name} · ${approval} · ${record.id}`, exact: true,
      }));
      const shots = language === 'pl' ? process.env.WD_GEOMETRY_VERSION_SHOTS : undefined;

      for (const [index, record] of records.entries()) {
        await picker.click();
        for (const choice of choices) {
          await choice.waitFor();
          assert.equal(await choice.count(), 1);
          assert.ok(await choice.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
        }
        if (shots && index === 0) await page.screenshot({ path: join(shots, 'wybor.png') });
        await choices[index].click();
        const idLine = fillText(ui, language, 'version_id_line', { id: record.id });
        const hashLine = fillText(ui, language, 'hash_line', {
          hash: record.contentHash, by: record.approvedBy!, at: record.approvedAt!,
        });
        const identity = review.getByText(idLine);
        await identity.waitFor();
        assert.equal(await identity.innerText(), idLine + '\n' + hashLine);
        assert.equal(await picker.inputValue(), record.id);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        assert.equal(await checked.isChecked(), false);
        assert.equal(await shared.isChecked(), record.visibility === 'shared_aggregate');
        assert.ok(await updateSharing.isDisabled());

        if (index === 0) await review.getByText(labels.ids_summary, { exact: true }).click();
        await finder.waitFor();
        const rows = await review.locator('tbody tr').all();
        const cells = await Promise.all(rows.map(row => row.getByRole('cell').allTextContents()));
        assert.deepEqual(cells, record.document.features.map(feature => [feature.id, feature.name, feature.geometry.type]));
        if (shots) await page.screenshot({ path: join(shots, index === 0 ? 'wersja-a.png' : 'wersja-b.png') });
        if (index === 0) {
          await checked.check();
          assert.ok(await updateSharing.isEnabled());
        }
      }

      await finder.fill('PL-007');
      assert.deepEqual(await review.locator('tbody td:first-child').allTextContents(), ['PL-007']);
      await review.getByRole('cell', { name: 'Łąka centralna B', exact: true }).waitFor();
      assert.deepEqual(gets, [geometryList]);
      assert.deepEqual(writes, []);
      assert.deepEqual(unexpected, []);
      assert.deepEqual(pageErrors, []);
    });
  }
});
