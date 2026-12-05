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

  async scrapeFirstPage(params: {
    url: string;
    cardSelector: string;
    limit: number;
    delayMs?: number;
  }): Promise<ScrapedCard[]> {
    return this.browserManager.withPersistentPage({ headless: true }, async (page) => {
      await page.goto(params.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      if (params.delayMs && params.delayMs > 0) {
        await page.waitForTimeout(params.delayMs);
      }

      const cards = await page.$$eval(
        params.cardSelector,
        (els, max) =>
          els.slice(0, max).map((el) => {
            const anchor = el.querySelector('a[href]');
            const titleEl = el.querySelector('h2, h3, .title, a');
            const companyEl = el.querySelector('.comp-name, .company, [data-company]');
            const locEl = el.querySelector('.loc, .location');
            return {
              title: titleEl?.textContent?.trim() ?? 'Untitled Role',
              company: companyEl?.textContent?.trim() ?? '',
              location: locEl?.textContent?.trim() ?? '',
              url: anchor?.getAttribute('href') ?? '',
              snippet: el.textContent?.replace(/\s+/g, ' ').trim().slice(0, 600) ?? '',
            };
          }),
        params.limit,
      );

      return cards
        .map((c) => {
          try {
            return { ...c, url: new URL(c.url, params.url).toString() };
          } catch {
            return c;
          }
        })
        .filter((c) => c.url.startsWith('http'));
    });
  }
}
