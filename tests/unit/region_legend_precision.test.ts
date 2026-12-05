import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWorkbenchProfile } from '../../backend/watchdog_api/config/workbench';
import { canonicalHash } from '../../backend/watchdog_api/domain/canonical';
import { publicationSvg } from '../../backend/watchdog_api/workbench/publication';
import { regionColorScale } from '../../shared/geography';
import { regionDataset, regionFigure, testGeometry } from '../helpers/geography';

const profile = loadWorkbenchProfile();
const colors = profile.palettes.find(p => p.id === 'sequential')!.colors;
const receipt = {
  ownerId: 'test', visibility: 'private' as const, approvalState: 'APPROVED' as const,
  approvedBy: 'test', approvedAt: '2026-09-09T00:00:00Z',
};
const layer = testGeometry();
const geometry = { ...receipt, id: 'geometry-test', document: layer, contentHash: canonicalHash(layer), approvedHash: canonicalHash(layer) };

function fixture(values: (number | null)[]) {
  const document = regionDataset();
  document.rows = document.rows.slice(0, values.length);
  document.rows.forEach((row, i) => {
    row.values.interest = values[i];
    row.missingReasons = values[i] === null ? { interest: 'Not reported by fictional source' } : {};
  });
  const hash = canonicalHash(document);
  const record = { ...receipt, id: 'dataset-test', document, contentHash: hash, approvedHash: hash };
  return { record, spec: regionFigure(record, geometry, profile) };
}

function checkLegend({ record, spec }: ReturnType<typeof fixture>, labels: string[], palette = colors) {
  const specHash = canonicalHash(spec);
  const scale = regionColorScale(record.document, spec, colors);
  const svg = publicationSvg(record, spec, profile, geometry);
  assert.equal(canonicalHash(spec), specHash);
  assert.equal(canonicalHash(record.document), record.contentHash);
  assert.deepEqual(scale.legend, labels.map((label, i) => ({ label, color: palette[i] })));
  for (const label of labels) {
    assert.ok(svg.includes('>' + label.replaceAll('<', '&lt;') + '</text>'), label);
  }
  return { scale, svg };
}

test('manual legend and SVG separate adjacent doubles on both sides of zero', () => {
  const map = fixture([-2, 2]);
  const breaks = [-1.0000000000000002, -1, 0, 1, 1.0000000000000002];
  map.spec.geography!.classification = { mode: 'manual', breaks };
  const { scale } = checkLegend(map, [
    '< -1.0000000000000002', '-1.0000000000000002 ≤ value < -1', '-1 ≤ value < 0',
    '0 ≤ value < 1', '1 ≤ value < 1.0000000000000002', '≥ 1.0000000000000002',
  ]);
  assert.equal(scale.color(-2), colors[0]);
  breaks.forEach((value, i) => assert.equal(scale.color(value), colors[i + 1]));
});

test('equal-interval legend and SVG distinguish all breaks and include the domain maximum', () => {
  const bounds = [1, 1.0000000000000004, 1.0000000000000009, 1.0000000000000013,
    1.0000000000000018, 1.0000000000000022, 1.0000000000000027];
  const map = fixture([bounds[0], bounds[6]]);
  const labels = bounds.slice(1).map((upper, i) =>
    `${bounds[i]} ≤ value ${i === colors.length - 1 ? '≤' : '<'} ${upper}`);
  const { scale } = checkLegend(map, labels);
  assert.deepEqual([scale.min, ...scale.breaks, scale.max], bounds);
  bounds.slice(0, -1).forEach((value, i) => assert.equal(scale.color(value), colors[i]));
  assert.equal(scale.color(bounds[6]), colors[5]);
});

test('a singleton domain prints its exact value with the middle color', () => {
  const value = -1.0000000000000002;
  const middleColor = colors[Math.floor(colors.length / 2)];
  const { scale } = checkLegend(fixture([value]), ['All numeric source values = -1.0000000000000002'], [middleColor]);
  assert.deepEqual(scale.breaks, []);
  assert.equal(scale.color(value), middleColor);
});

test('absent numeric data leaves the classification legend empty in the exported map', () => {
  const { scale, svg } = checkLegend(fixture([null]), []);
  assert.deepEqual([scale.min, scale.max, scale.breaks], [null, null, []]);
  assert.doesNotMatch(svg, /≤ value|All numeric source values/);
  assert.match(svg, />Diagonal hatch: source value missing<\/text>/);
  assert.match(svg, />No observation for this region<\/text>/);
});
