import type { BrowserPageLike } from '../browser/types.js';

export interface ScrapedJobCard {
  title: string;
  company: string;
  location: string;
  url: string;
  snippet: string;
}

export interface BrowserJobScraper {
  scrapeFirstPage(params: {
    url: string;
    cardSelector: string;
    fallbackLinkSelector?: string;
    limit: number;
    delayMs?: number;
    scrollSteps?: number;
    scrollDelayMs?: number;
    headless?: boolean;
    onLog?: (message: string) => void;
  }): Promise<ScrapedJobCard[]>;
  withBrowserPage?<T>(
    options: { headless?: boolean; onLog?: (msg: string) => void },
    fn: (page: BrowserPageLike) => Promise<T>,
  ): Promise<T>;
}

export function randomHumanDelayMs(min = 1800, max = 3800): number {
  return Math.floor(min + Math.random() * (max - min));
}
