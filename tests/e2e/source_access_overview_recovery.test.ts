import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import catalog from '../../config/source-access.json';
import ui from '../../config/ui/source-access.json';
import { SourceAccessProfileSchema, type AccessRevision, type SourceAccessOverview, type SourceAccessRow } from '../../shared/source_access';
import { resolveChromium } from '../helpers/browser';

const profile = { ...SourceAccessProfileSchema.parse(catalog), contentHash: 'a'.repeat(64) };
const generatedAt = '2026-01-01T00:00:00Z';

// Committed catalog entries, with labelled local overview and history responses.
function overview(...sourceIds: string[]): SourceAccessOverview {
  const rows = sourceIds.map((id): SourceAccessRow => {
    const entry = profile.sources.find(source => source.id === id);
    assert.ok(entry, id);
    return {
      source: { entry, adapter: null }, sourceHash: 'b'.repeat(64), custom: false, access: null,
      accessState: 'unreviewed', acquisition: 'not_implemented', draftCount: 0,
      activity: { requests: 0, failed: 0, successful: 0, lastAttempt: null, lastSuccess: null, lastError: null },
    };
  });
  return {
    rows, profile, generatedAt,
    stats: {
      total: rows.length, candidates: rows.length, implemented: 0, documentedApi: 0, unreviewedTerms: 0, withData: 0, drafts: 0,
      access: { unreviewed: rows.length, permission_needed: 0, requested: 0, permitted: 0, denied: 0, expired: 0, stale: 0 },
      acquisition: { not_implemented: rows.length, profile_default: 0, permitted: 0, held: 0 },
    },
  };
}

const original = overview('arxiv', 'pubchem');
const [arxiv] = original.rows;
const uuid = (number: number) => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
const basis = (number: number) => `Local fixture assessment ${number}`;
function historyPage(number: number, next: number | null) {
  const revision: AccessRevision = {
    id: uuid(number), sourceId: arxiv.source.entry.id, sourceHash: arxiv.sourceHash, source: arxiv.source,
    previousId: next === null ? null : uuid(next), contentHash: String(number).padStart(64, '0'), createdAt: generatedAt,
    decision: { status: 'unreviewed', scope: 'catalog_only', basis: basis(number), reference: 'Local test fixture', validUntil: null },
  };
  return { history: [revision], drafts: [], nextHistoryCursor: next === null ? null : uuid(next), nextDraftCursor: null };
}

test('Source Access recovers overview reads without writes and keeps filters, selection and history scoped', async t => {
  const bundle = await build({
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client';
      import { BrowserRouter, Route, Routes } from 'react-router-dom';
      import { AccessBoundary, AccessProvider, announceSessionChange } from './src/lib/access';
      import { WorkspacePreferencesProvider } from './src/lib/workspace_preferences';
      import { UiLanguageProvider } from './src/lib/ui_text';
      import { SourceAccess } from './src/pages/SourceAccess';
      function Mount() {
        return <WorkspacePreferencesProvider><UiLanguageProvider lang={location.search === '?pl' ? 'pl' : 'en'}><AccessProvider>
            <button type="button" onClick={announceSessionChange}>Switch test principal</button>
            <Routes><Route path="/source-access" element={<AccessBoundary capability="provider.view"><SourceAccess /></AccessBoundary>} /></Routes>
        </AccessProvider></UiLanguageProvider></WorkspacePreferencesProvider>;
      }
      createRoot(document.querySelector('#root')).render(<BrowserRouter><Mount /></BrowserRouter>);
    ` },
  });
  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());

  for (const language of ['en', 'pl'] as const) {
    await t.test(language, async t => {
      const labels = ui.languages[language];
      const page = await browser.newPage({ serviceWorkers: 'block' });
      page.setDefaultTimeout(5_000);
      const origin = 'http://127.0.0.1';
      const overviewPath = '/api/source-access', historyPath = overviewPath + '/arxiv/history';
      const failed = { status: 503, json: { message: 'Local fixture overview unavailable' } };
      let releaseFirstRead!: () => void, releaseLateRead!: () => void;
      const firstRead = new Promise<void>(resolve => { releaseFirstRead = resolve; });
      const lateRead = new Promise<void>(resolve => { releaseLateRead = resolve; });
      t.after(() => { releaseFirstRead(); releaseLateRead(); return page.close(); });
      const replies = [
        async () => { await firstRead; return failed; },
        () => ({ json: original }),
        () => failed,
        () => ({ json: original }),
        () => ({ json: overview('pubchem') }),
        () => ({ json: overview() }),
        async () => { await lateRead; return { json: original }; },
        () => ({ json: overview('europe_pmc') }),
      ];
      const requests: string[] = [];
      const unexpected: string[] = [];
      let overviewGets = 0;
      let sessionReads = 0;
      await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin === origin && request.method() === 'GET') {
          if (url.pathname === '/source-access') return route.fulfill({
            contentType: 'text/html', body: '<div id="root"></div><script src="/test.js"></script>',
          });
          if (url.pathname === '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
          if (url.pathname === '/api/auth/config') return route.fulfill({ json: { mode: 'accounts' } });
          if (url.pathname === '/api/auth/me') return route.fulfill({ json: {
            principal: { id: 'local-fixture-' + ++sessionReads, roles: [] }, capabilities: ['provider.view', 'run.create'],
          } });
          requests.push(url.pathname + url.search);
          if (url.pathname === overviewPath && !url.search) {
            const reply = replies[overviewGets++];
            if (reply) return route.fulfill(await reply());
          }
          if (url.pathname === historyPath) {
            if (!url.search) return route.fulfill({ json: historyPage(3, 2) });
            if (url.search === '?historyCursor=' + uuid(2)) return route.fulfill({ json: historyPage(2, 1) });
            if (url.search === '?historyCursor=' + uuid(1)) return route.fulfill({ json: historyPage(1, null) });
          }
        }
        unexpected.push(request.method() + ' ' + request.url());
        return route.abort();
      });

      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const message = (value: string) => page.getByText(value, { exact: true });
      const card = (id: string) => page.getByTestId('source-card-' + id);
      const detail = page.getByTestId('source-detail');
      const alert = page.getByRole('alert').filter({
        hasText: labels.overview_load_failed.replace('{reason}', failed.json.message),
      });
      const retry = button(labels.overview_retry), refresh = button(labels.label_refresh);
      const search = page.getByRole('textbox', { name: labels.label_search, exact: true });
      const family = page.getByRole('combobox', { name: labels.label_family, exact: true });
      const empty = message(labels.overview_empty);

      await page.goto(origin + '/source-access?' + language);
      await message(labels.overview_loading).waitFor();
      assert.equal(await empty.count(), 0);
      releaseFirstRead();
      await alert.waitFor();
      assert.equal(overviewGets, 1);
      assert.equal(await empty.count(), 0);
      await retry.click();
      await card('arxiv').waitFor();
      assert.equal(overviewGets, 2);

      const filter = arxiv.source.entry.id;
      await search.fill(filter);
      await family.selectOption(arxiv.source.entry.family);
      await card('arxiv').getByRole('button').click();
      await detail.getByText(labels.label_history, { exact: true }).click();
      await message(basis(3)).waitFor();
      await button(labels.load_more_assessments).click();
      await message(basis(2)).waitFor();

      await refresh.click();
      await alert.waitFor();
      assert.equal(overviewGets, 3);
      assert.ok(await detail.getByRole('heading', { name: arxiv.source.entry.label }).isVisible());
      assert.ok(await message(basis(2)).isVisible());
      await retry.click();
      await retry.waitFor({ state: 'hidden' });
      await refresh.waitFor();
      await button(labels.load_more_assessments).click();
      await message(basis(1)).waitFor();
      assert.equal(overviewGets, 4);
      assert.ok(await message(basis(2)).isVisible());

      await refresh.click();
      await message(labels.overview_source_removed.replace('{source}', arxiv.source.entry.label)).waitFor();
      assert.equal(overviewGets, 5);
      assert.equal(await detail.count(), 0);
      assert.equal(await search.inputValue(), filter);
      assert.equal(await family.inputValue(), arxiv.source.entry.family);
      assert.ok(await message(labels.label_empty).isVisible());
      assert.equal(await empty.count(), 0);
      await refresh.click();
      await empty.waitFor();
      assert.equal(overviewGets, 6);

      const started = page.waitForRequest(request => request.url() === origin + overviewPath);
      await refresh.click();
      await started;
      await button('Switch test principal').click();
      await card('europe_pmc').waitFor();
      const late = page.waitForResponse(response => response.url() === origin + overviewPath);
      releaseLateRead();
      assert.equal(await (await late).finished(), null);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.ok(await card('europe_pmc').isVisible());
      assert.equal(await card('arxiv').count(), 0);
      assert.equal(await detail.count(), 0);
      assert.equal(await search.inputValue(), '');
      assert.equal(await family.inputValue(), '');
      assert.equal(overviewGets, 8);
      assert.equal(sessionReads, 2);
      assert.deepEqual(requests, [
        overviewPath, overviewPath, historyPath, historyPath + '?historyCursor=' + uuid(2),
        overviewPath, overviewPath, historyPath + '?historyCursor=' + uuid(1),
        overviewPath, overviewPath, overviewPath, overviewPath,
      ]);
      assert.deepEqual(unexpected, [], 'Every request was a permitted local GET; no assessment or draft was posted');
    });
  }
});
