import { useRef, useState } from 'react';
import { parseCsv } from '../../shared/csv_import';
import { mapCsvTable } from '../../shared/csv_mapping';
import { validateDataset, type DatasetDocument, type WorkbenchProfile } from '../../shared/workbench';
import text from '../../config/ui/dataset-import.json';
import { useUiText } from '../lib/ui_text';
import { clientError, UiError } from '../lib/api_error';
import { useWorkbenchText } from '../lib/workbench_text';

const FIELD_KEYS = { name: 'field_name', description: 'field_description', measure: 'field_measure', comparisonScope: 'field_comparison_scope' } as const;
const SOURCE_KEYS = { url: 'source_url', title: 'source_title', publisher: 'source_publisher', sourceRecordId: 'source_record_id', license: 'source_license' } as const;

export function DatasetImport({ profile, onImport, busy }: { profile: WorkbenchProfile; onImport: (document: unknown) => void; busy: boolean }) {
  const { t, errorText } = useUiText(text), wt = useWorkbenchText();
  const [json, setJson] = useState(''), [header, setHeader] = useState(1);
  const [{ csv, separator }, setCsvInput] = useState({ csv: '', separator: ',' });
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<DatasetDocument | null>(null);
  const [markers, setMarkers] = useState<Record<string, string>>({}), [candidates, setCandidates] = useState<Record<string, { token: string; count: number }[]>>({});
  const readId = useRef(0);
  const [reading, setReading] = useState<'csv' | 'json' | null>(null);
  const raw = draft?.rawInput;
  const fresh = raw?.text === csv && raw.separator === separator && raw.headerRecord === header;
  const canUseDraft = fresh && reading !== 'csv';
  const fileError = error instanceof UiError && error.code?.startsWith('file_');

  function editInput(kind: 'csv' | 'json', value: string) {
    // A textarea displays normalized newlines. Keep the file text when that display is unchanged.
    if (kind === 'csv' && value === csv.replace(/\r\n?/g, '\n')) return;
    if (reading === kind) { ++readId.current; setReading(null); }
    if (kind === 'csv') setCsvInput(current => ({ ...current, csv: value }));
    else setJson(value);
  }

  async function readFile(file: File | undefined) {
    const id = ++readId.current;
    setReading(null);
    if (!file) return;
    if (file.size > 1_000_000) {
      setError(clientError('file_too_large', 'File exceeds the 1 MB import limit.', { name: file.name }));
      return;
    }
    const name = file.name.toLowerCase();
    const kind = name.endsWith('.json') ? 'json' : 'csv';
    setReading(kind);
    setError(null);
    try {
      const input = kind === 'csv' ? await file.arrayBuffer() : await file.text();
      if (readId.current !== id) return;
      if (typeof input === 'string') {
        setJson(input);
        return;
      }

      let content: string;
      try {
        // Retain the BOM and reject invalid UTF-8 before changing the source or separator.
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input);
      } catch {
        setError(clientError('file_invalid_utf8', 'The selected table is not valid UTF-8.', { name: file.name }));
        return;
      }
      setCsvInput(current => ({ csv: content, separator: name.endsWith('.tsv') ? '\t' : current.separator }));
    } catch {
      if (readId.current === id) setError(clientError('file_read_failed', 'The selected file could not be read.', { name: file.name }));
    } finally {
      if (readId.current === id) setReading(null);
    }
  }

  const tokens = (raw: string | undefined) => (raw ?? '').split(',').map(v => v.trim()).filter(Boolean);
  /** Maps the CSV with the markers the person has named; edits to units, semantic types and metadata survive a re-mapping. */
  function mapCsv(nextMarkers: Record<string, string> = markers, keep: DatasetDocument | null = draft) {
    try {
      let mapped;
      try { mapped = mapCsvTable(parseCsv(csv, separator), header, Object.fromEntries(Object.entries(nextMarkers).map(([k, v]) => [k, tokens(v)]))); }
      catch (e) { const code = (e as Error).message; if (code === 'csv_header') throw clientError('csv_header', 'Select a header record with at least two columns.'); if (code === 'csv_row_width') throw clientError('csv_row_width', 'Data rows must have the same number of cells as the selected header.'); throw e; }
      // Stored dataset content: the generated labels, descriptions and missing reasons are data, not interface text.
      const columns = mapped.columns.map(c => { const old = keep?.columns.find(o => o.key === c.key && o.label === c.label && o.type === c.type); return old ? { ...c, unit: old.unit, semanticType: old.semanticType } : c; });
      setCandidates(mapped.candidates); setMarkers(nextMarkers);
      setDraft({ ...(keep ?? { version: 'workbench-dataset-1', key: 'imported-table', name: '', description: '', providerProfileId: 'manual-table', measure: '',
        source: { url: '', publisher: '', title: '', sourceRecordId: '', retrievedAt: new Date().toISOString(), license: '' }, normalization: 'unknown', comparisonScope: '', languageMeaning: 'unknown' }),
        columns, rows: mapped.rows, rawInput: { mediaType: 'text/csv', text: csv, separator: separator as ',' | ';' | '\t', headerRecord: header } } as DatasetDocument); setError(null);
    } catch (e) { setError(e); }
  }
  return <details className="field-panel"><summary className="font-semibold">{t('summary')}</summary>
    <p className="text-sm my-3">{t('intro')}</p>
    <label className="field-control">{t('read_file')}<input type="file" accept=".json,.csv,.tsv" onChange={e => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      void readFile(file);
    }} /></label>
    {fileError && <p className="field-error" role="alert">{errorText(error)}</p>}
    <p className="text-sm mt-1">{t('file_tsv_separator')}</p>
    {reading && <p role="status">{t('file_loading')}</p>}
    <div className="grid md:grid-cols-2 gap-4 mt-4"><div className="min-w-0">
      <label className="field-control">{t('mapped_json')}<textarea rows={7} value={json} onChange={e => editInput('json', e.target.value)} spellCheck={false} /></label>
      <button type="button" className="field-button mt-2" disabled={busy || !json || reading === 'json'} onClick={() => { try { onImport(validateDataset(JSON.parse(json))); setError(null); } catch (e) { setError(e); } }}>{t('import_json')}</button>
    </div><div className="min-w-0"><label className="field-control">{t('source_csv')}<textarea rows={7} value={csv} onChange={e => editInput('csv', e.target.value)} spellCheck={false} /></label>
      <div className="flex flex-wrap gap-3 mt-2"><label className="field-control">{t('header_record')}<input type="number" min={1} value={header} onChange={e => setHeader(Number(e.target.value))} /></label>
        <label className="field-control">{t('delimiter')}<select aria-label={t('delimiter')} value={separator} onChange={e => {
          const value = e.currentTarget.value;
          setCsvInput(current => ({ ...current, separator: value }));
        }}><option value=",">{t('delimiter_comma')}</option><option value=";">{t('delimiter_semicolon')}</option><option value={'\t'}>{t('delimiter_tab')}</option></select></label>
        <button type="button" className="field-button self-end" disabled={!csv || reading === 'csv'} onClick={() => mapCsv(fresh ? markers : {}, raw?.text === csv ? draft : null)}>{t('prepare_mapping')}</button></div>
    </div></div>
    {draft && <form onSubmit={e => { e.preventDefault(); if (!canUseDraft || busy) return; try { onImport(validateDataset(draft)); } catch (e) { setError(e); } }} className="border-t mt-4 pt-4">
      {!fresh && <p role="status">{t('draft_stale')}</p>}
      <h3 className="font-semibold">{t('review_heading', { count: draft.rows.length })}</h3>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
        {(['name', 'description', 'measure', 'comparisonScope'] as const).map(key => <label key={key} className="field-control">{t(FIELD_KEYS[key])}<input required value={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.value })} /></label>)}
        <label className="field-control">{t('provider_profile')}<select aria-label={t('provider_profile')} value={draft.providerProfileId} onChange={e => { const p = profile.providerProfiles.find(p => p.id === e.target.value)!; setDraft({ ...draft, providerProfileId: p.id, normalization: (p.normalizations.includes('unknown') ? 'unknown' : p.normalizations[0]) as any }); }}>{profile.providerProfiles.map(p => <option value={p.id} key={p.id}>{wt.provider(p)}</option>)}</select></label>
        <label className="field-control">{t('normalization')}<select aria-label={t('normalization')} value={draft.normalization} onChange={e => setDraft({ ...draft, normalization: e.target.value as any })}>{profile.providerProfiles.find(p => p.id === draft.providerProfileId)!.normalizations.map(v => <option key={v}>{v}</option>)}</select></label>
        <label className="field-control">{t('language_meaning')}<select aria-label={t('language_meaning')} value={draft.languageMeaning} onChange={e => setDraft({ ...draft, languageMeaning: e.target.value as any })}>{profile.providerProfiles.find(p => p.id === draft.providerProfileId)!.languageMeanings.map(v => <option key={v}>{v}</option>)}</select></label>
        {(['url', 'title', 'publisher', 'sourceRecordId', 'license'] as const).map(key => <label key={key} className="field-control">{t(SOURCE_KEYS[key])}<input required value={draft.source[key]} onChange={e => setDraft({ ...draft, source: { ...draft.source, [key]: e.target.value } })} /></label>)}
      </div>
      <div className="overflow-auto mt-3"><table className="field-table"><thead><tr><th>{t('col_column')}</th><th>{t('col_detected_type')}</th><th>{t('col_unit')}</th><th>{t('col_semantic')}</th><th>{t('col_markers')}</th><th>{t('col_first')}</th></tr></thead><tbody>{draft.columns.map((c, i) => <tr key={c.key}>
        <td>{c.label} ({c.key})</td><td>{c.type}</td><td><input className="field-input" aria-label={t('aria_unit', { label: c.label })} value={c.unit ?? ''} onChange={e => setDraft({ ...draft, columns: draft.columns.map((col, j) => j === i ? { ...col, unit: e.target.value || null } : col) })} /></td>
        <td><select aria-label={t('aria_semantic', { label: c.label })} className="field-input" value={c.semanticType} onChange={e => setDraft({ ...draft, columns: draft.columns.map((col, j) => j === i ? { ...col, semanticType: e.target.value as any } : col) })}>{['dimension', 'count', 'proportion', 'percentage', 'score', 'rank', 'coefficient'].map(v => <option key={v}>{v}</option>)}</select></td>
        <td><input className="field-input" aria-label={t('aria_markers', { label: c.label })} key={markers[c.key] ?? ''} disabled={!canUseDraft} placeholder={t('markers_placeholder')} defaultValue={markers[c.key] ?? ''} onBlur={e => { if (canUseDraft && e.target.value !== (markers[c.key] ?? '')) mapCsv({ ...markers, [c.key]: e.target.value }); }} />
          {candidates[c.key] && <p className="text-xs mt-1" data-testid={`marker-candidates-${c.key}`}>{t('markers_candidates', { tokens: candidates[c.key].map(x => `${x.token} (${x.count})`).join(', ') })}</p>}</td><td>{draft.rows[0].values[c.key] === null || draft.rows[0].values[c.key] === undefined ? t('missing') : String(draft.rows[0].values[c.key])}</td>
      </tr>)}</tbody></table></div>
      <p className="text-sm my-2">{t('retained_note')}</p>
      <button type="button" className="field-button mr-2" disabled={!canUseDraft} onClick={() => editInput('json', JSON.stringify(draft, null, 2))}>{t('copy_to_json')}</button>
      <button className="field-button primary" disabled={busy || !canUseDraft}>{t('import_reviewed')}</button>
    </form>}
    {error != null && !fileError && <p className="field-error" role="alert">{errorText(error)}</p>}
  </details>;
}
