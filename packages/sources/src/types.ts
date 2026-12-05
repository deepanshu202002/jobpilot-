export interface NormalizedJob {
  source: string;
  externalId: string;
  url: string;
  company: string;
  title: string;
  location: string;
  remote: boolean;
  description: string;
  salaryText: string | null;
  postedAt: string | null;
  dedupeHash: string;
}

export interface SourcesConfig {
  greenhouseBoards: string[];
  leverSites: string[];
  ashbyBoards: string[];
  adzunaAppId?: string;
  adzunaAppKey?: string;
  adzunaCountry?: string;
  adzunaQueries?: string[];
  remotiveCategory?: string;
}

export interface SourceFetchOptions {
  lookbackHours: number;
  keywords: string[];
  config: SourcesConfig;
}

export interface JobSource {
  readonly id: string;
  readonly name: string;
  readonly allowedHosts: readonly string[];
  fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]>;
}
