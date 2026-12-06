/**
 * CSV table → typed columns and rows for the dataset import form.
 *
 * Numbers are recognised the way they are written in real public tables (".17", "-.17", "+0.5", "1e-3"), and a
 * column that is numeric except for a few non-numeric tokens (NASA's "***", "NA", "-") is reported with those
 * tokens as CANDIDATES. Nothing is decided silently: only the markers the person names are read as missing (null
 * with a stated reason); every other non-numeric token keeps the column text. Candidates are a hint, never a rule.
 */
const NUMBER = /^[+-]?(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const CENSORED = /^<\s*\d/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isNumber = (v: string) => NUMBER.test(v);

function canStoreAsNumber(token: string): boolean {
  const match = NUMBER.exec(token);
  if (!match) return false;
  const value = Number(token);
  if (!Number.isFinite(value)) return false;
  // A zero result is genuine only when the significand itself is zero.
  if (value === 0) return !/[1-9]/.test(match[1]);
  return !Number.isInteger(value) || Number.isSafeInteger(value);
}

export interface MappedColumn { key: string; label: string; type: 'number' | 'text' | 'date'; unit: null; semanticType: 'score' | 'dimension'; description: string }
export interface MappedRow { id: string; values: Record<string, string | number | null>; missingReasons: Record<string, string>; evidenceTier: 'RAW_OBSERVATIONAL'; qualityFlags: string[] }
export interface MappedTable { columns: MappedColumn[]; rows: MappedRow[]; candidates: Record<string, { token: string; count: number }[]> }

/** `markers` maps a column key (c1, c2, …) to the exact tokens the person says mean "missing". */
export function mapCsvTable(all: string[][], headerRecord: number, markers: Record<string, string[]> = {}): MappedTable {
  const headers = all[headerRecord - 1], data = all.slice(headerRecord);
  if (!headers || headers.length < 2) throw new Error('csv_header');
  if (!data.length || data.some(row => row.length !== headers.length)) throw new Error('csv_row_width');
  const candidates: MappedTable['candidates'] = {};
  const columns: MappedColumn[] = headers.map((label, i) => {
    const key = `c${i + 1}`, marked = new Set(markers[key] ?? []);
    const values = data.map(row => row[i].trim()).filter(v => v && !marked.has(v));
    const real = values.filter(v => !CENSORED.test(v));
    const allNumeric = values.length > 0 && real.every(canStoreAsNumber);
    const type = allNumeric ? 'number' as const : values.length && values.every(v => DATE.test(v)) ? 'date' as const : 'text' as const;
    if (type === 'text') {
      // Mostly numbers plus a few other tokens: say which tokens, so the person can decide what they mean.
      const nonNumeric = new Map<string, number>(); let numeric = 0;
      for (const v of values) { if (isNumber(v) || CENSORED.test(v)) numeric++; else nonNumeric.set(v, (nonNumeric.get(v) ?? 0) + 1); }
      if (numeric > 0 && numeric >= values.length / 2 && nonNumeric.size > 0 && nonNumeric.size <= 5)
        candidates[key] = [...nonNumeric].map(([token, count]) => ({ token, count })).sort((a, b) => b.count - a.count || a.token.localeCompare(b.token));
    }
    return { key, label: label || `Column ${i + 1}`, type, unit: null, semanticType: type === 'number' ? 'score' as const : 'dimension' as const, description: `CSV column ${i + 1}: ${label}` };
  });
  const rows: MappedRow[] = data.map((dataRow, r) => {
    const values: MappedRow['values'] = {}, missingReasons: Record<string, string> = {};
    for (const [j, column] of columns.entries()) {
      const value = dataRow[j].trim(), marked = (markers[column.key] ?? []).includes(value);
      if (!value) { values[column.key] = null; missingReasons[column.key] = 'Empty source cell'; }
      else if (marked) { values[column.key] = null; missingReasons[column.key] = `Source marker "${value}" declared as missing by the importer; exact value is unavailable`; }
      else if (column.type === 'number' && CENSORED.test(value)) { values[column.key] = null; missingReasons[column.key] = `Source reports ${value}; exact numeric value is unavailable`; }
      else values[column.key] = column.type === 'number' ? Number(value) : value;
    }
    return { id: `row-${r + 1}`, values, missingReasons, evidenceTier: 'RAW_OBSERVATIONAL', qualityFlags: ['CSV_MAPPING_REQUIRES_REVIEW'] };
  });
  return { columns, rows, candidates };
}
