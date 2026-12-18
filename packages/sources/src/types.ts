import type { SettingsRepository } from '@jobpilot/db';
import type { SourceRunStats } from './browser/list-collector.js';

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
  sourcePostedText?: string | null;
  dedupeHash: string;
  status?: 'new' | 'incomplete';
  searchQuery?: string | null;
}

export interface SourcesConfig {
  greenhouseBoards: string[];
  leverSites: string[];
  ashbyBoards: string[];
  adzunaAppId?: string;
  adzunaAppKey?: string;
  adzunaCountry?: string;
  adzunaQueries?: string[];
  careerUrls?: string[];
  remotiveCategory?: string;
}

export interface SourceFetchOptions {
  lookbackHours: number;
  keywords: string[];
  locations?: string[];
  yearsOfExperience?: number | null;
  targetSeniorities?: string[];
  excludedTitleKeywords?: string[];
  config: SourcesConfig;
  visible?: boolean;
  slowModeMultiplier?: number;
  activeHoursStart?: number | null;
  activeHoursEnd?: number | null;
  settingsRepo?: SettingsRepository;
  onNotifyUser?: (message: string) => Promise<void> | void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export interface JobSource {
  readonly id: string;
  readonly name: string;
  readonly allowedHosts: readonly string[];
  fetchRecent(options: SourceFetchOptions): Promise<NormalizedJob[]>;
  getLastRunStats?(): SourceRunStats | null;
}
