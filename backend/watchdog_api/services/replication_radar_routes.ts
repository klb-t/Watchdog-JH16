import { Router } from 'express';
import type { PaperRecord } from '../../../shared/automation';
import type { RadarConfig, RadarEvidenceProvider, RadarPageInfo, RadarStopReason } from '../../../shared/replication_radar';
import { RadarBudgetError, RadarReadAdmission, type RadarConcurrencyConfig } from './radar_budget';
import { requireCapability } from '../api/auth_routes';
import { buildReplicationRadar } from './replication_radar';

export interface RadarPaperRepository { papers(ownerId: string): PaperRecord[] }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const positiveInteger = (raw: unknown): number | null | undefined => {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,15}$/.test(raw)) return undefined;
  return Number(raw);
};

/** Mount explicitly behind the installation gate; nothing is exposed by merely importing this module. */
export function buildReplicationRadarRouter(options: {
  repository: RadarPaperRepository;
  /** Read previously frozen records scoped to this owner, with no search or side effects. The evidence budget (bytes) comes from the route. */
  providerForOwner: (ownerId: string, budget: { maxEvidenceBytes: number | null; signal: AbortSignal }) => RadarEvidenceProvider;
  config: RadarConfig & { concurrency?: RadarConcurrencyConfig };
  /** Injected clock (ms) for the time budget; tests only. */
  now?: () => number;
}) {
  const now = options.now ?? (() => Date.now());
  const router = Router();
  const admission = new RadarReadAdmission(options.config.enabled ? options.config.concurrency : undefined);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (options.config.enabled !== true) return res.status(404).end();
    next();
  });
  router.use(requireCapability('run.create'));
  // Query: `limit` (papers per page) and `after` (exclusive paper-id cursor, papers are ordered by id). The configured budgets
  // (config.limits; null = unlimited) always apply; a request may only ask for LESS. When a page is cut short - by the page size,
  // the time budget or the evidence-bytes budget - `page` says so and gives `nextAfter` to continue; ranking is within the page.
  router.get('/', async (req, res, next) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    let release: (() => void) | undefined;
    try {
      const owner = req.principal!.id;
      const limits = options.config.limits ?? { maxPapers: null, maxEvidenceBytes: null, maxDurationMs: null };
      const asked = positiveInteger(req.query.limit);
      if (asked === undefined || (req.query.after !== undefined && typeof req.query.after !== 'string')) return res.status(400).json({ error: 'invalid_page_query' });
      const limit = asked === null ? limits.maxPapers : limits.maxPapers === null ? asked : Math.min(asked, limits.maxPapers);
      const after = typeof req.query.after === 'string' ? req.query.after : null;
      const slot = admission.acquire(owner);
      if ('scope' in slot) {
        const { retryAfterSeconds } = admission;
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({ error: 'radar_concurrency_limit', scope: slot.scope, retryAfterSeconds });
      }
      release = slot.release;
      res.once('close', cancel);
      if (res.destroyed) return;
      const ordered = [...options.repository.papers(owner)].sort((a, b) => compare(a.id, b.id));
      const remaining = after === null ? ordered : ordered.filter(p => compare(p.id, after) > 0);
      const slice = limit === null ? remaining : remaining.slice(0, limit);
      const { signal } = controller;
      const provider = options.providerForOwner(owner, { maxEvidenceBytes: limits.maxEvidenceBytes, signal });
      // Some archive reads cannot be interrupted. Keep the slot until that read
      // settles, then discard its result and stop before the next paper.
      const cancellableProvider: RadarEvidenceProvider = {
        async getRecordsForPaper(paper) {
          signal.throwIfAborted();
          const records = await provider.getRecordsForPaper(paper);
          signal.throwIfAborted();
          return records;
        },
      };
      const started = now();
      const stopReason = (): RadarStopReason | null => limits.maxDurationMs !== null && now() - started > limits.maxDurationMs ? 'time_budget' : null;
      let result;
      try { result = await buildReplicationRadar(slice, cancellableProvider, options.config, { stopReason }); }
      catch (error) {
        if (signal.aborted) return;
        if (error instanceof RadarBudgetError) return res.status(413).json({ error: 'radar_paper_evidence_over_budget', reason: error.reason, paperId: slice[0]?.id ?? null, hint: 'continue with after=<this paper id>' });
        throw error;
      }
      if (signal.aborted) return;
      const processed = result.stoppedBefore ? slice.findIndex(p => p.id === result.stoppedBefore!.paperId) : slice.length;
      const left = remaining.length - processed;
      const page: RadarPageInfo = {
        after, limit, totalPapers: ordered.length, remainingPapers: left, processedPapers: processed,
        complete: left === 0, nextAfter: left === 0 ? null : slice[processed - 1]?.id ?? after,
        stopReason: result.stoppedBefore?.reason ?? (left > 0 ? 'page_limit' : null), rankingScope: 'this_page_only', evidence: provider.usage?.() ?? null,
      };
      res.json({ ...result, page });
    } catch (error) {
      if (!controller.signal.aborted) next(error);
    } finally {
      res.off('close', cancel);
      release?.();
    }
  });
  router.all('/', (_req, res) => { res.setHeader('Allow', 'GET, HEAD'); res.status(405).json({ error: 'read_only_resource' }); });
  return router;
}
