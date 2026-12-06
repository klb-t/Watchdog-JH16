import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsv } from '../../shared/csv_import';
import { mapCsvTable } from '../../shared/csv_mapping';

test('explicit empty CSV records retain their field count at a line ending and at EOF', () => {
  for (const delimiter of [',', ';', '\t']) {
    const records: [string, string[]][] = [
      ['""', ['']],
      [delimiter, ['', '']],
      [delimiter + delimiter, ['', '', '']],
      ['""' + delimiter, ['', '']],
      [delimiter + '""', ['', '']],
      ['""' + delimiter + '""', ['', '']],
    ];
    for (const [source, fields] of records) {
      for (const ending of ['', '\n', '\r\n', '\r']) {
        for (const preserve of [false, true]) {
          assert.deepEqual(parseCsv(source + ending, delimiter, preserve), [fields],
            JSON.stringify({ source, ending, preserve }));
        }
      }
    }
  }
});

test('only physical blank records are optional, including around quoted empty records', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const input = '\uFEFF' + ['', '""', '', ',', '', 'x', ''].join(newline);
    assert.deepEqual(parseCsv(input), [[''], ['', ''], ['x']]);
    assert.deepEqual(parseCsv(input, ',', true), [[''], [''], [''], ['', ''], [''], ['x']]);
    assert.deepEqual(parseCsv(newline), []);
    assert.deepEqual(parseCsv(newline, ',', true), [['']]);
    assert.deepEqual(parseCsv('text' + newline + newline, ',', true), [['text'], ['']]);
  }
  for (const input of ['', '\uFEFF']) {
    assert.deepEqual(parseCsv(input), []);
    assert.deepEqual(parseCsv(input, ',', true), []);
  }
});

test('mapped rows retain every explicit null with its reason and keep multiline text and measured zero', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const newline of ['\n', '\r\n']) {
      const source = '\uFEFF' + [
        ['Sample', 'Value'].join(delimiter),
        '"First ""line""' + newline + 'second"' + delimiter + '0',
        delimiter,
        '', // Inter-record blank is skipped in ordinary Workbench imports.
        '"B"' + delimiter + '2',
        '""' + delimiter + '""',
      ].join(newline);
      const mapped = mapCsvTable(parseCsv(source, delimiter), 1);
      assert.deepEqual(mapped.columns.map(c => [c.label, c.type]), [['Sample', 'text'], ['Value', 'number']]);
      assert.deepEqual(mapped.rows.map(r => [r.id, r.values, r.missingReasons]), [
        ['row-1', { c1: 'First "line"' + newline + 'second', c2: 0 }, {}],
        ['row-2', { c1: null, c2: null }, { c1: 'Empty source cell', c2: 'Empty source cell' }],
        ['row-3', { c1: 'B', c2: 2 }, {}],
        ['row-4', { c1: null, c2: null }, { c1: 'Empty source cell', c2: 'Empty source cell' }],
      ]);
    }
  }
});
