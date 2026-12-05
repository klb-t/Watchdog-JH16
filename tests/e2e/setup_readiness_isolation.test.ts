import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import assistantConfig from '../../config/assistant.json';
import setupText from '../../config/ui/setup.json';
import { resolveChromium } from '../helpers/browser';

const fixturePage = `<!doctype html><html lang="pl">
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>WatchDog — konfiguracja testowa</title><link rel="stylesheet" href="/fixture.css">
  <div id="root"></div><script src="/fixture.js"></script>
</html>`;
const fixtureEntry = `
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AccessProvider } from './src/lib/access';
import { WorkspacePreferencesProvider } from './src/lib/workspace_preferences';
import { UiLanguageProvider } from './src/lib/ui_text';
import { Setup } from './src/pages/Setup';

createRoot(document.getElementById('root')).render(<BrowserRouter><WorkspacePreferencesProvider>
  <UiLanguageProvider lang="pl"><AccessProvider><Setup /></AccessProvider></UiLanguageProvider>
</WorkspacePreferencesProvider></BrowserRouter>);
`;

const email = 'konto-testowe@example.invalid';
const authConfig = '/api/auth/config';
const authMe = '/api/auth/me';
const readinessPath = '/api/providers/readiness';
const signOutPath = '/api/auth/signout';
const readiness = {
  capabilities: {
    'text.generate': [{ provider_key: 'fixture-text', display_name: 'Testowa usługa tekstowa', status: 'blocked',
      credential_status: 'absent', remediation: 'Wpis testowy bez połączenia z dostawcą.' }],
    'search.result_count': [{ provider_key: 'fixture-search', display_name: 'Testowa usługa wyszukiwania', status: 'planned',
      credential_status: 'absent', remediation: '' }],
  },
  sources: [{ source_id: 'fixture-local', description: 'Zapisane metadane testowe źródła', status: 'fixture' }],
  ready: { text_generate: false, live_acquisition: false },
};

function json(response: ServerResponse, data: unknown, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
}

function holdRead() {
  let hold!: (response: ServerResponse) => void;
  const pending = new Promise<ServerResponse>(resolve => { hold = resolve; });
  return {
    hold,
    wait: () => Promise.race([pending, delay(6_000, undefined, { ref: false }).then(() => {
      throw new Error('The local server did not receive the availability GET');
    })]),
  };
}

async function reportStyles(inputs: string[]) {
  const [{ compile, optimize }, { Scanner }] = await Promise.all([
    import('@tailwindcss/node'), import('@tailwindcss/oxide'),
  ]);
  const path = resolve('src/index.css');
  const css = await readFile(path, 'utf8');
  const stylesheet = await compile(css, { base: dirname(path), onDependency() {} });
  const files = await Promise.all(inputs
    .filter(file => file.startsWith('src/') && file.endsWith('.tsx'))
    .map(async file => ({ content: await readFile(file, 'utf8'), extension: 'tsx' })));
  const candidates = new Scanner({}).scanFiles(files);
  return optimize(stylesheet.build(candidates)).code;
}

test('Setup keeps account and wizard usable during a readiness failure and retries only readiness', { timeout: 75_000 }, async () => {
  const screenshots = process.env.WATCHDOG_SETUP_SCREENSHOTS;
  const bundle = await build({
    stdin: { contents: fixtureEntry, sourcefile: 'fixture.tsx', loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, jsx: 'automatic', write: false, metafile: true, outfile: 'fixture.js',
  });
  const css = screenshots ? await reportStyles(Object.keys(bundle.metafile.inputs)) : '';
  const firstRead = holdRead();
  const retryRead = holdRead();
  const apiCalls: [method: string, url: string][] = [];
  let signedIn = true;
  let readinessReads = 0;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const server = createServer((request, response) => {
    const { url = '', method = '' } = request;
    switch (url) {
      case '/setup': return response.writeHead(200, { 'Content-Type': 'text/html' }).end(fixturePage);
      case '/fixture.js': return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle.outputFiles[0].contents);
      case '/fixture.css': return response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    }
    if (!url.startsWith('/api/')) return response.writeHead(404).end();
    apiCalls.push([method, url]);
    if (method === 'POST' && url === signOutPath) {
      signedIn = false;
      return json(response, { signed_out: true });
    }
    if (method !== 'GET') return json(response, { error: 'Unexpected test write' }, 405);
    switch (url) {
      case authConfig: return json(response, { mode: 'accounts', reason: 'Konfiguracja testowa konta', signed_in: signedIn });
      case authMe: return signedIn
        ? json(response, { principal: { id: 'test-setup', email, roles: ['viewer'], identity_provenance: 'test' }, capabilities: ['provider.view'] })
        : json(response, { error: 'Guest fixture' }, 401);
      case '/api/settings': return json(response, {
        settings: { value: assistantConfig.defaults, hash: 'test-settings', updatedAt: null },
        providers: { providers: [] }, credentials: [], budget: { reservedOrEstimatedUsd: 0 }, routes: [], profile: { tasks: [] },
      });
      case readinessPath:
        // Both replies stay with the local handler until the browser has checked the pending UI.
        if (++readinessReads === 1) return firstRead.hold(response);
        if (readinessReads === 2) return retryRead.hold(response);
        return json(response, { error: 'Unexpected availability read' }, 500);
      default: return json(response, { error: 'Unexpected test read' }, 404);
    }
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ executablePath: resolveChromium() });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'pl-PL', serviceWorkers: 'block' });
    page.setDefaultTimeout(10_000);
    const externalRequests: string[] = [];
    await page.route('**/*', route => {
      const url = route.request().url();
      if (new URL(url).origin === origin) return route.continue();
      externalRequests.push(url);
      return route.abort();
    });
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));

    const ui = setupText.languages.pl;
    const auth = page.getByTestId('auth-panel');
    const account = auth.getByTestId('me-id');
    const signOut = auth.getByRole('button', { name: ui.sign_out });
    const wizard = page.getByTestId('configuration-wizard');
    const mode = wizard.getByTestId('interface-mode');
    const loading = page.getByRole('status').filter({ hasText: ui.readiness_loading });
    const error = page.getByRole('alert').filter({ hasText: ui.readiness_error });
    const retry = page.getByRole('button', { name: ui.readiness_retry });
    const capture = async (label: string) => {
      if (screenshots) await page.screenshot({ path: join(screenshots, `${label}.png`), fullPage: true });
    };
    const assertAccount = async () => {
      assert.equal(await account.innerText(), email);
      assert.equal(await auth.getByTestId('auth-mode').innerText(), ui.mode_accounts);
      assert.equal(await auth.getByText(ui.not_signed_in, { exact: true }).count(), 0);
      assert.equal(await signOut.isEnabled(), true);
    };
    const assertReads = (count: number, authCount = 2) => {
      const gets = apiCalls.filter(([method]) => method === 'GET').map(([, url]) => url);
      assert.deepEqual(gets.sort(), [
        ...Array<string>(authCount).fill(authConfig), ...Array<string>(authCount).fill(authMe),
        ...Array<string>(count).fill(readinessPath), '/api/settings',
      ].sort());
    };

    await page.goto(`${origin}/setup`, { timeout: 25_000, waitUntil: 'domcontentloaded' });
    await loading.waitFor();
    const firstReply = await firstRead.wait();
    await account.waitFor();
    await wizard.waitFor();
    await mode.waitFor();
    await assertAccount();
    assertReads(1);
    await capture('01-konto-podczas-odczytu');
    json(firstReply, { error: 'Test-only readiness failure' }, 503);

    await error.waitFor();
    await assertAccount();
    await mode.selectOption('standard');
    assert.equal(await mode.inputValue(), 'standard');
    await capture('02-konto-po-bledzie');
    await retry.click();
    await loading.waitFor();
    assert.equal(await error.count(), 0);
    await assertAccount();
    json(await retryRead.wait(), readiness);

    await page.getByTestId('provider-fixture-text').getByText('Testowa usługa tekstowa').waitFor();
    await page.getByTestId('provider-fixture-search').getByText('Testowa usługa wyszukiwania').waitFor();
    await page.getByTestId('source-fixture-local').getByText('Zapisane metadane testowe źródła').waitFor();
    assert.equal(await loading.count(), 0);
    assert.equal(await mode.inputValue(), 'standard');
    await assertAccount();
    assertReads(2);
    assert.deepEqual(apiCalls.filter(([method]) => method !== 'GET'), [], 'retry does not sign out or write');
    await capture('03-zrodla-po-ponowieniu');

    // The explicit sign-out action still uses the checked guest response.
    await signOut.click();
    await auth.getByText(ui.not_signed_in, { exact: true }).waitFor();
    assert.equal(await account.count(), 0);
    assert.equal(await wizard.count(), 0);
    assert.equal(await auth.getByTestId('auth-mode').innerText(), ui.mode_accounts);
    assertReads(2, 4);
    assert.deepEqual(apiCalls.filter(([method]) => method !== 'GET'), [['POST', signOutPath]]);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(externalRequests, []);
  } finally {
    try {
      await browser?.close();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    }
  }
});
