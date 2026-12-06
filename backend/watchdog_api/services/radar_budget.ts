import type { RadarStopReason } from '../../../shared/replication_radar';

/** Thrown by an evidence provider when reading one more response would exceed the request's evidence budget. */
export class RadarBudgetError extends Error {
  readonly code = 'radar_budget';
  constructor(readonly reason: RadarStopReason, message = `Radar request budget exceeded: ${reason}`) { super(message); this.name = 'RadarBudgetError'; }
}

export interface RadarConcurrencyConfig {
  maxPerOwner?: number | null;
  maxGlobal?: number | null;
  retryAfterSeconds?: number;
}

function nonnegativeInteger(value: number, field: keyof RadarConcurrencyConfig): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`radar.concurrency.${field} must be a nonnegative safe integer`);
  return value;
}

/** Counts in-flight reads for one router instance, across the full lifetime of each read. */
export class RadarReadAdmission {
  private readonly maxPerOwner: number | null;
  private readonly maxGlobal: number | null;
  readonly retryAfterSeconds: number;
  private readonly activeByOwner = new Map<string, number>();
  private active = 0;

  constructor(config: RadarConcurrencyConfig = {}) {
    if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new TypeError('radar.concurrency must be an object');
    this.maxPerOwner = config.maxPerOwner == null ? null : nonnegativeInteger(config.maxPerOwner, 'maxPerOwner');
    this.maxGlobal = config.maxGlobal == null ? null : nonnegativeInteger(config.maxGlobal, 'maxGlobal');
    this.retryAfterSeconds = config.retryAfterSeconds === undefined ? 1 : nonnegativeInteger(config.retryAfterSeconds, 'retryAfterSeconds');
  }

  acquire(owner: string): { release: () => void } | { scope: 'owner' | 'global' } {
    const ownerCount = this.activeByOwner.get(owner) ?? 0;
    if (this.maxPerOwner !== null && ownerCount >= this.maxPerOwner) return { scope: 'owner' };
    if (this.maxGlobal !== null && this.active >= this.maxGlobal) return { scope: 'global' };

    this.active++;
    this.activeByOwner.set(owner, ownerCount + 1);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.active--;
        const remaining = this.activeByOwner.get(owner)! - 1;
        if (remaining === 0) this.activeByOwner.delete(owner);
        else this.activeByOwner.set(owner, remaining);
      },
    };
  }
}
