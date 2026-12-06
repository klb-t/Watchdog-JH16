import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapCsvTable, isNumber } from '../../shared/csv_mapping';
import { parseCsv } from '../../shared/csv_import';

// Synthetic table written the way a real public one is: leading-zero-less decimals and a marker for missing.
const csv = 'Year,J-D\n2020,1.02\n2021,.85\n2022,-.17\n2023,***\n2024,+1.28\n';

test('numbers are recognised as they are written in public tables', () => {
  for (const v of ['.17', '-.17', '+0.5', '1e-3', '12', '-3.25', '5.']) assert.ok(isNumber(v), v);
  for (const v of ['***', 'NA', '--', '1,5', '12abc', '']) assert.ok(!isNumber(v), v);
});

test('without markers a column with a stray token stays text, and the token is offered as a candidate, not decided', () => {
  const t = mapCsvTable(parseCsv(csv), 1);
  assert.equal(t.columns[1].type, 'text');
  assert.deepEqual(t.candidates.c2, [{ token: '***', count: 1 }]);
  assert.equal(t.rows[3].values.c2, '***', 'nothing was turned into missing silently');
  assert.equal(t.columns[0].type, 'number');
});

test('with the marker the person names, the column is numeric, the marker row is missing with a reason, and no other value changes', () => {
  const t = mapCsvTable(parseCsv(csv), 1, { c2: ['***'] });
  assert.equal(t.columns[1].type, 'number');
  assert.deepEqual(t.rows.map(r => r.values.c2), [1.02, 0.85, -0.17, null, 1.28]);
  assert.match(t.rows[3].missingReasons.c2, /"\*\*\*".*declared as missing/);
  assert.deepEqual(Object.keys(t.rows[0].missingReasons), [], 'present values carry no missing reason');
  assert.equal(Object.keys(t.candidates).length, 0);
});

test('a token that is not declared stays a reason to keep the column text; censored values and empties keep their old handling', () => {
  const t = mapCsvTable(parseCsv('A,B\n1,<5\n2,7\n3,\n4,x\n'), 1);
  assert.equal(t.columns[1].type, 'text', 'x is not a number and was not declared');
  const ok = mapCsvTable(parseCsv('A,B\n1,<5\n2,7\n3,\n'), 1);
  assert.equal(ok.columns[1].type, 'number');
  assert.deepEqual(ok.rows.map(r => r.values.c2), [null, 7, null]);
  assert.match(ok.rows[0].missingReasons.c2, /Source reports <5/); assert.equal(ok.rows[2].missingReasons.c2, 'Empty source cell');
});

test('integers beyond the safe range stay text so they are never rounded', () => {
  assert.equal(mapCsvTable(parseCsv('A,B\n1,12345678901234567890\n2,5\n'), 1).columns[1].type, 'text');
});

test('a column with only censored numbers still records explicit missingness', () => {
  const mapped = mapCsvTable(parseCsv('A,B\n1,<5\n2,< 3\n'), 1);
  assert.equal(mapped.columns[1].type, 'number');
  assert.deepEqual(mapped.rows.map(row => row.values.c2), [null, null]);
  assert.deepEqual(mapped.rows.map(row => row.missingReasons.c2), [
    'Source reports <5; exact numeric value is unavailable',
    'Source reports < 3; exact numeric value is unavailable',
  ]);
});
