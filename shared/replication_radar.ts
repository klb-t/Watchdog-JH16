import type { PaperRecord } from './automation';

/** A frozen record supplied by a search-records adapter; no search is performed here. */
export interface RadarEvidenceRecord {
  id: string;
  responseSha256: string;
  contentKind: 'observation' | 'inference';
  fields: Record<string, unknown>;
  [metadata: string]: unknown;
}
/** What a provider has read so far in one request (informational; reported to the caller, never hidden). */
export interface RadarEvidenceUsage { indexedResponses: number; responsesRead: number; evidenceBytes: number }
export interface RadarEvidenceProvider {
  getRecordsForPaper(paper: PaperRecord): Promise<RadarEvidenceRecord[]>;
  usage?(): RadarEvidenceUsage;
}
/** Budget of ONE read-only GET. A preset in radar.json, not a scientific parameter; `null` means unlimited. A GET that hits a
 *  budget is answered PARTIALLY and says so (see RadarPageInfo); it never silently returns a truncated ranking as complete. */
export interface RadarLimits { maxPapers: number | null; maxEvidenceBytes: number | null; maxDurationMs: number | null }
export type RadarStopReason = 'time_budget' | 'evidence_bytes_budget';
export interface RadarConfig {
  enabled: boolean;
  limits?: RadarLimits;
  dimensions: Array<{
    id: string;
    source: { field: string[]; contentKind: 'observation' | 'inference' };
    reducer: 'single' | 'mean';
    function: { kind: 'affine'; scale: number; offset: number };
  }>;
  queue: null | {
    kind: 'weighted_ratio';
    numerator: Array<{ dimension: string; weight: number }>;
    denominator: string;
  };
}
export interface RadarInterval { lower: number; upper: number }
export interface RadarProvenance { recordId: string; responseSha256: string; field: string[] }
export interface RadarDimension {
  id: string;
  sourceKind: 'observation' | 'inference';
  status: 'observed' | 'missing';
  value: number | null;
  uncertainty: RadarInterval | null;
  provenance: RadarProvenance[];
}
export interface RadarCandidate {
  paperId: string;
  dimensions: RadarDimension[];
  score: { value: number | null; uncertainty: RadarInterval | null } | null;
}
export interface RadarResult {
  candidates: RadarCandidate[];
  sha256: string;
  /** Present only when the run ended early: the first paper NOT processed and why. The hash covers the processed papers only. */
  stoppedBefore?: { paperId: string; reason: RadarStopReason };
}
/** Explicit page information of a radar GET. Ranking applies within the returned page only. */
export interface RadarPageInfo {
  after: string | null; limit: number | null; totalPapers: number; remainingPapers: number; processedPapers: number;
  complete: boolean; nextAfter: string | null; stopReason: RadarStopReason | 'page_limit' | null;
  rankingScope: 'this_page_only'; evidence: RadarEvidenceUsage | null;
}
