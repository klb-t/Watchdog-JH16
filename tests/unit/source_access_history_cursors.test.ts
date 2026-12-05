import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import express from 'express';
import { errorHandler } from '../../backend/watchdog_api/api/middleware';
import { buildSourceAccessRouter } from '../../backend/watchdog_api/api/source_access_routes';
import { loadAutomationProfile } from '../../backend/watchdog_api/config/automation';
import { loadSourceAccessProfile } from '../../backend/watchdog_api/config/source_access';
import { runMigrations } from '../../backend/watchdog_api/db/migrations';
import { PrincipalRepository } from '../../backend/watchdog_api/db/repositories/principals';
import { SourceAccessRepository } from '../../backend/watchdog_api/db/repositories/source_access';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import { SourceAccessService } from '../../backend/watchdog_api/services/source_access';
import type { AccessRequestDraft, AccessRevision } from '../../shared/source_access';

interface Page {
  history: AccessRevision[];
  drafts: AccessRequestDraft[];
  moreHistory: boolean;
  moreDrafts: boolean;
  nextHistoryCursor: string | null;
  nextDraftCursor: string | null;
}

test('source history HTTP pages continue revisions and unsent drafts independently on migrated SQLite', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  const owner = 'local-user', other = 'another-researcher', source = 'pubchem', otherSource = 'arxiv';
  new PrincipalRepository(db).upsertOnSignIn({
    id: other, email: null, displayName: 'Fictional second investigator', role: 'researcher',
    identityProvenance: 'fixture', at: new Date().toISOString(),
  });
  const catalog = structuredClone(loadSourceAccessProfile());
  catalog.limits.history = 2;
  const repo = new SourceAccessRepository(db);
  const service = new SourceAccessService(repo, catalog, loadAutomationProfile());
  let principal = owner;
  const app = express();
  app.use((req, _res, next) => {
    req.principal = { id: principal, roles: ['researcher'], email: null, identityProvenance: 'fixture' };
    next();
  });
  app.use('/api/source-access', buildSourceAccessRouter(service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/source-access`;
  const read = (params: Record<string, string> = {}, id = source) =>
    fetch(`${base}/${id}/history?${new URLSearchParams(params)}`, { headers: { Connection: 'close' } });
  const page = async (params: Record<string, string> = {}) => {
    const response = await read(params);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return await response.json() as Page;
  };
  function revision(index: number, who = owner, id = source) {
    const snapshot = service.snapshot(who, id);
    // Recorded times are deliberately out of sequence. Revision order follows the immutable sequence.
    return repo.decide(who, snapshot, canonicalHash(snapshot), repo.latest(who, id)?.id ?? null, {
      status: 'unreviewed', scope: 'catalog_only', basis: `Fictional assessment number ${index}`,
      reference: 'software fixture', validUntil: null,
    }, new Date(Date.UTC(2020, 0, 20 - index)));
  }
  function draft(index: number, who = owner, id = source) {
    return service.draft(who, id, canonicalHash(service.snapshot(who, id)), {
      purpose: `Fictional request ${index}`, data: 'Test source fields', operations: 'Offline inspection',
      retention: 'No retention requested', applicant: 'Fictional investigator', commercial: 'undecided',
    });
  }

  const revisions = Array.from({ length: 5 }, (_, i) => revision(i)).reverse();
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2020, 0, 1) });
  const oldest = draft(0);
  t.mock.timers.setTime(Date.UTC(2020, 0, 2));
  const tied = [draft(1), draft(2), draft(3)].sort((a, b) => a.id < b.id ? 1 : -1);
  t.mock.timers.reset();
  assert.equal(new Set(tied.map(d => d.createdAt)).size, 1);
  const drafts = [...tied, oldest];
  const foreign = { historyCursor: revision(0, other).id, draftCursor: draft(0, other).id };
  const alternate = { historyCursor: revision(0, owner, otherSource).id, draftCursor: draft(0, owner, otherSource).id };

  function check(actual: Page, history: AccessRevision[], expectedDrafts: AccessRequestDraft[],
                 moreHistory: boolean, moreDrafts: boolean) {
    assert.deepEqual(actual.history, history);
    assert.deepEqual(actual.drafts, expectedDrafts);
    assert.equal(actual.moreHistory, moreHistory);
    assert.equal(actual.moreDrafts, moreDrafts);
    assert.equal(actual.nextHistoryCursor, moreHistory ? history.at(-1)!.id : null);
    assert.equal(actual.nextDraftCursor, moreDrafts ? expectedDrafts.at(-1)!.id : null);
    for (const [table, records] of [
      ['source_access_revisions', actual.history], ['source_access_drafts', actual.drafts],
    ] as const) {
      for (const { id, contentHash, ...rest } of records) {
        const stored = db.prepare(`SELECT content_hash FROM ${table} WHERE id = ?`).get(id) as { content_hash: string };
        assert.equal(stored.content_hash, contentHash);
        assert.equal(canonicalHash({ id, ...rest }), contentHash);
      }
    }
    assert.ok(actual.drafts.every(d => d.sent === false));
  }
  const first = await page();
  check(first, revisions.slice(0, 2), drafts.slice(0, 2), true, true);
  const newRevision = revision(5), newDraft = draft(4);
  const historyCursor = first.nextHistoryCursor!, draftCursor = first.nextDraftCursor!;
  const second = await page({ historyCursor, draftCursor });
  check(second, revisions.slice(2, 4), drafts.slice(2), true, false);
  check(await page({ historyCursor }), revisions.slice(2, 4), [newDraft, drafts[0]], true, true);
  check(await page({ draftCursor }), [newRevision, revisions[0]], drafts.slice(2), true, false);
  check(await page({ historyCursor: second.nextHistoryCursor!, draftCursor: oldest.id }),
    revisions.slice(4), [], false, false);
  check(await page({ historyCursor: revisions[4].id, draftCursor: oldest.id }), [], [], false, false);

  for (const cursorKey of ['historyCursor', 'draftCursor'] as const) {
    const wrongKind = cursorKey === 'historyCursor' ? draftCursor : historyCursor;
    for (const id of ['bad-uuid', 'f20dc1a9-7271-42eb-a1a6-39c925bc4223',
                      wrongKind, foreign[cursorKey], alternate[cursorKey]]) {
      const response = await read({ [cursorKey]: id });
      assert.equal(response.status, 400, cursorKey);
      const error = await response.json();
      assert.equal('history' in error || 'drafts' in error, false);
    }
  }
  principal = other;
  const onlyForeign = await page();
  assert.deepEqual(onlyForeign.history.map(r => r.id), [foreign.historyCursor]);
  assert.deepEqual(onlyForeign.drafts.map(d => d.id), [foreign.draftCursor]);
  assert.equal((await read({ historyCursor })).status, 400);
  assert.equal((await read({ draftCursor })).status, 400);
});
