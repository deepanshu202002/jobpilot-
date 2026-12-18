import { type PacingLimits, PolicyGuard } from '@jobpilot/core';
import type { SettingsRepository } from '@jobpilot/db';
import { PolicyViolationError } from '@jobpilot/shared';
import {
  canonicalizeUrl,
  cleanJobFieldText,
  computeDedupeHash,
  parseSourcePostedDate,
  validateJobForMessage,
} from '../normalize.js';
import type { NormalizedJob } from '../types.js';
import { Pacer, type StopReason } from './pacing.js';
import type { BoundingBox, BrowserPageLike } from './types.js';

export class SelectorDriftError extends Error {
  readonly siteId: string;
  readonly selector: string;
  readonly url: string;

  constructor(siteId: string, selector: string, url: string, message?: string) {
    super(
      message ??
        `Selector drift on ${siteId} at ${url}: "${selector}" returned 0 valid hydrated job cards`,
    );
    this.name = 'SelectorDriftError';
    this.siteId = siteId;
    this.selector = selector;
    this.url = url;
  }
}

export type CollectionStrategy =
  'url_pagination' | 'inner_scroll' | 'window_scroll' | 'load_more_button';

export interface SiteSelectors {
  card: string;
  cardFallback?: string;
  scrollContainer?: string;
  skeleton?: string;
  loadMoreButton?: string;
  idAttr?: string;
  idRegex?: string;
  title: string;
  titleFallback?: string;
  company: string;
  companyFallback?: string;
  location: string;
  locationFallback?: string;
  postedTime: string;
  link: string;
  description?: string;
  detailDescription?: string;
}

export interface PageUrlContext {
  keyword: string;
  location?: string;
  lookbackHours: number;
  pageNum: number;
  yearsOfExperience?: number | null;
  targetSeniorities?: string[];
}

export interface SiteCollectorConfig {
  id: string;
  name: string;
  allowedHosts: readonly string[];
  strategyOrder: readonly CollectionStrategy[];
  pageSize: number;
  maxPages: number;
  maxItems?: number;
  consecutiveNoGrowthLimit?: number;
  optInRequired?: boolean;
  pacing?: Partial<PacingLimits>;
  selectors: SiteSelectors;
  buildPageUrl: (ctx: PageUrlContext) => string;
  buildJobUrlFromId?: (id: string) => string;
}

export interface SourceRunStats {
  siteId: string;
  pagesVisited: number;
  scrollGestures: number;
  cardsSeen: number;
  newJobs: number;
  duplicates: number;
  browsingSeconds: number;
  stopReason: StopReason;
  error?: string;
}

export interface CollectListOptions {
  keyword: string;
  searchQuery?: string;
  location?: string;
  lookbackHours?: number;
  yearsOfExperience?: number | null;
  targetSeniorities?: string[];
  maxItems?: number;
  seed?: number;
  slowModeMultiplier?: number;
  activeHoursStart?: number | null;
  activeHoursEnd?: number | null;
  settingsRepo?: SettingsRepository;
  policyGuard?: PolicyGuard;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  gotoTimeoutMs?: number;
  shouldOpenDetail?: (job: NormalizedJob) => boolean;
  onNotifyUser?: (message: string) => Promise<void> | void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export interface ExtractedRawCard {
  stableId: string;
  title: string;
  company: string;
  location: string;
  url: string;
  postedText: string;
  snippet: string;
}

export function extractCardsFromDomSpec(spec: {
  siteId: string;
  baseUrl: string;
  selectors: SiteSelectors;
}): { rawCardCount: number; skeletonCount: number; cards: ExtractedRawCard[] } {
  interface DomEl {
    textContent?: string | null;
    innerText?: string;
    parentElement?: DomEl | null;
    matches(sel: string): boolean;
    querySelector(sel: string): DomEl | null;
    querySelectorAll(sel: string): ArrayLike<DomEl>;
    getAttribute(name: string): string | null;
    closest(sel: string): DomEl | null;
    cloneNode?(deep?: boolean): DomEl;
    remove?(): void;
  }
  interface DomDoc {
    querySelectorAll(sel: string): ArrayLike<DomEl>;
  }
  const doc = (globalThis as unknown as { document: DomDoc }).document;
  const { siteId, baseUrl, selectors } = spec;

  const skeletonSel =
    selectors.skeleton ?? '[class*="skeleton" i], [class*="shimmer" i], [aria-busy="true"]';
  const skeletonCount = doc.querySelectorAll(skeletonSel).length;

  let rawEls = Array.from(doc.querySelectorAll(selectors.card));
  if (rawEls.length === 0 && selectors.cardFallback) {
    rawEls = Array.from(doc.querySelectorAll(selectors.cardFallback));
  }

  const readVisibleText = (el: DomEl | null): string => {
    if (!el) return '';
    // LinkedIn SDUI pairs a visually-hidden accessibility span (.k3ia2y / .visually-hidden) with <span aria-hidden="true">.
    const ariaTextEl = el.querySelector('span[aria-hidden="true"]');
    const hasHiddenSibling = Boolean(
      el.querySelector('.visually-hidden, .sr-only, [class*="k3ia2y"]'),
    );
    const target = ariaTextEl && hasHiddenSibling ? ariaTextEl : el;
    if (typeof target.cloneNode === 'function') {
      const clone = target.cloneNode(true);
      const hidden = Array.from(
        clone.querySelectorAll('.visually-hidden, .sr-only, .k3ia2y, svg, [role="img"]'),
      );
      for (const h of hidden) {
        h.remove?.();
      }
      const txt = clone.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      if (txt) return txt;
    }
    return target.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  };

  const pickText = (root: DomEl, primary: string, fallback?: string): string => {
    if (primary) {
      const matches = Array.from(root.querySelectorAll(primary));
      for (const m of matches) {
        const txt = readVisibleText(m);
        if (txt) return txt;
      }
    }
    if (fallback) {
      const fMatches = Array.from(root.querySelectorAll(fallback));
      for (const m of fMatches) {
        const txt = readVisibleText(m);
        if (txt) return txt;
      }
    }
    return '';
  };

  const results: ExtractedRawCard[] = [];
  for (const el of rawEls) {
    // Skip skeleton placeholders still hydrating
    if (el.matches(skeletonSel) || el.querySelector(skeletonSel)) {
      const fullTxt = el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      if (!fullTxt) continue;
    }

    let href = '';
    if (selectors.link) {
      const linkEl = el.matches(selectors.link) ? el : el.querySelector(selectors.link);
      const rawHref = linkEl?.getAttribute('href') ?? '';
      if (rawHref && !rawHref.startsWith('#') && !rawHref.startsWith('javascript:')) {
        href = rawHref;
      }
    }
    if (!href) {
      const anyA = el.matches('a[href]') ? el : el.querySelector('a[href]');
      const rawHref = anyA?.getAttribute('href') ?? '';
      if (rawHref && !rawHref.startsWith('#') && !rawHref.startsWith('javascript:')) {
        href = rawHref;
      }
    }

    let stableId = selectors.idAttr ? (el.getAttribute(selectors.idAttr) ?? '') : '';
    if (stableId && selectors.idRegex) {
      const m = stableId.match(new RegExp(selectors.idRegex));
      if (m?.[1]) stableId = m[1];
    }

    let title = pickText(el, selectors.title, selectors.titleFallback);
    let company = pickText(el, selectors.company, selectors.companyFallback);
    let location = pickText(el, selectors.location, selectors.locationFallback);
    let postedText = selectors.postedTime ? pickText(el, selectors.postedTime) : '';
    const snippet = (el.innerText || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 700);

    // Site-specific resilient parsing for LinkedIn SDUI & Cutshort text layouts verified in Step 1
    if (siteId === 'linkedin' && (!title || !company)) {
      const pLines = Array.from(el.querySelectorAll('p'))
        .map((p) => readVisibleText(p))
        .filter((t) => t.length > 0 && !/connection works here|be an early applicant/i.test(t));
      if (!title && pLines[0]) title = pLines[0];
      if (!company && pLines[1]) company = pLines[1];
      if (!location && pLines[2]) location = pLines[2];
      if (!postedText) {
        const postedLine = pLines.find((l) => /ago|just now|today|yesterday/i.test(l));
        if (postedLine) postedText = postedLine;
      }
      if (!href && stableId && /^\d+$/.test(stableId)) {
        href = `https://www.linkedin.com/jobs/view/${stableId}/`;
      }
    }

    if (siteId === 'cuttshort') {
      if (!company) {
        const atMatch = snippet.match(
          /\bat\s+([^·|\n]+?)(?=\s*(?:[·|]|Posted\b|\d+\s+\w+\s+ago|$))/i,
        );
        if (atMatch?.[1]) company = atMatch[1].trim();
      }
      if (!postedText) {
        const pMatch = snippet.match(/(Posted\s+\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d+\s+\w+\s+ago)/i);
        if (pMatch?.[1]) postedText = pMatch[1];
      }
      if (!location) {
        const locMatch = snippet.match(
          /\b(Bengaluru|Bangalore|Hyderabad|Pune|Mumbai|Delhi|Gurugram|Gurgaon|Noida|Chennai|Kolkata|Tirupati|Remote)\b/i,
        );
        if (locMatch?.[1]) location = locMatch[1];
      }
    }

    if (!title || (!company && siteId !== 'greenhouse-generic')) {
      // Wait for hydration: require non-empty title & company
      continue;
    }

    let resolvedUrl = href;
    if (resolvedUrl) {
      try {
        resolvedUrl = new URL(resolvedUrl, baseUrl).toString();
      } catch {
        // leave as-is
      }
    }
    if (!stableId && resolvedUrl) {
      const idFromUrl = resolvedUrl.match(
        /\/(?:jobs\/view|job|jobs)\/[^/?#]*?(\d+)|([a-zA-Z0-9_-]{6,})\/?$/,
      );
      stableId = idFromUrl?.[1] ?? resolvedUrl;
    }
    if (!resolvedUrl || !resolvedUrl.startsWith('http')) continue;

    results.push({
      stableId: stableId || resolvedUrl,
      title,
      company: company || 'Employer',
      location,
      url: resolvedUrl,
      postedText: postedText || snippet,
      snippet,
    });
  }

  return { rawCardCount: rawEls.length, skeletonCount, cards: results };
}

export async function checkPageChallengeOrExpired(
  page: BrowserPageLike,
): Promise<{ stopReason: 'challenge' | 'session_expired' | null; detail?: string }> {
  const currentUrl = page.url();
  if (/\/(authwall|login|signin|checkpoint)\b/i.test(currentUrl)) {
    return {
      stopReason: 'session_expired',
      detail: `Redirected to login/checkpoint (${currentUrl}). Please sign in manually in Settings -> Browser Profile.`,
    };
  }

  const check = await page.evaluate(() => {
    interface CheckEl {
      getBoundingClientRect(): { width: number; height: number };
      innerText?: string;
    }
    interface CheckDoc {
      body?: { innerText?: string } | null;
      querySelectorAll(sel: string): ArrayLike<CheckEl>;
    }
    const doc = (globalThis as unknown as { document: CheckDoc }).document;
    const isVisible = (el: CheckEl): boolean => {
      const r = el.getBoundingClientRect();
      return r.width > 5 && r.height > 5;
    };

    const captchaEls = Array.from(
      doc.querySelectorAll(
        'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, [data-sitekey]',
      ),
    );
    const hasVisibleCaptcha = captchaEls.some(isVisible);

    const passwordEls = Array.from(doc.querySelectorAll('input[type="password"]'));
    const hasVisiblePassword = passwordEls.some(isVisible);

    const text = (doc.body?.innerText ?? '').slice(0, 4000);
    const hasChallengeText =
      /verify you are human|complete the captcha|i am not a robot|unusual activity detected|security verification/i.test(
        text,
      );
    const hasLoginWallText = hasVisiblePassword && /sign in|log in|enter your password/i.test(text);

    return { hasVisibleCaptcha, hasChallengeText, hasLoginWallText };
  });

  if (check.hasVisibleCaptcha || check.hasChallengeText) {
    return {
      stopReason: 'challenge',
      detail: `Challenge/CAPTCHA gate detected on ${currentUrl}. Stopping source immediately.`,
    };
  }
  if (check.hasLoginWallText) {
    return {
      stopReason: 'session_expired',
      detail: `Login required or session expired on ${currentUrl}. Please sign in manually.`,
    };
  }
  return { stopReason: null };
}

export class ListCollector {
  private readonly policyGuard: PolicyGuard;

  constructor(policyGuard?: PolicyGuard) {
    this.policyGuard = policyGuard ?? new PolicyGuard();
  }

  private async detectScrollContainerBox(
    page: BrowserPageLike,
    config: SiteCollectorConfig,
  ): Promise<BoundingBox | null> {
    return page.evaluate(
      ({ containerSel, cardSel }) => {
        interface RectEl {
          scrollHeight: number;
          clientHeight: number;
          parentElement?: RectEl | null;
          getBoundingClientRect(): { x: number; y: number; width: number; height: number };
        }
        interface DocWithStyle {
          querySelector(s: string): RectEl | null;
        }
        const g = globalThis as unknown as {
          document: DocWithStyle;
          getComputedStyle(el: RectEl): { overflowY?: string };
        };

        const toBox = (el: RectEl | null): BoundingBox | null => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          if (r.width < 40 || r.height < 80) return null;
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        };

        if (containerSel) {
          const explicit = g.document.querySelector(containerSel);
          if (explicit && explicit.scrollHeight > explicit.clientHeight + 20) {
            return toBox(explicit);
          }
        }

        // Auto-detect scrollable ancestor of the first job card
        const card = g.document.querySelector(cardSel);
        let cur: RectEl | null = card?.parentElement ?? null;
        while (cur) {
          const ov = g.getComputedStyle(cur).overflowY ?? '';
          if (cur.scrollHeight > cur.clientHeight + 30 && (ov === 'auto' || ov === 'scroll')) {
            return toBox(cur);
          }
          cur = cur.parentElement ?? null;
        }
        return null;
      },
      {
        containerSel: config.selectors.scrollContainer ?? null,
        cardSel: config.selectors.card,
      },
    );
  }

  private async triggerIntersectionObserver(
    page: BrowserPageLike,
    cardSelector: string,
    containerBottom?: number,
  ): Promise<void> {
    await page
      .evaluate(
        ({ sel, limitBottom }) => {
          interface ScrollableCard {
            getBoundingClientRect(): { bottom: number };
            scrollIntoView(opts?: { behavior?: string; block?: string }): void;
          }
          const g = globalThis as unknown as {
            innerHeight?: number;
            document: { querySelectorAll(s: string): ArrayLike<ScrollableCard> };
          };
          const cards = g.document.querySelectorAll(sel);
          const last = cards[cards.length - 1];
          if (last && typeof last.scrollIntoView === 'function') {
            const bottom = last.getBoundingClientRect().bottom;
            const fold = limitBottom ?? g.innerHeight ?? 900;
            // Only scroll forward when the last card is near or below the bottom edge so we never yank scrollTop backwards on virtualized lists
            if (bottom >= fold - 60) {
              last.scrollIntoView({ behavior: 'auto', block: 'nearest' });
            }
          }
        },
        { sel: cardSelector, limitBottom: containerBottom },
      )
      .catch(() => undefined);
  }

  private async waitForGrowth(
    page: BrowserPageLike,
    cardSelector: string,
    prevCount: number,
    timeoutMs: number,
    prevLastTitle?: string,
  ): Promise<void> {
    await page
      .evaluate(
        ({ sel, baseline, maxWait, tailTitle }) => {
          return new Promise<void>((resolve) => {
            interface TextNodeLike {
              textContent?: string | null;
            }
            interface MO {
              observe(target: unknown, opts: unknown): void;
              disconnect(): void;
            }
            const g = globalThis as unknown as {
              document: { body: unknown; querySelectorAll(s: string): ArrayLike<TextNodeLike> };
              MutationObserver?: new (cb: () => void) => MO;
            };
            const hasGrown = (): boolean => {
              const list = g.document.querySelectorAll(sel);
              if (list.length > baseline) return true;
              if (tailTitle && list.length > 0) {
                const lastTxt = (list[list.length - 1]?.textContent || '')
                  .replace(/\s+/g, ' ')
                  .trim();
                if (lastTxt && !lastTxt.includes(tailTitle)) return true;
              }
              return false;
            };
            if (hasGrown()) {
              resolve();
              return;
            }
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              obs?.disconnect();
              clearTimeout(timer);
              clearInterval(poll);
              resolve();
            };
            const obs = g.MutationObserver
              ? new g.MutationObserver(() => {
                  if (hasGrown()) {
                    finish();
                  }
                })
              : null;
            if (obs && g.document.body) {
              obs.observe(g.document.body, { childList: true, subtree: true });
            }
            const poll = setInterval(() => {
              if (hasGrown()) {
                finish();
              }
            }, 150);
            const timer = setTimeout(finish, maxWait);
          });
        },
        {
          sel: cardSelector,
          baseline: prevCount,
          maxWait: timeoutMs,
          tailTitle: prevLastTitle ?? '',
        },
      )
      .catch(() => undefined);
  }

  private async waitForHydration(
    page: BrowserPageLike,
    config: SiteCollectorConfig,
    baseUrl: string,
    timeoutMs = 8_000,
  ): Promise<{ rawCardCount: number; skeletonCount: number; cards: ExtractedRawCard[] }> {
    const start = Date.now();
    let last = { rawCardCount: 0, skeletonCount: 0, cards: [] as ExtractedRawCard[] };
    while (Date.now() - start < timeoutMs) {
      last = await page.evaluate(extractCardsFromDomSpec, {
        siteId: config.id,
        baseUrl,
        selectors: config.selectors,
      });
      if (last.cards.length > 0 && last.skeletonCount === 0) {
        return last;
      }
      if (last.cards.length > 0 && Date.now() - start >= 1500) {
        return last;
      }
      await page.waitForTimeout(250);
    }
    return last;
  }

  private normalizeCard(
    config: SiteCollectorConfig,
    c: ExtractedRawCard,
    searchQuery?: string,
  ): NormalizedJob {
    const cleanUrl = canonicalizeUrl(c.url);
    const normalizedLocation = cleanJobFieldText(c.location, 'location') || 'See posting';
    const cleanTitle = cleanJobFieldText(c.title, 'title');
    const cleanCompany = cleanJobFieldText(c.company, 'company');
    const cleanSnippet = cleanJobFieldText(c.snippet, 'snippet');
    const parsedDate = parseSourcePostedDate(c.postedText);
    const validity = validateJobForMessage({
      title: cleanTitle,
      company: cleanCompany,
      url: cleanUrl,
      postedAt: parsedDate.postedAt,
    });
    return {
      source: config.id,
      externalId: `${config.id}-${c.stableId}`.slice(0, 80),
      url: cleanUrl,
      company: cleanCompany,
      title: cleanTitle,
      location: normalizedLocation,
      remote: /remote/i.test(`${normalizedLocation} ${cleanTitle} ${cleanSnippet}`),
      description: cleanSnippet || `${cleanTitle} at ${cleanCompany}`,
      salaryText: null,
      postedAt: parsedDate.postedAt,
      sourcePostedText: parsedDate.sourcePostedText,
      dedupeHash: computeDedupeHash(cleanCompany, cleanTitle, normalizedLocation, cleanUrl),
      status: validity.valid ? 'new' : 'incomplete',
      searchQuery: searchQuery ?? null,
    };
  }

  async collect(
    page: BrowserPageLike,
    config: SiteCollectorConfig,
    options: CollectListOptions,
  ): Promise<{ jobs: NormalizedJob[]; stats: SourceRunStats }> {
    const guard = options.policyGuard ?? this.policyGuard;
    const maxItems = Math.min(options.maxItems ?? config.maxItems ?? 40, config.maxItems ?? 60);
    const noGrowthLimit = config.consecutiveNoGrowthLimit ?? 3;
    const lookbackHours = options.lookbackHours ?? 24;

    const pacer = new Pacer({
      siteId: config.id,
      limits: {
        ...config.pacing,
        maxPagesPerSession: Math.min(
          config.maxPages,
          config.pacing?.maxPagesPerSession ?? config.maxPages,
        ),
        slowModeMultiplier: options.slowModeMultiplier ?? config.pacing?.slowModeMultiplier ?? 1,
      },
      activeHoursStart: options.activeHoursStart,
      activeHoursEnd: options.activeHoursEnd,
      seed: options.seed,
      settingsRepo: options.settingsRepo,
      policyGuard: guard,
      sleepFn: options.sleepFn,
      nowFn: options.nowFn,
    });

    const stats: SourceRunStats = {
      siteId: config.id,
      pagesVisited: 0,
      scrollGestures: 0,
      cardsSeen: 0,
      newJobs: 0,
      duplicates: 0,
      browsingSeconds: 0,
      stopReason: 'exhausted',
    };

    const sessionGate = pacer.startSession();
    if (!sessionGate.allowed) {
      stats.stopReason = sessionGate.stopReason ?? 'daily_cap';
      stats.error = sessionGate.detail;
      options.onLog?.('warn', `${config.id}: skipped (${sessionGate.detail})`);
      return { jobs: [], stats };
    }

    const collected = new Map<string, NormalizedJob>();
    const addCards = (rawCards: ExtractedRawCard[]): number => {
      let added = 0;
      for (const rc of rawCards) {
        stats.cardsSeen += 1;
        if (collected.has(rc.stableId)) {
          stats.duplicates += 1;
          continue;
        }
        try {
          guard.assertAllowedJobUrl(rc.url, config.id, config.allowedHosts);
        } catch {
          continue;
        }
        const normalized = this.normalizeCard(config, rc, options.searchQuery ?? options.keyword);
        collected.set(rc.stableId, normalized);
        stats.newJobs += 1;
        added += 1;
        if (collected.size >= maxItems) break;
      }
      return added;
    };

    const useUrlPagination = config.strategyOrder.includes('url_pagination');
    const maxPages = useUrlPagination
      ? Math.min(config.maxPages, pacer.limits.maxPagesPerSession)
      : 1;

    try {
      for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
        const pageStop = pacer.recordPageVisit();
        if (pageStop) {
          stats.stopReason = pageStop;
          break;
        }

        const targetUrl = config.buildPageUrl({
          keyword: options.keyword,
          location: options.location,
          lookbackHours,
          pageNum,
          yearsOfExperience: options.yearsOfExperience,
          targetSeniorities: options.targetSeniorities,
        });
        guard.assertAllowedJobUrl(targetUrl, config.id, config.allowedHosts);

        if (pageNum > 1) {
          await pacer.wait(page, pacer.computeClickThinkTimeMs());
        }

        let resp = null;
        try {
          resp = await page.goto(targetUrl, {
            waitUntil: 'domcontentloaded',
            timeout: options.gotoTimeoutMs ?? 30_000,
          });
        } catch (navErr) {
          const bo = pacer.recordErrorAndBackoff();
          stats.stopReason = 'backoff';
          stats.error = navErr instanceof Error ? navErr.message : String(navErr);
          await pacer.wait(page, bo.backoffMs);
          if (bo.shouldAbort || (options.gotoTimeoutMs ?? 30_000) < 5_000) {
            await options.onNotifyUser?.(
              `${config.name} responded too slowly or timed out; backing off and ending session early.`,
            );
            break;
          }
          continue;
        }
        stats.pagesVisited += 1;
        const httpStatus = resp?.status() ?? 200;

        if (httpStatus === 429 || httpStatus >= 500) {
          const bo = pacer.recordErrorAndBackoff();
          stats.stopReason =
            httpStatus === 429 ? 'backoff' : bo.shouldAbort ? 'backoff' : 'backoff';
          stats.error = `HTTP ${httpStatus} from ${targetUrl}`;
          await pacer.wait(page, bo.backoffMs);
          if (httpStatus === 429 || bo.shouldAbort) {
            await options.onNotifyUser?.(
              `${config.name} returned HTTP ${httpStatus}; backing off and ending session early.`,
            );
            break;
          }
          continue;
        }
        pacer.resetBackoff();

        const wall = await checkPageChallengeOrExpired(page);
        if (wall.stopReason) {
          stats.stopReason = wall.stopReason;
          stats.error = wall.detail;
          await options.onNotifyUser?.(wall.detail ?? `Blocked on ${config.name}`);
          options.onLog?.('warn', `${config.id}: ${wall.detail}`);
          break;
        }

        const initial = await this.waitForHydration(page, config, page.url(), 9_000);
        const initialAdded = addCards(initial.cards);
        options.onLog?.(
          'info',
          `${config.id} page ${pageNum}: ${page.url()} -> ${initial.cards.length} hydrated card(s) (${initialAdded} new)`,
        );

        if (pageNum === 1 && initial.cards.length === 0) {
          const driftErr = new SelectorDriftError(config.id, config.selectors.card, page.url());
          stats.stopReason = 'selector_error';
          stats.error = driftErr.message;
          throw driftErr;
        }

        if (collected.size >= maxItems) {
          stats.stopReason = 'max_items';
          break;
        }

        // Scroll & load-more strategies on this page
        const scrollStrategies = config.strategyOrder.filter(
          (s) => s === 'inner_scroll' || s === 'window_scroll' || s === 'load_more_button',
        );

        let pageHadZeroGrowthOnUrlPage = initialAdded === 0;

        for (const strat of scrollStrategies) {
          if (collected.size >= maxItems) {
            stats.stopReason = 'max_items';
            break;
          }

          if (strat === 'load_more_button' && config.selectors.loadMoreButton) {
            let noGrowthClicks = 0;
            while (collected.size < maxItems && noGrowthClicks < noGrowthLimit) {
              const canScroll = pacer.canScrollNext();
              if (canScroll) {
                stats.stopReason = canScroll;
                break;
              }
              const btn = page.locator(config.selectors.loadMoreButton).first();
              if ((await btn.count()) === 0 || !(await btn.isVisible().catch(() => false))) {
                break;
              }
              await btn.scrollIntoViewIfNeeded?.().catch(() => undefined);
              const box = await btn.boundingBox().catch(() => null);
              const beforeCount = (
                await page.evaluate(extractCardsFromDomSpec, {
                  siteId: config.id,
                  baseUrl: page.url(),
                  selectors: config.selectors,
                })
              ).rawCardCount;

              if (box) {
                await pacer.humanClickBox(page, box);
              } else {
                await pacer.wait(page, pacer.computeClickThinkTimeMs());
                await btn.click();
              }

              await this.waitForGrowth(page, config.selectors.card, beforeCount, 4_500);
              const after = await this.waitForHydration(page, config, page.url(), 3_500);
              const newlyAdded = addCards(after.cards);
              if (newlyAdded > 0) pageHadZeroGrowthOnUrlPage = false;
              noGrowthClicks = newlyAdded === 0 ? noGrowthClicks + 1 : 0;
              await pacer.wait(page, pacer.computeScrollPauseMs(newlyAdded));
            }
          }

          if (strat === 'inner_scroll' || strat === 'window_scroll') {
            let containerBox: BoundingBox | null = null;
            if (strat === 'inner_scroll') {
              containerBox = await this.detectScrollContainerBox(page, config);
              if (!containerBox) continue; // Inner container not present; move to next strategy
            }

            let consecutiveNoGrowth = 0;
            while (collected.size < maxItems && consecutiveNoGrowth < noGrowthLimit) {
              const gate = pacer.canScrollNext();
              if (gate) {
                stats.stopReason = gate;
                break;
              }

              const beforeSnap = await page.evaluate(extractCardsFromDomSpec, {
                siteId: config.id,
                baseUrl: page.url(),
                selectors: config.selectors,
              });

              await pacer.scrollWithEasing(page, containerBox, 'down');
              stats.scrollGestures += 1;

              // Occasional small reverse scroll (~12%) then resume
              if (pacer.shouldReverseScroll()) {
                await pacer.scrollWithEasing(page, containerBox, 'up');
                stats.scrollGestures += 1;
              }

              await this.triggerIntersectionObserver(
                page,
                config.selectors.card,
                containerBox ? containerBox.y + containerBox.height : undefined,
              );
              await this.waitForGrowth(
                page,
                config.selectors.card,
                beforeSnap.rawCardCount,
                Math.round(3_500 * pacer.limits.slowModeMultiplier),
                beforeSnap.cards[beforeSnap.cards.length - 1]?.title,
              );

              const afterSnap = await this.waitForHydration(page, config, page.url(), 3_000);
              const newlyAdded = addCards(afterSnap.cards);
              if (newlyAdded > 0) pageHadZeroGrowthOnUrlPage = false;

              if (newlyAdded === 0) {
                consecutiveNoGrowth += 1;
              } else {
                consecutiveNoGrowth = 0;
              }

              await pacer.wait(page, pacer.computeScrollPauseMs(newlyAdded));
            }
          }
        }

        if (collected.size >= maxItems) {
          stats.stopReason = 'max_items';
          break;
        }
        if (stats.stopReason !== 'exhausted') break;
        if (pageNum > 1 && pageHadZeroGrowthOnUrlPage) {
          stats.stopReason = 'exhausted';
          break;
        }
      }

      // Open job detail views ONLY for passing new jobs, one tab at a time
      if (options.shouldOpenDetail && config.selectors.detailDescription) {
        const current = Array.from(collected.values());
        for (const job of current) {
          if (!options.shouldOpenDetail(job)) continue;
          const viewGate = pacer.recordJobView();
          if (viewGate) {
            stats.stopReason = viewGate;
            break;
          }
          try {
            guard.assertAllowedJobUrl(job.url, config.id, config.allowedHosts);
            await pacer.wait(page, pacer.computeClickThinkTimeMs());
            await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
            const desc = await page
              .locator(config.selectors.detailDescription)
              .first()
              .innerText()
              .catch(() => '');
            if (desc && desc.trim().length > job.description.length) {
              job.description = desc.replace(/\s+/g, ' ').trim();
            }
            await pacer.wait(page, pacer.computeReadTimeMs(job.description.length));
          } catch (err) {
            if (err instanceof PolicyViolationError) throw err;
            const bo = pacer.recordErrorAndBackoff();
            await pacer.wait(page, bo.backoffMs);
            if (bo.shouldAbort) {
              stats.stopReason = 'backoff';
              break;
            }
          }
        }
      }
    } finally {
      stats.browsingSeconds = pacer.endSession(
        stats.pagesVisited >= pacer.limits.maxPagesPerSession,
      );
    }

    return { jobs: Array.from(collected.values()), stats };
  }
}
