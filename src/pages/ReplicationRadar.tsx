import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import radarConfig from '../../config/replication/radar.json';
import bundle from '../../config/ui/replication-radar.json';
import type { RadarCandidate, RadarPageInfo, RadarResult } from '../../shared/replication_radar';
import { useUiText } from '../lib/ui_text';

/** The server answers with the engine result plus explicit page information (limits, partial answers, cursor). */
export type RadarResponse = RadarResult & { page?: RadarPageInfo };
type RadarPageProps = { load?: (signal: AbortSignal, after?: string | null) => Promise<RadarResponse>; enabled?: boolean };

async function loadRadar(signal: AbortSignal, after: string | null = null): Promise<RadarResponse> {
  const query = after ? `?after=${encodeURIComponent(after)}` : '';
  const response = await fetch(`/api/replication-radar${query}`, { credentials: 'same-origin', signal, headers: { Accept: 'application/json' } });
  return readRadarResponse(response);
}

type LoadFailure = { status?: number; code?: string; scope?: string; retryAfterSeconds?: number; skipAfter?: string };

export async function readRadarResponse(response: Response): Promise<RadarResponse> {
  if (response.ok) return response.json();
  const failure: LoadFailure = { status: response.status };
  if (response.status === 413 || response.status === 429) {
    const body = await response.json().catch(() => null);
    if (response.status === 429) {
      let seconds: unknown;
      if (body?.error === 'radar_concurrency_limit') {
        failure.code = body.error;
        failure.scope = body.scope;
        seconds = body.retryAfterSeconds;
      } else if (body?.error?.code === 'rate_limited') {
        failure.code = body.error.code;
      }
      const header = response.headers.get('Retry-After');
      if (header !== null && /^\d+$/.test(header)) seconds = Number(header);
      if (typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds >= 0) failure.retryAfterSeconds = seconds;
    } else if (body?.error === 'radar_paper_evidence_over_budget' && typeof body.paperId === 'string' && body.paperId.length > 0) {
      failure.skipAfter = body.paperId;
    }
  }
  throw Object.assign(new Error(`HTTP ${response.status}`), failure);
}

function useText() {
  const ui = useUiText(bundle);
  return { ...ui, dimension: (id: string) => ui.tCode('dimension_', id) === id ? id : ui.tCode('dimension_', id) };
}

function CandidateCard({ candidate, t, dimension }: { candidate: RadarCandidate; t: T; dimension: (id: string) => string }) {
  return <article className="rounded border bg-white p-4 space-y-3 min-w-0" data-testid="radar-candidate">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <h2 className="font-semibold break-all">{candidate.paperId}</h2>
      <p className="text-sm">{candidate.score?.value === null || candidate.score === null ? t('queue_value_missing') : t('queue_value', { value: candidate.score.value })}
        {candidate.score?.uncertainty && <span className="text-slate-600"> {t('uncertainty_range', { lower: candidate.score.uncertainty.lower, upper: candidate.score.uncertainty.upper })}</span>}
      </p>
    </header>
    <dl className="grid gap-3 md:grid-cols-2">
      {candidate.dimensions.map(item => <div key={item.id} className="rounded border p-3 min-w-0">
        <dt className="font-medium">{dimension(item.id)}</dt>
        <dd className="mt-1">{item.status === 'missing' || item.value === null ? t('missing_value') : item.value}
          {item.uncertainty && <span className="text-slate-600"> {t('uncertainty_range', { lower: item.uncertainty.lower, upper: item.uncertainty.upper })}</span>}
        </dd>
        <dd className="text-xs text-slate-600">{t(item.sourceKind === 'inference' ? 'source_inference' : 'source_observation')}</dd>
        {item.provenance.length > 0 ? <details className="mt-2 text-sm"><summary className="cursor-pointer underline">{t('trace', { count: item.provenance.length })}</summary>
          <ul className="mt-2 space-y-2">{item.provenance.map((source, index) => <li key={`${source.recordId}:${index}`} className="break-all border-t pt-2">
            <p>{t('record_id', { id: source.recordId })}</p><p>{t('record_hash', { hash: source.responseSha256 })}</p>
            <p>{t('field_path', { path: source.field.join('.') })}</p>
          </li>)}</ul>
        </details> : <p className="mt-2 text-sm text-slate-600">{t('no_trace')}</p>}
      </div>)}
    </dl>
  </article>;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

/**
 * Starts a load ONLY when the installation profile enables the radar: a disabled radar makes no request at all.
 * Returns the cleanup (abort). Kept apart from the component so "disabled => no data read" is testable without a DOM.
 */
export function startRadarLoad(enabled: boolean, load: NonNullable<RadarPageProps['load']>, after: string | null,
  on: { start: () => void; result: (value: RadarResponse) => void; error: (reason: unknown) => void; end: () => void }): () => void {
  if (!enabled) return () => {};
  const controller = new AbortController(); on.start();
  load(controller.signal, after).then(value => { if (!controller.signal.aborted) on.result(value); })
    .catch(reason => { if (!controller.signal.aborted) on.error(reason); })
    .finally(() => { if (!controller.signal.aborted) on.end(); });
  return () => controller.abort();
}

export function loadErrorKey(reason: unknown) {
  const error = reason as LoadFailure | null;
  if (error?.status === 429 && error.code === 'rate_limited') return 'error_concurrency';
  if (error?.status === 429 && error.code === 'radar_concurrency_limit') {
    if (error.scope === 'owner') return 'error_concurrency_owner';
    if (error.scope === 'global') return 'error_concurrency_global';
    return 'error_concurrency';
  }
  const status = error?.status;
  return status === 403 || status === 401 ? 'error_forbidden' : status === 404 ? 'error_server_disabled' : status === 413 ? 'error_over_budget' : 'load_error';
}

export function RadarLoadErrorView({ reason, t, onRetry, onContinue }: {
  reason: unknown; t: T; onRetry: () => void; onContinue?: (after: string) => void;
}) {
  const key = loadErrorKey(reason);
  const { retryAfterSeconds: seconds, skipAfter } = (reason as LoadFailure | null) ?? {};
  return <section className="space-y-2">
    <p role="alert" className="text-red-800 break-words">{t(key)}
      {seconds !== undefined && <> {t('retry_after', { seconds })}</>}
      {skipAfter && <> {t('stopped_before', { id: skipAfter })}</>}
    </p>
    <button type="button" className="rounded border px-3 py-1" onClick={onRetry}>{t('retry_load')}</button>
    {skipAfter && onContinue && <button type="button" className="rounded border px-3 py-1 break-all" onClick={() => onContinue(skipAfter)}>
      {t('skip_paper', { id: skipAfter })}
    </button>}
  </section>;
}

/** Keep the same live region in the DOM from before loading until the last page. */
export function RadarPageStatus({ result, loading, failed, t }: { result: RadarResponse | null; loading: boolean; failed: boolean; t: T }) {
  const page = result?.page;
  return <div role="status" aria-atomic="true">
    {loading && <p>{t('loading')}</p>}
    {result && (loading || failed) && <p>{t('previous_page_results')}</p>}
    {page && <p className="text-sm text-slate-600" data-testid="radar-page-summary">
      {t(page.complete ? 'last_page_summary' : 'page_summary', { processed: page.processedPapers, total: page.totalPapers })}
    </p>}
    {result && !page && !loading && !failed && <p>{t('results_loaded')}</p>}
  </div>;
}

/** The queue as the server returned it, including whether it is a partial page. */
export function RadarResultView({ result, t, dimension, onNext }: { result: RadarResponse; t: T; dimension: (id: string) => string; onNext?: (after: string) => void }) {
  const page = result.page;
  return <section className="space-y-4" data-testid="radar-result">
    <p className="text-sm text-slate-600 break-all">{t('result_hash', { hash: result.sha256 })}</p>
    {page && !page.complete && <div className="rounded border border-amber-400 bg-amber-50 p-3 space-y-2" data-testid="radar-partial">
      <h2 className="font-semibold">{t('partial_title')}</h2>
      <p>{t('partial_body', { processed: page.processedPapers, remaining: page.remainingPapers, reason: t(`stop_${page.stopReason ?? 'unknown'}`) })}</p>
      {result.stoppedBefore && <p>{t('stopped_before', { id: result.stoppedBefore.paperId })}</p>}
      {page.nextAfter && onNext && <button type="button" className="rounded border px-3 py-1" onClick={() => onNext(page.nextAfter!)}>{t('next_page')}</button>}
    </div>}
    {!result.candidates.length && page?.complete !== false && <p>{t('empty_queue')}</p>}
    <div className="space-y-3">{result.candidates.map(candidate => <CandidateCard key={candidate.paperId} candidate={candidate} t={t} dimension={dimension} />)}</div>
  </section>;
}

/** Read-only page over frozen radar inputs. The installation profile is the authoritative rollout gate. */
export function ReplicationRadar({ load = loadRadar, enabled = radarConfig.enabled }: RadarPageProps) {
  // Switching the installation gate retires the entire load, cursor and cached page.
  return <RadarScreen key={enabled ? 'enabled' : 'disabled'} enabled={enabled} load={load} />;
}

function accessWithdrawn(reason: unknown) {
  const status = (reason as LoadFailure | null)?.status;
  return status === 401 || status === 403 || status === 404;
}

function RadarScreen({ enabled, load }: Required<RadarPageProps>) {
  const { t, dimension } = useText();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusBeforeResult = useRef<Element | null>(null);
  const [result, setResult] = useState<RadarResponse | null>(null), [error, setError] = useState<unknown>(null), [loading, setLoading] = useState(false);
  const [after, setAfter] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    function replaceResult(value: RadarResponse | null) {
      const focused = document.activeElement;
      focusBeforeResult.current = heading.current?.closest('main')?.contains(focused) ? focused : null;
      setResult(value);
    }
    return startRadarLoad(enabled, load, after, {
      start: () => { setLoading(true); setError(null); },
      result: replaceResult,
      error: reason => {
        if (accessWithdrawn(reason)) replaceResult(null);
        setError(reason);
      },
      end: () => setLoading(false),
    });
  }, [enabled, load, after, attempt]);

  useLayoutEffect(() => {
    // The reader can enter a previous paper's details while waiting for the new page.
    const previous = focusBeforeResult.current;
    if (previous && !previous.isConnected && document.activeElement === document.body) heading.current?.focus();
    focusBeforeResult.current = null;
  }, [result]);

  // The initiating button disappears during loading. Move focus while it still
  // exists; a later response must respect wherever the reader has since moved.
  function requestPage(cursor: string | null) {
    heading.current?.focus();
    if (cursor === after) setAttempt(n => n + 1);
    else setAfter(cursor);
  }

  return <main className="p-4 md:p-8 max-w-6xl mx-auto space-y-5 min-w-0" data-testid="replication-radar-page">
    <header><h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold">{t('title')}</h1><p className="mt-2 text-slate-600">{t('intro')}</p></header>
    {!enabled && <section className="rounded border border-amber-400 bg-amber-50 p-4 space-y-2" role="status" data-testid="radar-disabled">
      <h2 className="font-semibold">{t('disabled_title')}</h2><p>{t('disabled_body')}</p>
      <p>{t('dimensions_title')}</p><ul className="list-disc pl-6">{radarConfig.dimensions.map(d => <li key={d.id}>{dimension(d.id)}</li>)}</ul>
      <p>{t('queue_not_configured')}</p>
    </section>}
    {enabled && <RadarPageStatus result={result} loading={loading} failed={error !== null} t={t} />}
    {enabled && error !== null && <RadarLoadErrorView reason={error} t={t} onRetry={() => requestPage(accessWithdrawn(error) ? null : after)} onContinue={requestPage} />}
    {enabled && result && <RadarResultView result={result} t={t} dimension={dimension} onNext={loading || error !== null ? undefined : requestPage} />}
  </main>;
}
