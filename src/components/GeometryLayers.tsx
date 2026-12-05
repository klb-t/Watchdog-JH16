import { useEffect, useRef, useState } from 'react';
import { useAccess } from '../lib/access';
import { workbenchApi, downloadText } from '../lib/workbench_client';
import { mapGeoJson, validateGeometryLayer, collapsedRings, type GeometryLayerDocument, type GeometryLayerRecord, type RegionFeature } from '../../shared/geography';
import text from '../../config/ui/geometry-layers.json';
import { useUiText } from '../lib/ui_text';
import { clientError } from '../lib/api_error';
import { useWorkbenchText } from '../lib/workbench_text';

const DOCUMENT_KEYS = { key: 'boundary_key', name: 'boundary_name', description: 'boundary_description' } as const;
const SOURCE_KEYS = { url: 'boundary_source_url', title: 'boundary_source_title', publisher: 'boundary_source_publisher', license: 'boundary_source_license',
  retrievedAt: 'boundary_source_retrieved_at', sourceRecordId: 'boundary_source_record_id' } as const;
type ApprovalReceipt = Pick<GeometryLayerRecord, 'id' | 'contentHash' | 'ownerId' | 'visibility'> & { name: string };

function GeometryFeatureTable({ features }: { features: RegionFeature[] }) {
  const { t } = useUiText(text);
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const search = query.trim().normalize().toLowerCase();
  const visible = search ? features.filter(feature =>
    feature.id.normalize().toLowerCase().includes(search) ||
    feature.name?.normalize().toLowerCase().includes(search)) : features;

  return <details className="mt-3">
    <summary>{t('ids_summary')}</summary>
    <div className="flex flex-wrap items-end gap-2 my-3">
      <label className="field-control grow">{t('feature_filter')}
        <input ref={input} type="search" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      {query && <button type="button" className="field-button" onClick={() => {
        setQuery('');
        input.current?.focus();
      }}>{t('clear_feature_filter')}</button>}
    </div>
    <p role="status" className="text-sm">{search && !visible.length ? t('feature_no_match') : ''}</p>
    {visible.length > 0 && <div className="max-h-64 overflow-auto">
      <table className="field-table">
        <thead><tr><th>{t('col_id')}</th><th>{t('col_label')}</th><th>{t('col_geometry')}</th></tr></thead>
        <tbody>{visible.map(feature => <tr key={feature.id}>
          <td>{feature.id}</td><td>{feature.name}</td><td>{feature.geometry.type}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </details>;
}

/** Source review is independent of the dataset review and the figure's color scale. */
export function GeometryLayers({ records, busy, act, onChanged }: {
  records: GeometryLayerRecord[]; busy: boolean; act: (fn: () => Promise<void>) => Promise<void>; onChanged: () => Promise<void>;
}) {
  const access = useAccess();
  const { t, errorText } = useUiText(text), wt = useWorkbenchText();
  const [json, setJson] = useState(''), [raw, setRaw] = useState(''), [idProperty, setIdProperty] = useState(''), [nameProperty, setNameProperty] = useState('');
  const [draft, setDraft] = useState<GeometryLayerDocument | null>(null), [selected, setSelected] = useState('');
  const [reviewed, setReviewed] = useState<GeometryLayerRecord | null>(null);
  const [sharing, setSharing] = useState<{ record: GeometryLayerRecord; value: boolean } | null>(null);
  const [receipt, setReceipt] = useState<ApprovalReceipt | null>(null);
  const [approvalReadError, setApprovalReadError] = useState<{ cause: unknown } | null>(null);
  const approvalInFlight = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [copied, setCopied] = useState<{ text: string; input: GeometryLayerDocument['rawInput'] } | null>(null);
  const [reading, setReading] = useState(false), [needsPrepare, setNeedsPrepare] = useState(false);
  const readId = useRef(0);
  useEffect(() => () => { ++readId.current; }, []);

  const matchesInputs = (input: GeometryLayerDocument['rawInput']) => input !== undefined &&
    input.text === raw && input.idProperty === (idProperty || null) && input.nameProperty === (nameProperty || null);
  const currentDraft = matchesInputs(draft?.rawInput) && !needsPrepare;
  const canUseDraft = currentDraft && !busy && !reading;
  // A generated copy keeps its original source binding even if another draft is prepared.
  const canImportJson = !busy && !reading && !!json &&
    (copied?.text !== json || (currentDraft && matchesInputs(copied.input)));
  const record = records.find(r => r.id === selected);
  const owned = access.capabilities.includes('dataset.approve') && record?.ownerId === access.principalId;
  const share = sharing && sharing.record === record ? sharing.value : record?.visibility === 'shared_aggregate';
  const reviewDisabled = busy || approvalReadError !== null;

  function editInput(field: 'raw' | 'json', value: string) {
    // The destination of a file is unknown until it parses. A new paste supersedes that selection.
    ++readId.current;
    setReading(false);
    setError(null);
    if (field === 'raw') setRaw(value);
    else setJson(value);
  }

  async function readFile(file: File) {
    const id = ++readId.current;
    function fail(code: string, message: string) {
      if (id !== readId.current) return;
      setNeedsPrepare(true);
      setError(clientError(code, message));
    }
    setError(null);
    setReading(true);
    try {
      if (file.size > 1_000_000) {
        fail('boundary_file_too_large', 'Boundary file exceeds the 1 MB import limit.');
        return;
      }
      const content = await file.text();
      if (id !== readId.current) return;
      let document;
      try { document = JSON.parse(content); }
      catch { fail('boundary_file_json', 'The boundary file contains invalid JSON.'); return; }
      if (document?.type === 'FeatureCollection') setRaw(content);
      else {
        setJson(content);
        setCopied(null);
      }
    } catch {
      fail('boundary_file_read', 'The boundary file could not be read.');
    } finally {
      if (id === readId.current) setReading(false);
    }
  }

  function importJson() {
    if (!canImportJson) return;
    let document;
    try { document = JSON.parse(json); }
    catch { setError(clientError('boundary_file_json', 'The boundary JSON is invalid.')); return; }
    setError(null);
    void act(() => importLayer(document));
  }
  async function importLayer(document: unknown) {
    const { record } = await workbenchApi('geometry-layers', validateGeometryLayer(document));
    await onChanged(); setSelected(record.id); setReviewed(null); setSharing(null);
  }

  async function refreshApprovedLayers() {
    try {
      await onChanged();
      setApprovalReadError(null);
    } catch (cause) {
      setApprovalReadError({ cause });
    }
  }

  function approve() {
    if (!record || !owned || reviewDisabled || reviewed !== record || approvalInFlight.current) return;
    approvalInFlight.current = true;
    void act(async () => {
      try {
        const { record: accepted }: { record: GeometryLayerRecord } = await workbenchApi(`geometry-layers/${record.id}/approve`, {
          expectedHash: record.contentHash, shareAggregate: share,
        });
        setReceipt({ id: accepted.id, contentHash: accepted.contentHash, ownerId: accepted.ownerId,
          name: accepted.document.name, visibility: accepted.visibility });
        setReviewed(null);
        setSharing({ record, value: accepted.visibility === 'shared_aggregate' });
        await refreshApprovedLayers();
      } finally {
        approvalInFlight.current = false;
      }
    });
  }
  function prepare() {
    if (busy || reading || !raw) return;
    try {
      const mapped = mapGeoJson(raw, idProperty || null, nameProperty || null);
      // A new mapping of the same bytes can reuse the researcher's citation and precision.
      // A different file must supply its own provenance.
      const metadata = draft?.rawInput?.text === raw ? draft : {
        version: 'workbench-geometry-1' as const, key: 'imported-boundaries', name: '', description: '',
        coordinateReferenceSystem: 'OGC:CRS84' as const, coordinatePrecisionDegrees: null,
        source: { url: '', title: '', publisher: '', license: '', retrievedAt: '', sourceRecordId: '', upstreamSha256: null },
      };
      setDraft({ ...metadata, ...mapped });
      setNeedsPrepare(false);
      setError(null);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setNeedsPrepare(true);
      setError(clientError('boundary_mapping', reason, { reason }));
    }
  }

  function copyMapping() {
    if (!canUseDraft || !draft) return;
    const text = JSON.stringify(draft, null, 2);
    setJson(text);
    setCopied({ text, input: draft.rawInput });
  }
  return <details className="field-panel"><summary className="font-semibold">{t('summary')}</summary>
    <p className="text-sm my-3">{t('intro')}</p>
    {access.capabilities.includes('dataset.import') && <>
      <label className="field-control">{t('read_file')}<input type="file" accept=".json,.geojson,application/geo+json" disabled={busy} onChange={e => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (file) void readFile(file);
      }} /></label>
      <div className="grid md:grid-cols-2 gap-4 mt-4"><div className="min-w-0">
        <label className="field-control">{t('mapped_json')}<textarea aria-label={t('mapped_json')} rows={6} spellCheck={false} value={json} onChange={e => editInput('json', e.target.value)} /></label>
        <button className="field-button mt-2" disabled={!canImportJson} onClick={importJson}>{t('import_json')}</button>
        <button className="field-button mt-2" disabled={busy} onClick={() => act(async () => { const data = await workbenchApi('geometry-catalog/world'); await importLayer(data.document); })}>{t('import_world')}</button>
      </div><div className="min-w-0">
        <label className="field-control">{t('source_geojson')}<textarea aria-label={t('source_geojson')} rows={6} spellCheck={false} value={raw} onChange={e => editInput('raw', e.target.value)} /></label>
        <div className="grid sm:grid-cols-2 gap-3 mt-2">
          <label className="field-control">{t('id_property')}<input value={idProperty} onChange={e => setIdProperty(e.target.value)} placeholder={t('id_placeholder')} /></label>
          <label className="field-control">{t('label_property')}<input value={nameProperty} onChange={e => setNameProperty(e.target.value)} placeholder={t('label_placeholder')} /></label>
        </div>
        <button className="field-button mt-2" disabled={busy || reading || !raw} onClick={prepare}>{t('prepare')}</button>
      </div></div>
      {draft && <form className="border-t mt-4 pt-4" onSubmit={e => { e.preventDefault(); if (canUseDraft) void act(() => importLayer(draft)); }}>
        <h3 className="font-semibold">{t('mapping_heading', { count: draft.features.length })}</h3>
        <p className="text-sm">{t('mapping_note')}</p>
        {!currentDraft && <p role="status">{t('mapping_stale')}</p>}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
          {(['key', 'name', 'description'] as const).map(key => <label className="field-control" key={key}>{t(DOCUMENT_KEYS[key])}<input required value={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.value })} /></label>)}
          {(['url', 'title', 'publisher', 'license', 'retrievedAt', 'sourceRecordId'] as const).map(key => <label className="field-control" key={key}>{t(SOURCE_KEYS[key])}<input required type={key === 'url' ? 'url' : 'text'} placeholder={key === 'retrievedAt' ? t('retrieved_placeholder') : undefined} value={draft.source[key]} onChange={e => setDraft({ ...draft, source: { ...draft.source, [key]: e.target.value } })} /></label>)}
          <label className="field-control">{t('precision')}<input type="number" min="0" step="any" placeholder={t('precision_placeholder')} value={draft.coordinatePrecisionDegrees ?? ''} onChange={e => setDraft({ ...draft, coordinatePrecisionDegrees: e.target.value === '' ? null : Number(e.target.value) })} /></label>
          <label className="field-control">{t('upstream_sha')}<input value={draft.source.upstreamSha256 ?? ''} onChange={e => setDraft({ ...draft, source: { ...draft.source, upstreamSha256: e.target.value || null } })} /></label>
        </div>
        <button type="button" className="field-button mt-3 mr-2" disabled={!canUseDraft} onClick={copyMapping}>{t('copy_mapping')}</button>
        <button className="field-button primary mt-3" disabled={!canUseDraft}>{t('import_mapping')}</button>
      </form>}
    </>}
    {error != null && <p className="field-error" role="alert">{errorText(error)}</p>}
    <label className="field-control mt-4">{t('review_version')}
      <select aria-label={t('review_version')} value={selected}
        className="w-full [appearance:base-select] whitespace-normal [overflow-wrap:anywhere] [&::picker(select)]:[appearance:base-select] [&::picker(select)]:w-[anchor-size(width)] [&::picker(select)]:rounded [&::picker(select)]:border-slate-400"
        onChange={e => { setSelected(e.target.value); setReviewed(null); setSharing(null); }}>
        <option value="" className="px-2 py-1.5">{t('select_version')}</option>
        {records.map(r => <option key={r.id} value={r.id}
          className="border-t border-slate-200 px-2 py-1.5 whitespace-normal [overflow-wrap:anywhere]">
          {r.document.name} · {wt.approval(r.approvalState)} · {r.id}
        </option>)}
      </select>
    </label>
    {record && <section className="mt-4 min-w-0" aria-label={t('boundary_review')}>
      <h3 className="font-semibold break-words">{record.document.name} · {wt.approval(record.approvalState)}</h3><p>{record.document.description}</p>
      <p className="text-sm break-words"><a href={record.document.source.url}>{record.document.source.publisher} · {record.document.source.title}</a> · {record.document.source.license} · {t('retrieved', { date: record.document.source.retrievedAt })}</p>
      <p className="text-sm break-words">{t('features_line', { count: record.document.features.length, crs: record.document.coordinateReferenceSystem,
        precision: record.document.coordinatePrecisionDegrees === null ? t('unspecified') : `${record.document.coordinatePrecisionDegrees}°`, visibility: wt.visibility(record.visibility) })}</p>
      <p className="text-xs [overflow-wrap:anywhere]">
        {t('version_id_line', { id: record.id })}<br />
        {t('hash_line', { hash: record.contentHash, by: record.approvedBy ?? t('nobody'), at: record.approvedAt ?? t('not_approved') })}
      </p>
      {collapsedRings(record.document).map(w => <p className="field-warning text-sm" key={`${w.featureId}:${w.polygonIndex}:${w.ringIndex}`}>{t('warning_collapsed', { feature: w.featureId, polygon: w.polygonIndex, ring: w.ringIndex })}</p>)}
      <GeometryFeatureTable features={record.document.features} />
      <button className="field-button mt-3" onClick={() => downloadText('watchdog-boundary.json', JSON.stringify(record.document, null, 2), 'application/json')}>{t('download')}</button>
      {owned && <div className="space-y-3 mt-4">
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={reviewed === record} disabled={reviewDisabled} onChange={e => setReviewed(e.target.checked ? record : null)} />{t('review_check')}</label>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={share} disabled={reviewDisabled} onChange={e => setSharing({ record, value: e.target.checked })} />{t('share')}</label>
        <button className="field-button primary" disabled={reviewDisabled || reviewed !== record} onClick={approve}>{record.approvalState === 'PROPOSED' ? t('approve') : t('update_sharing')}</button>
        {record.approvalState === 'APPROVED' && <button className="field-button ml-2" disabled={busy} onClick={() => act(async () => { await workbenchApi(`geometry-layers/${record.id}/revoke`, {}); await onChanged(); setReviewed(null); })}>{t('revoke')}</button>}
      </div>}
    </section>}
    {receipt && receipt.ownerId === access.principalId && <div className="mt-4 space-y-3">
      <div role="status" className="border rounded p-3 text-sm [overflow-wrap:anywhere]">
        <p className="font-semibold">{t('approval_receipt', { name: receipt.name })}</p>
        <p>{t('version_id_line', { id: receipt.id })}</p>
        <p>{t('receipt_hash', { hash: receipt.contentHash })}</p>
        <p>{wt.visibility(receipt.visibility)}</p>
      </div>
      {approvalReadError && <div>
        <p role="alert" className="field-error">{t('approval_read_failed')} {errorText(approvalReadError.cause)}</p>
        <button type="button" className="field-button mt-2" disabled={busy} onClick={() => void act(refreshApprovedLayers)}>{t('approval_read_retry')}</button>
      </div>}
    </div>}
  </details>;
}
