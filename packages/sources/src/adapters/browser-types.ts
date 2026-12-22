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

export function pickRotatedKeyword(
  keywords: readonly string[],
  fallback: string,
  siteId: string,
  settingsRepo?: { get<T>(key: string): T | null; set<T>(key: string, value: T): void },
): string {
  if (keywords.length === 0) return fallback;
  if (keywords.length === 1 || !settingsRepo) return keywords[0] ?? fallback;
  const key = `query_rotation_idx:${siteId}`;
  const prev = settingsRepo.get<{ idx?: number }>(key)?.idx ?? 0;
  const idx = Math.abs(prev) % keywords.length;
  settingsRepo.set(key, { idx: (idx + 1) % keywords.length });
  return keywords[idx] ?? keywords[0] ?? fallback;
}
