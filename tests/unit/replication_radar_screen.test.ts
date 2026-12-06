import { test, type TestContext } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Children, createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { WorkspacePreferencesProvider } from '../../src/lib/workspace_preferences';
import { fillText, UiBundleSchema } from '../../shared/ui_text';
import { UiLanguageProvider } from '../../src/lib/ui_text';
import bundle from '../../config/ui/replication-radar.json';
import radarConfig from '../../config/replication/radar.json';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { resolveChromium } from '../helpers/browser';
import { ReplicationRadar, RadarPageStatus, RadarResultView, RadarLoadErrorView, readRadarResponse, startRadarLoad, loadErrorKey, type RadarResponse } from '../../src/pages/ReplicationRadar';
import { useUiText } from '../../src/lib/ui_text';
import type { PaperRecord } from '../../shared/automation';
import { buildReplicationRadarRouter } from '../../backend/watchdog_api/services/replication_radar_routes';

const render = (lang: 'pl' | 'en') => renderToStaticMarkup(createElement(MemoryRouter, null,
  createElement(WorkspacePreferencesProvider, null,
    createElement(UiLanguageProvider, { lang }, createElement(ReplicationRadar)))));

test('replication radar interface bundle is valid and has the same keys in Polish and English', () => {
  assert.equal(UiBundleSchema.safeParse(bundle).success, true);
  assert.deepEqual(Object.keys(bundle.languages.pl).sort(), Object.keys(bundle.languages.en).sort());
});

test('disabled profile renders only the disabled notice and configured open vector, with no fabricated queue', () => {
  assert.equal(radarConfig.enabled, false);
  const html = render('pl');
  assert.ok(html.includes(bundle.languages.pl.disabled_title));
  assert.ok(html.includes(bundle.languages.pl.disabled_body));
  assert.ok(html.includes(bundle.languages.pl.queue_not_configured));
  for (const dimension of radarConfig.dimensions) assert.ok(html.includes(bundle.languages.pl[`dimension_${dimension.id}` as keyof typeof bundle.languages.pl]));
  assert.ok(!html.includes('data-testid="radar-candidate"'));
});

test('disabled notice is available in Polish and English and the rendered language changes', () => {
  const pl = render('pl'), en = render('en');
  assert.ok(pl.includes(bundle.languages.pl.disabled_title));
  assert.ok(en.includes(bundle.languages.en.disabled_title));
  assert.ok(pl.includes(bundle.languages.pl.intro));
  assert.ok(en.includes(bundle.languages.en.intro));
  assert.notEqual(pl, en);
});

// ---- v3: the page over the real router contract (synthetic result below; no request is made) ----
const noop = () => {};
const handlers = (log: string[]) => ({ start: () => log.push('start'), result: () => log.push('result'), error: () => log.push('error'), end: () => log.push('end') });

test('disabled radar: no data read at all (the loader is never called, not even to be aborted)', () => {
  const log: string[] = []; let calls = 0;
  const cleanup = startRadarLoad(false, async () => { calls++; throw new Error('must not be called'); }, null, handlers(log));
  cleanup();
  assert.equal(calls, 0); assert.deepEqual(log, []);
  // and the shipped profile really is disabled, so the page renders the notice and never a queue
  assert.equal(radarConfig.enabled, false);
});

test('enabled radar: the loader gets the abort signal and the page cursor, the result is delivered, cleanup aborts', async () => {
  const log: string[] = []; const seen: Array<{ signal: AbortSignal; after: string | null | undefined }> = [];
  const response = { candidates: [], sha256: 'a'.repeat(64) } as RadarResponse;
  const cleanup = startRadarLoad(true, async (signal, after) => { seen.push({ signal, after }); return response; }, 'p007', handlers(log));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(log, ['start', 'result', 'end']);
  assert.equal(seen[0].after, 'p007');
  cleanup(); assert.equal(seen[0].signal.aborted, true);
});

test('load errors are mapped to explicit texts (no silent failure)', () => {
  const status = (n: number) => Object.assign(new Error('x'), { status: n });
  assert.equal(loadErrorKey(status(403)), 'error_forbidden'); assert.equal(loadErrorKey(status(401)), 'error_forbidden');
  assert.equal(loadErrorKey(status(404)), 'error_server_disabled'); assert.equal(loadErrorKey(status(413)), 'error_over_budget');
  assert.equal(loadErrorKey(new Error('network')), 'load_error');
  for (const lang of ['pl', 'en'] as const) for (const k of ['error_forbidden', 'error_server_disabled', 'error_over_budget', 'load_error']) assert.ok((bundle.languages[lang] as Record<string, string>)[k], `${lang}.${k}`);
});

test('every text key used by the page exists in both languages', () => {
  const source = fs.readFileSync(new URL('../../src/pages/ReplicationRadar.tsx', import.meta.url), 'utf8');
  const keys = new Set([...source.matchAll(/\bt\('([a-z_]+)'/g)].map(m => m[1]));
  for (const k of ['stop_page_limit', 'stop_time_budget', 'stop_evidence_bytes_budget']) keys.add(k);
  assert.ok(keys.size > 15);
  for (const lang of ['pl', 'en'] as const) for (const k of keys) assert.ok(k in bundle.languages[lang], `${lang}.${k}`);
});

const synthetic: RadarResponse = {
  sha256: 'b'.repeat(64),
  candidates: [{ paperId: 'p001', score: null, dimensions: [
    { id: 'cost', sourceKind: 'observation', status: 'observed', value: 3, uncertainty: { lower: 2, upper: 4 }, provenance: [{ recordId: 'e1:0', responseSha256: 'c'.repeat(64), field: ['replication_cost'] }] },
    { id: 'novelty', sourceKind: 'observation', status: 'missing', value: null, uncertainty: null, provenance: [] }] }],
  stoppedBefore: { paperId: 'p002', reason: 'time_budget' },
  page: { after: null, limit: 500, totalPapers: 3, remainingPapers: 2, processedPapers: 1, complete: false, nextAfter: 'p001', stopReason: 'time_budget', rankingScope: 'this_page_only', evidence: null },
};
function Probe({ result }: { result: RadarResponse }) {
  const { t } = useUiText(bundle);
  return createElement('main', null,
    createElement(RadarPageStatus, { result, loading: false, failed: false, t }),
    createElement(RadarResultView, { result, t, dimension: id => id, onNext: noop }));
}
const renderResult = (lang: 'pl' | 'en', result: RadarResponse) => renderToStaticMarkup(createElement(MemoryRouter, null,
  createElement(WorkspacePreferencesProvider, null, createElement(UiLanguageProvider, { lang }, createElement(Probe, { result })))));

test('a partial page says it is partial, why, how much is left, offers the next page, and keeps missing data and traces explicit', () => {
  for (const lang of ['pl', 'en'] as const) {
    const html = renderResult(lang, synthetic), tx = bundle.languages[lang];
    assert.ok(html.includes(tx.partial_title));
    assert.ok(html.includes(tx.stop_time_budget));
    assert.ok(html.includes(tx.next_page));
    assert.ok(html.includes('data-testid="radar-partial"') && html.includes('data-testid="radar-page-summary"'));
    assert.ok(html.includes(tx.missing_value), 'a missing dimension is shown as missing, never as zero');
    assert.ok(html.includes('e1:0') && html.includes('c'.repeat(64)) && html.includes('replication_cost'), 'trace to record, response hash and field');
    assert.ok(html.includes('b'.repeat(64)));
  }
});

test('a complete page shows no partial notice and no next-page button', () => {
  const html = renderResult('pl', { ...synthetic, stoppedBefore: undefined, page: { ...synthetic.page!, complete: true, nextAfter: null, remainingPapers: 0, stopReason: null } });
  assert.ok(!html.includes('data-testid="radar-partial"')); assert.ok(!html.includes(bundle.languages.pl.next_page));
});

function ErrorProbe({ reason }: { reason: unknown }) {
  const { t } = useUiText(bundle);
  return createElement(RadarLoadErrorView, { reason, t, onRetry: noop });
}

test('413 recovery uses only the identified oversized paper and waits for a user choice', async () => {
  const paperId = 'paper/a & b';
  const calls: string[] = [];
  const response = Response.json({ error: 'radar_paper_evidence_over_budget', reason: 'evidence_bytes_budget',
    paperId, hint: 'continue with after=<this paper id>' }, { status: 413 });
  await assert.rejects(readRadarResponse(response), reason => {
    const controls = RadarLoadErrorView({ reason, t: (key, vars) => fillText(bundle, 'en', key, vars), onRetry: () => calls.push('retry'),
      onContinue: after => calls.push(after) });
    const buttons = Children.toArray(controls.props.children)
      .flatMap(node => isValidElement<{ onClick: () => void }>(node) && node.type === 'button' ? [node] : []);
    assert.equal(buttons.length, 2);
    for (const lang of ['pl', 'en'] as const) {
      const localized = RadarLoadErrorView({ reason, t: (key, vars) => fillText(bundle, lang, key, vars), onRetry: noop, onContinue: noop });
      const label = bundle.languages[lang].skip_paper.replace('{id}', 'paper/a &amp; b');
      assert.ok(renderToStaticMarkup(localized).includes(`>${label}</button>`));
    }
    assert.deepEqual(calls, []);
    buttons[0].props.onClick();
    assert.deepEqual(calls, ['retry']);
    buttons[1].props.onClick();
    assert.deepEqual(calls, ['retry', paperId]);
    return true;
  });
  for (const body of [
    { error: 'radar_paper_evidence_over_budget', paperId: null, hint: 'continue with after=other' },
    { error: 'radar_paper_evidence_over_budget', paperId: '' },
    { error: 'other', paperId },
  ]) {
    await assert.rejects(readRadarResponse(Response.json(body, { status: 413 })), reason => {
      const controls = RadarLoadErrorView({ reason, t: key => key, onRetry: noop, onContinue: noop });
      assert.ok(!renderToStaticMarkup(controls).includes('skip_paper'));
      return true;
    });
  }
});

test('API-wide 429 uses the HTTP wait hint without inventing a Radar admission scope or a delay', async () => {
  const body = { error: { code: 'rate_limited', message: 'Too many requests.' } };
  for (const header of ['19', '0', 'invalid', null]) {
    const response = Response.json(body, { status: 429, headers: header === null ? {} : { 'Retry-After': header } });
    await assert.rejects(readRadarResponse(response), reason => {
      assert.equal(loadErrorKey(reason), 'error_concurrency');
      for (const lang of ['pl', 'en'] as const) {
        const html = renderToStaticMarkup(createElement(MemoryRouter, null,
          createElement(WorkspacePreferencesProvider, null, createElement(UiLanguageProvider, { lang }, createElement(ErrorProbe, { reason })))));
        const tx = bundle.languages[lang];
        assert.ok(html.includes(tx.error_concurrency) && html.includes(tx.retry_load));
        if (header === '19' || header === '0') assert.ok(html.includes(tx.retry_after.replace('{seconds}', header)));
        else assert.ok(!html.includes(tx.retry_after.split('{seconds}')[0]));
      }
      return true;
    });
  }
});

test('cancelled screen load ignores a late page even when the underlying read finishes later', async () => {
  let finish!: (value: RadarResponse) => void;
  const pending = new Promise<RadarResponse>(resolve => { finish = resolve; });
  const events: string[] = [];
  const cancel = startRadarLoad(true, () => pending, 'p007', handlers(events));
  cancel();
  finish(synthetic);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['start']);
});

async function mountedRadar(t: TestContext) {
  // Serve just the component in dev mode. Only the test instance has the Radar enabled.
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-radar-view-'));
  const vite = await createServer({ configFile: false, cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    optimizeDeps: { entries: [], include: ['react', 'react/jsx-runtime', 'react-dom/client', 'react-router-dom', 'zod'] } });
  t.after(async () => { await vite.close(); fs.rmSync(cacheDir, { recursive: true, force: true }); });
  await vite.listen();
  const origin = vite.resolvedUrls!.local[0];
  const html = await vite.transformIndexHtml('/radar-test.html', `<div id="root"></div><a href="#root">Outside results</a>
    <script type="module">
      import { createElement as h } from 'react';
      import { createRoot } from 'react-dom/client';
      import { MemoryRouter } from 'react-router-dom';
      import { WorkspacePreferencesProvider } from '/src/lib/workspace_preferences.tsx';
      import { UiLanguageProvider } from '/src/lib/ui_text.ts';
      import { ReplicationRadar } from '/src/pages/ReplicationRadar.tsx';
      const root = createRoot(document.querySelector('#root'));
      window.setRadarEnabled = enabled => root.render(h(MemoryRouter, null, h(WorkspacePreferencesProvider, null,
        h(UiLanguageProvider, { lang: 'en' }, h(ReplicationRadar, { enabled })))));
      window.setRadarEnabled(true);
    </script>`);

  const browser = await chromium.launch({ executablePath: resolveChromium() });
  t.after(() => browser.close());
  return { origin, html, browser };
}

test('keyboard pagination, skip and retry preserve focus and update the live region', async t => {
  const { origin, html, browser } = await mountedRadar(t);
  for (const removed of [false, true]) {
    const page = await browser.newPage();
    const cursors: Array<string | null> = [];
    let release!: () => void;
    const waitForReader = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(origin).origin) return route.abort();
      if (url.pathname === '/radar-test.html') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.pathname !== '/api/replication-radar') return route.continue();
      cursors.push(url.searchParams.get('after'));
      switch (cursors.length) {
        case 1: return route.fulfill({ json: synthetic });
        case 2: return route.fulfill({ status: 413, json: { error: 'radar_paper_evidence_over_budget',
          reason: 'evidence_bytes_budget', paperId: 'p002', hint: 'continue with after=<this paper id>' } });
        case 3: return route.fulfill({ status: 429, headers: { 'Retry-After': '12' },
          json: { error: { code: 'rate_limited', message: 'Too many requests. Please wait a moment and try again.' } } });
        case 4:
          await waitForReader;
          return route.fulfill({ json: { ...synthetic, candidates: [{ ...synthetic.candidates[0], paperId: 'p003' }], stoppedBefore: undefined,
            page: { ...synthetic.page, after: 'p002', complete: true, remainingPapers: 0, nextAfter: null, stopReason: null } } });
        default: return route.abort();
      }
    });
    try {
      await page.goto(origin + 'radar-test.html');
      const tx = bundle.languages.en;
      const status = page.getByRole('status');
      await status.getByText(fillText(bundle, 'en', 'page_summary', { processed: 1, total: 3 })).waitFor();
      const originalStatus = await status.elementHandle();
      const focused = () => page.evaluate(() => document.activeElement?.tagName);
      assert.equal(await focused(), 'BODY');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(':focus').textContent(), tx.next_page);
      await page.keyboard.press('Enter');
      const skip = page.getByRole('button', { name: fillText(bundle, 'en', 'skip_paper', { id: 'p002' }) });
      await skip.waitFor();
      assert.equal(await focused(), 'H1');
      assert.ok(await status.getByText(tx.previous_page_results).isVisible());
      assert.ok(await page.getByRole('heading', { name: 'p001' }).isVisible());
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.ok(await skip.evaluate(button => button === document.activeElement));
      await page.keyboard.press('Enter');
      await page.getByRole('alert').filter({ hasText: tx.retry_after.replace('{seconds}', '12') }).waitFor();
      assert.equal(await focused(), 'H1');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(':focus').textContent(), tx.retry_load);
      await page.keyboard.press('Enter');
      await status.getByText(tx.loading).waitFor();
      assert.equal(await focused(), 'H1');
      const target = removed ? page.locator('summary').first() : page.getByRole('link', { name: 'Outside results' });
      await target.focus();
      assert.ok(await target.evaluate(node => node === document.activeElement));
      release();
      await status.getByText(fillText(bundle, 'en', 'last_page_summary', { processed: 1, total: 3 })).waitFor();
      assert.equal(await focused(), removed ? 'H1' : 'A');
      assert.ok(await originalStatus!.evaluate(node => node.isConnected));
      assert.deepEqual(cursors, [null, 'p001', 'p002', 'p002']);
    } finally { release(); await page.close(); }
  }
});

test('mounted Radar forgets withdrawn pages and starts with fresh data after access returns', async t => {
  const { origin, html, browser } = await mountedRadar(t);
  const tx = bundle.languages.en;
  for (const transition of [401, 403, 404, 'disabled', 503] as const) {
    await t.test(String(transition), async () => {
      const page = await browser.newPage();
      const cursors: Array<string | null> = [];
      let release!: () => void;
      const recovery = new Promise<void>(resolve => { release = resolve; });
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        if (url.pathname === '/radar-test.html') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname !== '/api/replication-radar') return route.continue();
        cursors.push(url.searchParams.get('after'));
        if (cursors.length === 1) return route.fulfill({ json: synthetic });
        if (cursors.length === 2) {
          if (transition === 'disabled') {
            return route.fulfill({ json: { ...synthetic, sha256: 'e'.repeat(64),
              candidates: [{ ...synthetic.candidates[0], paperId: 'second-paper' }], page: { ...synthetic.page, after: 'p001' } } });
          }
          return route.fulfill({ status: transition, json: {} });
        }
        await recovery;
        return route.fulfill({ json: { sha256: 'd'.repeat(64), candidates: [{ paperId: 'fresh-paper', dimensions: [], score: null }] } });
      });
      const setEnabled = (enabled: boolean) => page.evaluate(value => {
        const fixture = window as Window & { setRadarEnabled?: (enabled: boolean) => void };
        if (!fixture.setRadarEnabled) throw new Error('Radar fixture is not mounted');
        fixture.setRadarEnabled(value);
      }, enabled);
      async function assertPageForgotten() {
        for (const id of ['radar-candidate', 'radar-result', 'radar-page-summary', 'radar-partial']) {
          assert.equal(await page.getByTestId(id).count(), 0, id);
        }
        const content = await page.locator('main').textContent();
        for (const previous of ['p001', 'p002', 'second-paper', 'e1:0', synthetic.sha256, 'c'.repeat(64), 'e'.repeat(64), tx.previous_page_results]) {
          assert.ok(!content?.includes(previous), previous);
        }
        assert.equal(await page.getByRole('button', { name: tx.next_page }).count(), 0);
      }
      try {
        await page.goto(origin + 'radar-test.html');
        await page.getByRole('heading', { name: 'p001' }).waitFor();
        const next = page.getByRole('button', { name: tx.next_page });
        await next.click();
        let resume: () => Promise<unknown>;
        if (transition === 'disabled') {
          // Wait for the second page to finish so both its noninitial cursor and result are retained.
          await page.getByRole('heading', { name: 'second-paper' }).waitFor();
          await setEnabled(false);
          await page.getByTestId('radar-disabled').waitFor();
          assert.equal(await page.getByRole('button', { name: tx.retry_load }).count(), 0);
          resume = () => setEnabled(true);
        } else {
          const error = transition === 404 ? tx.error_server_disabled : transition === 503 ? tx.load_error : tx.error_forbidden;
          await page.getByRole('alert').filter({ hasText: error }).waitFor();
          resume = () => page.getByRole('button', { name: tx.retry_load }).click();
        }
        if (transition === 503) {
          assert.ok(await page.getByRole('heading', { name: 'p001' }).isVisible());
          assert.ok(await page.getByText(tx.previous_page_results).isVisible());
        } else {
          await assertPageForgotten();
        }
        assert.deepEqual(cursors, [null, 'p001']);
        const request = page.waitForRequest(req => new URL(req.url()).pathname === '/api/replication-radar');
        await resume();
        const url = new URL((await request).url());
        const expected = transition === 503 ? 'p001' : null;
        assert.equal(url.searchParams.get('after'), expected);
        await page.getByRole('status').getByText(tx.loading).waitFor();
        if (transition !== 503) await assertPageForgotten();
        release();
        await page.getByRole('heading', { name: 'fresh-paper' }).waitFor();
        assert.equal(await page.getByRole('heading', { name: 'p001' }).count(), 0);
        assert.deepEqual(cursors, [null, 'p001', expected]);
      } finally { release(); await page.close(); }
    });
  }
});

test('missing stop reason or admission scope retains an explicit, localized explanation', () => {
  const reason = { status: 429, code: 'radar_concurrency_limit' };
  assert.equal(loadErrorKey(reason), 'error_concurrency');
  for (const lang of ['pl', 'en'] as const) {
    assert.ok(bundle.languages[lang][loadErrorKey(reason)]);
    const result = { ...synthetic, page: { ...synthetic.page!, stopReason: null } };
    assert.ok(renderResult(lang, result).includes(bundle.languages[lang].stop_unknown));
  }
});

test('local router pages and admission responses render accessible controls in each language', async t => {
  // These test papers serve only to exercise paging. The provider has no archived observations.
  const papers: PaperRecord[] = ['p003', 'p001', 'p002'].map(id => ({
    id, provider: 'arxiv', sourceId: id, title: id, abstract: null, authors: [], doi: null,
    url: 'https://example.test', publishedAt: null, updatedAt: null, categories: [], sourceLanguage: null,
    geography: null, receiptId: 'test', screening: { version: 'test', hints: [], blockers: [], state: 'DISCOVERED', clinicalUse: false },
  }));
  const app = express();
  app.use((req, _res, next) => {
    req.principal = { id: 'test-reader', roles: ['researcher'], email: null, identityProvenance: 'test' };
    next();
  });
  const profiles = {
    pages: { maxPerOwner: 1, maxGlobal: 1 },
    owner: { maxPerOwner: 0, maxGlobal: 1 },
    global: { maxPerOwner: 1, maxGlobal: 0 },
  };
  for (const [name, limits] of Object.entries(profiles)) {
    app.use('/' + name, buildReplicationRadarRouter({
      config: {
        enabled: true, dimensions: [], queue: null,
        limits: { maxPapers: 2, maxEvidenceBytes: null, maxDurationMs: null },
        concurrency: { ...limits, retryAfterSeconds: 13 },
      },
      repository: { papers: () => papers },
      providerForOwner: () => ({ getRecordsForPaper: async () => [] }),
    }));
  }
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const first = await readRadarResponse(await fetch(url + '/pages'));
  assert.equal(first.page?.stopReason, 'page_limit');
  assert.equal(first.page?.nextAfter, 'p002');
  const query = '?' + new URLSearchParams({ after: first.page.nextAfter });
  for (const lang of ['pl', 'en'] as const) {
    const tx = bundle.languages[lang];
    const html = renderResult(lang, first);
    assert.ok(html.includes('role="status"'));
    assert.ok(html.includes(tx.partial_body.replace('{processed}', '2').replace('{remaining}', '1')
      .replace('{reason}', tx.stop_page_limit)));
    assert.ok(html.includes(tx.page_summary.replace('{processed}', '2').replace('{total}', '3')));
    assert.ok(html.includes(`>${tx.next_page}</button>`));
  }

  for (const scope of ['owner', 'global'] as const) {
    const busy = await fetch(url + '/' + scope + query);
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get('retry-after'), '13');
    await assert.rejects(readRadarResponse(busy), (reason: unknown) => {
      for (const lang of ['pl', 'en'] as const) {
        const tx = bundle.languages[lang];
        const html = renderToStaticMarkup(createElement(MemoryRouter, null,
          createElement(WorkspacePreferencesProvider, null,
            createElement(UiLanguageProvider, { lang }, createElement(ErrorProbe, { reason })))));
        assert.ok(html.includes('role="alert"'));
        assert.ok(html.includes(tx[`error_concurrency_${scope}`]));
        assert.ok(html.includes(tx.retry_after.replace('{seconds}', '13')));
        assert.ok(html.includes(`>${tx.retry_load}</button>`));
      }
      return true;
    });
  }

  const last = await readRadarResponse(await fetch(url + '/pages' + query));
  assert.deepEqual(last.candidates.map(c => c.paperId), ['p003']);
  assert.equal(last.page?.complete, true);
  assert.equal(last.page?.nextAfter, null);
  for (const lang of ['pl', 'en'] as const) {
    const html = renderResult(lang, last);
    assert.ok(html.includes('role="status" aria-atomic="true"'));
    assert.ok(html.includes(fillText(bundle, lang, 'last_page_summary', { processed: 1, total: 3 })));
    assert.ok(!html.includes(bundle.languages[lang].next_page));
    assert.ok(!html.includes('data-testid="radar-partial"'));
  }
});
