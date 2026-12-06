import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsv } from '../../shared/csv_import';
import { mapCsvTable } from '../../shared/csv_mapping';
import { validateDataset } from '../../shared/workbench';
import { testDataset } from '../helpers/workbench';

function roundTrip(tokens: string[], markers: string[] = []) {
  const csv = ['Record,Value', ...tokens.map((token, i) => `${i + 1},${token}`)].join('\n');
  const { columns, rows } = mapCsvTable(parseCsv(csv), 1, { c2: markers });
  const draft = { ...testDataset(), columns, rows, rawInput: { mediaType: 'text/csv', text: csv, separator: ',', headerRecord: 1 } };
  const document = validateDataset(JSON.parse(JSON.stringify(draft)));
  assert.equal(document.rawInput?.text, csv);
  assert.deepEqual(document.rows.map(row => row.values.c1), tokens.map((_, i) => i + 1));
  return document;
}

for (const [description, token] of Object.entries({
  'positive overflow': '1e309',
  'negative overflow': '-1E+9999',
  'positive underflow': '1e-324',
  'negative underflow': '-.01e-400',
  'underflow without an exponent': `0.${'0'.repeat(400)}7`,
  'the first unsafe integer': '9007199254740992',
  'an unsafe integer with trailing decimal zeros': '+09007199254740993.00',
  'a negative unsafe integer with a zero exponent': '-9007199254740993e0',
  'an unsafe integer with a positive exponent': '9.007199254740993E+15',
  'an unsafe integer with a negative exponent': '90071992547409930e-1',
})) {
  test(`CSV retains source spelling for ${description}`, () => {
    const tokens = ['+.125', token, '3e0'];
    const document = roundTrip(tokens);
    assert.equal(document.columns[1].type, 'text');
    assert.deepEqual(document.rows.map(row => row.values.c2), tokens);
    assert.ok(document.rows.every(row => Object.keys(row.missingReasons).length === 0));
  });
}

test('ordinary decimals, exponents, subnormals, safe integers and true zeros survive numeric import', () => {
  const samples: Array<[string, number]> = [
    ['-.17', -0.17], ['+1.25E+2', 125], ['1e-3', 0.001],
    ['5e-324', Number.MIN_VALUE], ['90071992547409910e-1', Number.MAX_SAFE_INTEGER],
    ['-9007199254740991.0', Number.MIN_SAFE_INTEGER],
    [`0.${'0'.repeat(400)}125e400`, 0.125],
    ['0', 0], ['-0.00E-9999', 0], ['+.0e9999', 0],
  ];
  const document = roundTrip(samples.map(([token]) => token));
  assert.equal(document.columns[1].type, 'number');
  assert.deepEqual(document.rows.map(row => row.values.c2), samples.map(([, value]) => value));
  assert.ok(document.rows.every(row => Object.keys(row.missingReasons).length === 0));
});

test('declared markers, censored values and empty cells retain distinct missing reasons', () => {
  const document = roundTrip(['NA', '<0.5', '', '1e309', '.25'], ['NA', '1e309']);
  assert.equal(document.columns[1].type, 'number');
  assert.deepEqual(document.rows.map(row => row.values.c2), [null, null, null, null, 0.25]);
  assert.match(document.rows[0].missingReasons.c2, /"NA".*declared as missing/);
  assert.match(document.rows[1].missingReasons.c2, /Source reports <0\.5/);
  assert.equal(document.rows[2].missingReasons.c2, 'Empty source cell');
  assert.match(document.rows[3].missingReasons.c2, /"1e309".*declared as missing/);
  assert.deepEqual(document.rows[4].missingReasons, {});
});
