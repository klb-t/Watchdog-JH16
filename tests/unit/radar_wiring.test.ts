import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { FrozenFetchRepository, OwnerPaperRepository } from '../../backend/watchdog_api/db/repositories/radar_inputs';
import { buildRadarMount } from '../../backend/watchdog_api/services/radar_wiring';

const LINK = { providerId: 'p', links: [{ parameter: 'q', paperField: 'doi' }] };
function root(files: { radar?: unknown; link?: string | object }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-wiring-'));
  fs.mkdirSync(path.join(dir, 'config', 'replication'), { recursive: true });
  const w = (name: string, v: unknown) => fs.writeFileSync(path.join(dir, 'config', 'replication', name), typeof v === 'string' ? v : JSON.stringify(v));
  if (files.radar !== undefined) w('radar.json', files.radar);
  if (files.link !== undefined) w('radar_evidence_link.json', files.link);
  return dir;
}
const mount = (dir: string, log: string[] = []) => buildRadarMount({ ...(() => { const db = new Database(':memory:'); return { papers: new OwnerPaperRepository(db), frozen: new FrozenFetchRepository(db) }; })(), store: { async get() { return Buffer.alloc(0); } }, root: dir, log: m => log.push(m) });
const cfg = (enabled: boolean) => ({ enabled, dimensions: [], queue: null });

test('radar disabled: a missing or damaged evidence link does not stop start-up', () => {
  for (const link of [undefined, '{ not json', { providerId: 1 }, LINK]) {
    const dir = root({ radar: cfg(false), ...(link === undefined ? {} : { link }) });
    try { assert.equal(typeof mount(dir), 'function'); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('radar enabled: the evidence link is mandatory and a bad one fails start-up loudly', () => {
  for (const link of [undefined, '{ not json', { providerId: 1 }]) {
    const dir = root({ radar: cfg(true), ...(link === undefined ? {} : { link }) });
    try { assert.throws(() => mount(dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const dir = root({ radar: cfg(true), link: LINK });
  try { assert.equal(typeof mount(dir), 'function'); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('radar.json missing or unreadable: disabled, and the log says so', () => {
  for (const radar of [undefined, '{ broken']) {
    const dir = root(radar === undefined ? {} : { radar }); const log: string[] = [];
    try { assert.equal(typeof mount(dir, log), 'function'); assert.equal(log.length, 1); assert.match(log[0], /radar\.json unreadable.*disabled/); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});
