import type { Page } from 'playwright';
import type { BrowserManager } from './browser-manager.js';

export interface ScrapedCard {
  title: string;
  company: string;
  location: string;
  url: string;
  snippet: string;
}

export class PersistentBrowserJobScraper {
  constructor(private readonly browserManager: BrowserManager) {}

  async withBrowserPage<T>(
    options: { headless?: boolean; onLog?: (msg: string) => void },
    fn: (page: Page) => Promise<T>,
  ): Promise<T> {
    return this.browserManager.withPersistentPage(options, (page) => fn(page));
  }

  async scrapeFirstPage(params: {
    url: string;
    cardSelector: string;
    fallbackLinkSelector?: string;
    limit: number;
    delayMs?: number;
    scrollSteps?: number;
    scrollDelayMs?: number;
    headless?: boolean;
    onLog?: (message: string) => void;
  }): Promise<ScrapedCard[]> {
    return this.browserManager.withPersistentPage(
      { headless: params.headless ?? true, onLog: params.onLog },
      async (page) => {
        await page.goto(params.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        const waitSel = [params.cardSelector, params.fallbackLinkSelector]
          .filter(Boolean)
          .join(', ');
        await page.waitForSelector(waitSel, { timeout: 10_000 }).catch(() => undefined);
        if (params.delayMs && params.delayMs > 0) {
          await page.waitForTimeout(params.delayMs);
        }

        const scrollSteps = params.scrollSteps ?? 5;
        const scrollDelayMs = params.scrollDelayMs ?? 800;
        for (let step = 0; step < scrollSteps; step++) {
          await page.evaluate((selector) => {
            const w = globalThis as unknown as {
              innerHeight?: number;
              scrollBy: (opts: { top: number; behavior?: string }) => void;
              document?: {
                querySelector: (s: string) => unknown;
                documentElement?: { scrollTop: number; clientHeight: number; scrollHeight: number };
              };
              getComputedStyle?: (el: unknown) => { overflowY?: string };
            };
            const delta = Math.max(550, Math.floor((w.innerHeight ?? 900) * 0.85));
            try {
              w.scrollBy({ top: delta, behavior: 'smooth' });
            } catch {
              const de = w.document?.documentElement;
              if (de) de.scrollTop += delta;
            }

            // Also scroll scrollable containers (e.g., LinkedIn split-pane list)
            const firstCard = w.document?.querySelector(selector) as
              { parentElement?: unknown } | null | undefined;
            let node: unknown = firstCard?.parentElement ?? null;
            for (let depth = 0; depth < 6 && node; depth++) {
              const el = node as {
                scrollHeight?: number;
                clientHeight?: number;
                scrollTop?: number;
                parentElement?: unknown;
              };
              const style = w.getComputedStyle?.(el);
              if (
                el.scrollHeight &&
                el.clientHeight &&
                el.scrollHeight > el.clientHeight + 40 &&
                (!style?.overflowY || /auto|scroll/i.test(style.overflowY))
              ) {
                el.scrollTop = (el.scrollTop ?? 0) + delta;
              }
              node = el.parentElement ?? null;
            }
          }, waitSel);
          await page.waitForTimeout(scrollDelayMs);
        }

        // Wait briefly for lazy-rendered cards after the final scroll
        await page.waitForTimeout(800);

        const extracted = await page.evaluate(
          ({ cardSelector, fallbackLinkSelector, max }) => {
            interface DomEl {
              textContent?: string | null;
              parentElement?: DomEl | null;
              matches(sel: string): boolean;
              querySelector(sel: string): DomEl | null;
              querySelectorAll(sel: string): ArrayLike<DomEl>;
              getAttribute(name: string): string | null;
              closest(sel: string): DomEl | null;
            }
            interface DomDoc {
              querySelectorAll(sel: string): ArrayLike<DomEl>;
            }
            const doc = (globalThis as unknown as { document: DomDoc }).document;
            const titleSel =
              'a.title, .job-card-list__title, .job-card-container__link, h2 a, h3 a, h2, h3, .title, [class*="title"], a';
            const companySel =
              '.comp-name, a.subTitle, .job-card-container__primary-description, .artdeco-entity-lockup__subtitle, .company, [class*="company"], [data-company]';
            const locSel =
              '.locWdth, .loc-wrap, .job-card-container__metadata-wrapper li, .loc, .location, [class*="locat"], [class*="city"]';

            const pickBestHref = (el: DomEl): string => {
              if (fallbackLinkSelector) {
                const match = el.matches(fallbackLinkSelector)
                  ? el
                  : el.querySelector(fallbackLinkSelector);
                const href = match?.getAttribute('href') ?? '';
                if (href && !href.startsWith('#') && !href.startsWith('javascript:')) return href;
              }
              const anchors = el.matches('a[href]')
                ? [el]
                : Array.from(el.querySelectorAll('a[href]'));
              for (const a of anchors) {
                const href = a.getAttribute('href') ?? '';
                if (href && !href.startsWith('#') && !href.startsWith('javascript:')) return href;
              }
              return '';
            };

            const cleanNodeText = (node: DomEl | null): string => {
              if (!node) return '';
              const ariaEl = node.querySelector('span[aria-hidden="true"]');
              const hasHidden = Boolean(
                node.querySelector('.visually-hidden, .sr-only, [class*="k3ia2y"]'),
              );
              const target = ariaEl && hasHidden ? ariaEl : node;
              const rawClone = (target as { cloneNode?: (deep: boolean) => DomEl }).cloneNode?.(
                true,
              );
              if (rawClone) {
                const drop = Array.from(
                  rawClone.querySelectorAll(
                    '.visually-hidden, .sr-only, .k3ia2y, svg, [role="img"]',
                  ),
                );
                for (const d of drop) {
                  (d as { remove?: () => void }).remove?.();
                }
                const txt = rawClone.textContent?.replace(/\s+/g, ' ').trim() ?? '';
                if (txt) return txt;
              }
              return target.textContent?.replace(/\s+/g, ' ').trim() ?? '';
            };

            const primaryEls = Array.from(doc.querySelectorAll(cardSelector));
            const fromPrimary = primaryEls.slice(0, max).map((el) => {
              const titleEl = el.querySelector(titleSel);
              const companyEl = el.querySelector(companySel);
              const locEl = el.querySelector(locSel);
              return {
                title:
                  cleanNodeText(titleEl) || el.getAttribute('title')?.trim() || 'Untitled Role',
                company: cleanNodeText(companyEl),
                location: cleanNodeText(locEl),
                url: pickBestHref(el),
                snippet: el.textContent?.replace(/\s+/g, ' ').trim().slice(0, 600) ?? '',
              };
            });

            const validPrimary = fromPrimary.filter((c) => Boolean(c.url));
            if (validPrimary.length > 0 || !fallbackLinkSelector) {
              return { usedFallback: false, rawCount: primaryEls.length, cards: validPrimary };
            }

            // Fallback: match invariant job link URLs directly and walk up to the card container
            const linkEls = Array.from(doc.querySelectorAll(fallbackLinkSelector));
            const seenUrls = new Set<string>();
            const fallbackCards: typeof validPrimary = [];
            for (const link of linkEls) {
              const href = link.getAttribute('href') ?? '';
              if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
              if (seenUrls.has(href)) continue;
              seenUrls.add(href);

              const card =
                link.closest(
                  'article, li, [class*="tuple"], [class*="card"], [class*="job"], [data-job-id]',
                ) ??
                link.parentElement ??
                link;
              const titleText =
                link.textContent?.trim() ||
                link.getAttribute('title')?.trim() ||
                card.querySelector(titleSel)?.textContent?.trim() ||
                'Untitled Role';
              const companyText = card.querySelector(companySel)?.textContent?.trim() ?? '';
              const locText = card.querySelector(locSel)?.textContent?.trim() ?? '';

              fallbackCards.push({
                title: titleText,
                company: companyText,
                location: locText,
                url: href,
                snippet: card.textContent?.replace(/\s+/g, ' ').trim().slice(0, 600) ?? '',
              });
              if (fallbackCards.length >= max) break;
            }
            return { usedFallback: true, rawCount: linkEls.length, cards: fallbackCards };
          },
          {
            cardSelector: params.cardSelector,
            fallbackLinkSelector: params.fallbackLinkSelector ?? null,
            max: params.limit,
          },
        );

        const resolved = extracted.cards
          .map((c) => {
            try {
              return { ...c, url: new URL(c.url, params.url).toString() };
            } catch {
              return c;
            }
          })
          .filter((c) => c.url.startsWith('http'));

        params.onLog?.(
          `${page.url()} -> extracted ${resolved.length} job(s) (raw=${extracted.rawCount}, mode=${extracted.usedFallback ? 'link-fallback' : 'card-selector'})`,
        );

        return resolved;
      },
    );
  }
}
