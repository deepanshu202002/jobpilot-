import { type PacingLimits, PolicyGuard } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import type { BoundingBox, BrowserPageLike } from './types.js';

export type StopReason =
  | 'exhausted'
  | 'max_items'
  | 'max_time'
  | 'max_pages'
  | 'max_gestures'
  | 'daily_cap'
  | 'session_cooldown'
  | 'outside_active_hours'
  | 'challenge'
  | 'selector_error'
  | 'session_expired'
  | 'backoff';

export interface DailyBudgetRecord {
  pages: number;
  jobViews: number;
  browsingSeconds: number;
}

export interface PacingRuntimeOptions {
  siteId: string;
  limits?: Partial<PacingLimits>;
  activeHoursStart?: number | null; // 0..23 inclusive
  activeHoursEnd?: number | null; // 1..24 exclusive
  seed?: number;
  settingsRepo?: SettingsRepository;
  policyGuard?: PolicyGuard;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
}

/** Deterministic Mulberry32 PRNG in [0, 1). */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Sample from a skewed log-normal distribution clamped cleanly within [minMs, maxMs].
 */
export function sampleLogNormalMs(
  rng: () => number,
  minMs: number,
  maxMs: number,
  sigma = 0.45,
): number {
  const safeMin = Math.max(0, minMs);
  const safeMax = Math.max(safeMin + 1, maxMs);
  const u1 = Math.max(1e-7, rng());
  const u2 = Math.max(1e-7, rng());
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  const median = safeMin + (safeMax - safeMin) * 0.35;
  const raw = median * Math.exp(sigma * z);
  return Math.round(Math.min(safeMax, Math.max(safeMin, raw)));
}

export class Pacer {
  readonly siteId: string;
  readonly limits: PacingLimits;
  readonly rng: () => number;
  private readonly activeHoursStart: number | null;
  private readonly activeHoursEnd: number | null;
  private readonly settingsRepo?: SettingsRepository;
  private readonly sleepFn?: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  private sessionStartMs = 0;
  private pagesThisSession = 0;
  private scrollGesturesThisPage = 0;
  private backoffLevel = 0;
  readonly recordedDelaysMs: number[] = [];

  constructor(options: PacingRuntimeOptions) {
    this.siteId = options.siteId;
    const guard = options.policyGuard ?? new PolicyGuard();
    this.limits = guard.enforcePacingLimits(options.siteId, options.limits ?? {});
    this.rng = createSeededRng(options.seed ?? Math.floor(Date.now() % 2_147_483_647));
    this.activeHoursStart = options.activeHoursStart ?? null;
    this.activeHoursEnd = options.activeHoursEnd ?? null;
    this.settingsRepo = options.settingsRepo;
    this.sleepFn = options.sleepFn;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private todayKey(): string {
    return new Date(this.nowFn()).toISOString().slice(0, 10);
  }

  getDailyUsage(): DailyBudgetRecord {
    const key = `source_daily:${this.siteId}:${this.todayKey()}`;
    return (
      this.settingsRepo?.get<DailyBudgetRecord>(key) ?? {
        pages: 0,
        jobViews: 0,
        browsingSeconds: 0,
      }
    );
  }

  private saveDailyUsage(usage: DailyBudgetRecord): void {
    const key = `source_daily:${this.siteId}:${this.todayKey()}`;
    this.settingsRepo?.set(key, usage);
  }

  startSession(): { allowed: boolean; stopReason?: StopReason; detail?: string } {
    const now = this.nowFn();
    if (
      this.activeHoursStart !== null &&
      this.activeHoursEnd !== null &&
      Number.isFinite(this.activeHoursStart) &&
      Number.isFinite(this.activeHoursEnd)
    ) {
      const hour = new Date(now).getHours();
      const inWindow =
        this.activeHoursStart <= this.activeHoursEnd
          ? hour >= this.activeHoursStart && hour < this.activeHoursEnd
          : hour >= this.activeHoursStart || hour < this.activeHoursEnd;
      if (!inWindow) {
        return {
          allowed: false,
          stopReason: 'outside_active_hours',
          detail: `Outside configured active hours (${this.activeHoursStart}:00-${this.activeHoursEnd}:00)`,
        };
      }
    }

    const cooldown = this.settingsRepo?.get<{ untilMs?: number }>(`source_cooldown:${this.siteId}`);
    if (cooldown?.untilMs && now < cooldown.untilMs) {
      return {
        allowed: false,
        stopReason: 'session_cooldown',
        detail: `Session cooldown active until ${new Date(cooldown.untilMs).toLocaleTimeString()}`,
      };
    }

    const daily = this.getDailyUsage();
    if (
      daily.pages >= this.limits.dailyMaxPages ||
      daily.jobViews >= this.limits.dailyMaxJobViews ||
      daily.browsingSeconds >= this.limits.dailyMaxBrowsingMinutes * 60
    ) {
      return {
        allowed: false,
        stopReason: 'daily_cap',
        detail: `Daily budget reached for ${this.siteId} (pages ${daily.pages}/${this.limits.dailyMaxPages}, views ${daily.jobViews}/${this.limits.dailyMaxJobViews})`,
      };
    }

    this.sessionStartMs = now;
    this.pagesThisSession = 0;
    this.scrollGesturesThisPage = 0;
    this.backoffLevel = 0;
    return { allowed: true };
  }

  endSession(recordCooldown = false): number {
    const elapsedSec = Math.max(0, Math.round((this.nowFn() - this.sessionStartMs) / 1000));
    const daily = this.getDailyUsage();
    this.saveDailyUsage({
      ...daily,
      browsingSeconds: daily.browsingSeconds + elapsedSec,
    });
    if (recordCooldown && this.pagesThisSession >= this.limits.maxPagesPerSession) {
      const cooldownMs = this.limits.cooldownMinutes * 60_000;
      this.settingsRepo?.set(`source_cooldown:${this.siteId}`, {
        untilMs: this.nowFn() + cooldownMs,
      });
    }
    return elapsedSec;
  }

  recordPageVisit(): StopReason | null {
    const daily = this.getDailyUsage();
    if (daily.pages >= this.limits.dailyMaxPages) return 'daily_cap';
    if (this.pagesThisSession >= this.limits.maxPagesPerSession) return 'max_pages';
    if (this.nowFn() - this.sessionStartMs >= this.limits.maxSessionDurationMs) return 'max_time';
    this.pagesThisSession += 1;
    this.scrollGesturesThisPage = 0;
    this.saveDailyUsage({ ...daily, pages: daily.pages + 1 });
    return null;
  }

  recordJobView(): StopReason | null {
    const daily = this.getDailyUsage();
    if (daily.jobViews >= this.limits.dailyMaxJobViews) return 'daily_cap';
    this.saveDailyUsage({ ...daily, jobViews: daily.jobViews + 1 });
    return null;
  }

  canScrollNext(): StopReason | null {
    if (this.nowFn() - this.sessionStartMs >= this.limits.maxSessionDurationMs) {
      return 'max_time';
    }
    const daily = this.getDailyUsage();
    const liveSec = Math.round((this.nowFn() - this.sessionStartMs) / 1000);
    if (daily.browsingSeconds + liveSec >= this.limits.dailyMaxBrowsingMinutes * 60) {
      return 'daily_cap';
    }
    if (this.scrollGesturesThisPage >= this.limits.maxScrollGesturesPerPage) {
      return 'max_gestures';
    }
    return null;
  }

  computeScrollPauseMs(newCardsCount: number): number {
    const mult = this.limits.slowModeMultiplier;
    const bonusPerCard = 220 + Math.round(this.rng() * 180);
    const growthBonus = Math.min(6_000, Math.max(0, newCardsCount) * bonusPerCard);
    let base = sampleLogNormalMs(
      this.rng,
      this.limits.minScrollPauseMs,
      this.limits.maxScrollPauseMs,
    );
    // ~12% chance of a natural longer reading pause (5s - 15s)
    if (this.rng() < 0.12) {
      base = sampleLogNormalMs(this.rng, 5_000, 15_000, 0.35);
    }
    return Math.max(this.limits.minScrollPauseMs, Math.round((base + growthBonus) * mult));
  }

  computeClickThinkTimeMs(): number {
    const base = sampleLogNormalMs(
      this.rng,
      this.limits.minClickThinkMs,
      this.limits.maxClickThinkMs,
    );
    return Math.max(this.limits.minClickThinkMs, Math.round(base * this.limits.slowModeMultiplier));
  }

  computeReadTimeMs(descriptionLength: number): number {
    const scaled =
      this.limits.minReadTimeMs + Math.min(14_000, Math.max(0, descriptionLength) * 1.4);
    const jitter = 0.85 + this.rng() * 0.4;
    return Math.max(
      this.limits.minReadTimeMs,
      Math.round(scaled * jitter * this.limits.slowModeMultiplier),
    );
  }

  shouldReverseScroll(): boolean {
    // ~12% probability to briefly scroll back up slightly, like a human re-checking a listing
    return this.rng() < 0.12;
  }

  recordErrorAndBackoff(): { backoffMs: number; shouldAbort: boolean } {
    this.backoffLevel += 1;
    const raw = Math.min(30_000, 2_000 * Math.pow(2, this.backoffLevel - 1));
    const jittered = Math.round(raw * (0.85 + this.rng() * 0.3) * this.limits.slowModeMultiplier);
    return {
      backoffMs: jittered,
      shouldAbort: this.backoffLevel >= 3,
    };
  }

  resetBackoff(): void {
    this.backoffLevel = 0;
  }

  async wait(page: BrowserPageLike | null, ms: number): Promise<void> {
    const clamped = Math.max(0, Math.round(ms));
    this.recordedDelaysMs.push(clamped);
    if (this.sleepFn) {
      await this.sleepFn(clamped);
      return;
    }
    if (page) {
      await page.waitForTimeout(clamped);
      return;
    }
    await new Promise((r) => setTimeout(r, clamped));
  }

  /**
   * Perform eased human-like mouse-wheel scroll inside a container box (or viewport),
   * never jumping directly to the bottom or setting scrollTop directly.
   */
  async scrollWithEasing(
    page: BrowserPageLike,
    containerBox: BoundingBox | null,
    direction: 'down' | 'up' = 'down',
  ): Promise<number> {
    this.scrollGesturesThisPage += 1;

    const box = containerBox ?? { x: 80, y: 120, width: 1100, height: 700 };
    const pointerX = box.x + box.width * (0.35 + this.rng() * 0.3);
    const pointerY = box.y + box.height * (0.35 + this.rng() * 0.3);
    await page.mouse.move(Math.round(pointerX), Math.round(pointerY), {
      steps: 4 + Math.floor(this.rng() * 4),
    });

    // Vary distance per gesture (~40% to 90% of container height, skewed; shorter when nudging up)
    const ratio =
      direction === 'up'
        ? 0.15 + this.rng() * 0.15
        : 0.4 + Math.min(0.5, Math.max(0, (sampleLogNormalMs(this.rng, 400, 900) - 400) / 1000));
    const totalDistance = Math.round(box.height * ratio) * (direction === 'up' ? -1 : 1);

    // Eased wheel curve: accelerate -> cruise -> decelerate across 6 increments
    const weights = [0.08, 0.16, 0.26, 0.24, 0.16, 0.1];
    for (const w of weights) {
      const tickDelta = Math.round(totalDistance * w);
      if (tickDelta !== 0) {
        await page.mouse.wheel(0, tickDelta);
      }
      const tickWait = Math.round((35 + this.rng() * 55) * this.limits.slowModeMultiplier);
      await this.wait(page, tickWait);
    }

    // Slight mouse drift inside container between gestures
    await page.mouse.move(
      Math.round(pointerX + (this.rng() - 0.5) * 32),
      Math.round(pointerY + (this.rng() - 0.5) * 24),
      { steps: 3 },
    );

    return totalDistance;
  }

  async humanClickBox(page: BrowserPageLike, box: BoundingBox): Promise<void> {
    await this.wait(page, this.computeClickThinkTimeMs());
    const targetX = Math.round(box.x + box.width * (0.35 + this.rng() * 0.3));
    const targetY = Math.round(box.y + box.height * (0.35 + this.rng() * 0.3));
    await page.mouse.move(targetX, targetY, { steps: 6 + Math.floor(this.rng() * 5) });
    await this.wait(page, Math.round((120 + this.rng() * 180) * this.limits.slowModeMultiplier));
    await page.mouse.click(targetX, targetY);
  }
}
