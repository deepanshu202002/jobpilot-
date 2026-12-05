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
    limit: number;
    delayMs?: number;
  }): Promise<ScrapedJobCard[]>;
}

export function randomHumanDelayMs(min = 1800, max = 3800): number {
  return Math.floor(min + Math.random() * (max - min));
}
