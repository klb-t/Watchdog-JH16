import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import catalog from '../../config/source-access.json';
import ui from '../../config/ui/source-access.json';
import { resolveChromium } from '../helpers/browser';

const sources = catalog.sources.filter(entry => ['arxiv', 'pubchem'].includes(entry.id));
function overview() {
  const rows = sources.map((entry, i) => ({
    source: { entry, adapter: null }, sourceHash: String(i).repeat(64), access: null,
    accessState: 'unreviewed', acquisition: 'not_implemented', draftCount: 2,
    activity: { requests: 0, failed: 0, successful: 0, lastAttempt: null, lastSuccess: null, lastError: null },
  }));
  return { rows, profile: { ...catalog, contentHash: 'a'.repeat(64) }, generatedAt: '2026-01-01T00:00:00Z',
    stats: { total: rows.length, implemented: 0, candidates: rows.length, withData: 0, documentedApi: 0,
      unreviewedTerms: 0, drafts: 4, access: { unreviewed: rows.length }, acquisition: { not_implemented: rows.length } } };
}
const uuid = (number: number) => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
const revision = (number: number, scope: string) => ({
  id: uuid(number), createdAt: '2026-01-10T00:00:00Z', contentHash: String(number).padStart(64, '0'),
  decision: { status: 'unreviewed', basis: scope + ' assessment ' + number, reference: 'Fictional reference ' + number },
});
const draft = (number: number) => ({
  id: uuid(number), createdAt: '2026-01-' + number + 'T09:00:00Z', sent: false,
  text: 'Fictional unsent draft ' + number + '\r\nŁąka · "exact bytes"\n  \n',
});
function historyPage(scope: string, revisions: number[], drafts: number[], nextHistory: number | null, nextDraft: number | null) {
  return { history: revisions.map(n => revision(n, scope)), drafts: drafts.map(draft),
    moreHistory: nextHistory !== null, moreDrafts: nextDraft !== null,
    nextHistoryCursor: nextHistory === null ? null : uuid(nextHistory),
    nextDraftCursor: nextDraft === null ? null : uuid(nextDraft) };
}

test('source-access history keeps its independent positions, permits exact local downloads and resets private pages', async t => {
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import { AccessBoundary, AccessProvider, announceSessionChange } from './src/lib/access';
      import { WorkspacePreferencesProvider } from './src/lib/workspace_preferences';
      import { UiLanguageProvider } from './src/lib/ui_text';
      import { SourceAccess } from './src/pages/SourceAccess';
      function Mount() {
        return <UiLanguageProvider lang={location.search === '?pl' ? 'pl' : 'en'}><AccessProvider>
          <button type="button" onClick={announceSessionChange}>Switch test session</button>
          <AccessBoundary capability="provider.view"><SourceAccess /></AccessBoundary>
        </AccessProvider></UiLanguageProvider>;
      }
      createRoot(document.querySelector('#root')).render(<MemoryRouter><WorkspacePreferencesProvider>
        <Mount /></WorkspacePreferencesProvider></MemoryRouter>);
    ` } });
  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());
  for (const language of ['en', 'pl'] as const) {
    const labels = ui.languages[language];
    const page = await browser.newPage({ acceptDownloads: true });
    page.setDefaultTimeout(10_000);
    const origin = 'http://127.0.0.1', requests: string[] = [], unexpected: string[] = [];
    let owner = 'first-owner', initialFailed = false;
    const failed = new Set<string>();
    let hold: { pending: Promise<void>; started: () => void } | undefined;
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || request.method() !== 'GET') {
        unexpected.push(request.method() + ' ' + request.url());
        return route.abort();
      }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/test.js"></script>' });
      if (url.pathname === '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
      if (url.pathname === '/api/auth/config') return route.fulfill({ json: { mode: 'accounts' } });
      if (url.pathname === '/api/auth/me') {
        return route.fulfill({ json: { principal: { id: owner, roles: [] }, capabilities: ['provider.view'] } });
      }
      if (url.pathname === '/api/source-access') return route.fulfill({ json: overview() });
      const match = /^\/api\/source-access\/(pubchem|arxiv)\/history$/.exec(url.pathname);
      if (!match) return route.fulfill({ status: 404, json: {} });
      const scope = owner + '/' + match[1];
      requests.push(scope + url.search);
      if (hold && url.search) {
        const active = hold;
        hold = undefined;
        active.started();
        await active.pending;
        return route.fulfill({ json: historyPage(scope + '/late', [94], [95], null, null) });
      }
      if (!url.search) {
        if (!initialFailed) {
          initialFailed = true;
          return route.fulfill({ status: 503, json: { message: 'initial read unavailable' } });
        }
        return route.fulfill({ json: historyPage(scope, [1], [11], 1, 11) });
      }
      const history = url.search === '?historyCursor=' + uuid(1), drafts = url.search === '?draftCursor=' + uuid(11);
      if (!history && !drafts) return route.fulfill({ status: 400, json: { message: 'unexpected cursor' } });
      if (!failed.has(url.search)) {
        failed.add(url.search);
        return route.fulfill({ status: 503, json: { message: history ? 'assessment read unavailable' : 'draft read unavailable' } });
      }
      // The untouched stream returns its own first page. Neither its rows nor its cursor belong to this continuation.
      return route.fulfill({ json: history ? historyPage(scope, [1, 2], [90], null, 90)
        : historyPage(scope, [99], [11, 12], 99, null) });
    });
    await page.goto(origin + '/?' + language);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const select = async (id: string) => {
      await page.getByTestId('source-card-' + id).getByRole('button').click();
      await page.getByText(labels.label_history, { exact: true }).click();
    };
    const assessment = (n: number, scope = 'first-owner/pubchem') =>
      page.getByText(revision(n, scope).decision.basis, { exact: true });
    const errors = (reason: string) => page.getByRole('alert').filter({ hasText: reason });
    const moreHistory = button(labels.load_more_assessments), moreDrafts = button(labels.load_more_drafts);
    const downloads = button(labels.label_download_draft);
    await select('pubchem');
    await errors('initial read unavailable').waitFor();
    await button(labels.retry_history).click();
    await assessment(1).waitFor();
    assert.equal(await downloads.count(), 1);
    await moreHistory.click();
    await errors(labels.page_load_failed.replace('{reason}', 'assessment read unavailable')).waitFor();
    assert.ok(await assessment(1).isVisible());
    await moreDrafts.click();
    await errors(labels.page_load_failed.replace('{reason}', 'draft read unavailable')).waitFor();
    assert.equal(await downloads.count(), 1);
    await moreHistory.click();
    await assessment(2).waitFor();
    assert.equal(await assessment(1).count(), 1);
    assert.equal(await downloads.count(), 1);
    assert.equal(await moreHistory.count(), 0);
    await moreDrafts.click();
    await downloads.nth(1).waitFor();
    assert.equal(await downloads.count(), 2);
    assert.equal(await assessment(99).count(), 0);
    assert.equal(await moreDrafts.count(), 0);
    assert.equal(await moreHistory.count(), 0);
    assert.deepEqual(requests.map(s => s.replace('first-owner/pubchem', '')), [
      '', '', '?historyCursor=' + uuid(1), '?draftCursor=' + uuid(11),
      '?historyCursor=' + uuid(1), '?draftCursor=' + uuid(11),
    ]);
    const [download] = await Promise.all([page.waitForEvent('download'), downloads.nth(1).click()]);
    assert.equal(download.suggestedFilename(), 'source-request-pubchem-' + uuid(12) + '.txt');
    const stream = await download.createReadStream();
    assert.ok(stream);
    const bytes: Buffer[] = [];
    for await (const chunk of stream) bytes.push(Buffer.from(chunk));
    assert.deepEqual(Buffer.concat(bytes), Buffer.from(draft(12).text));

    await button(labels.label_close).click();
    await select('pubchem');
    await assessment(1).waitFor();
    for (const change of ['source', 'session']) {
      let release!: () => void, started!: () => void;
      const requestStarted = new Promise<void>(resolve => { started = resolve; });
      hold = { started, pending: new Promise<void>(resolve => { release = resolve; }) };
      await moreHistory.click();
      await requestStarted;
      if (change === 'source') await button(labels.label_close).click();
      else { owner = 'second-owner'; await button('Switch test session').click(); }
      await select('arxiv');
      const currentScope = owner + '/arxiv';
      await assessment(1, currentScope).waitFor();
      const received = page.waitForResponse(r => r.url().endsWith('?historyCursor=' + uuid(1)));
      release();
      await received;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.ok(await assessment(1, currentScope).isVisible());
      assert.equal(await page.getByText(/\/late assessment 94/).count(), 0);
      assert.equal(await downloads.count(), 1);
      assert.ok(await moreHistory.isEnabled());
    }
    assert.deepEqual(unexpected, []);
    await page.close();
  }
});
