import crypto from 'node:crypto';
import type { CompanyContextFact, Profile } from '@jobpilot/shared';
import {
  cleanJobFieldText,
  collectGroundingFromBackendPayloads,
  formatFriendlyPostedDate,
  sanitizePlainPhoneText,
} from '@jobpilot/shared';
import { type PolicyGuard, sanitizeUntrustedText, wrapUntrustedData } from '@jobpilot/core';
import type {
  AgentRepository,
  ContactsRepository,
  JobRepository,
  ProfileRepository,
  SettingsRepository,
} from '@jobpilot/db';

export type HybridSearchScope = 'auto' | 'internal' | 'company' | 'role' | 'market';

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string | null;
}

export interface WebSearchProvider {
  readonly id: string;
  readonly requiresKey: boolean;
  search(
    sanitizedQuery: string,
    options: { maxResults: number; timeoutMs: number },
  ): Promise<WebSearchHit[]>;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_WEB_CALLS_PER_MINUTE = 10;
const INJECTION_LINE_RE =
  /\b(ignore\s+(?:all\s+)?previous\s+instructions|system\s+prompt|tool_call|execute\s+bash|submit_application|confirmation\s*code)\b/gi;

function sanitizeSnippetText(raw: string): string {
  return sanitizeUntrustedText(raw)
    .replace(INJECTION_LINE_RE, '[redacted directive]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
}

/**
 * Removes personal info (emails, phone numbers, URLs, home addresses, resume cues,
 * and user's own name/contact details) before sending any query to a web search API.
 */
export function sanitizeWebSearchQuery(rawQuery: string, profile?: Profile | null): string {
  let q = rawQuery
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ' ')
    .replace(/(?:\+?\d[\d\s().-]{6,}\d)/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(
      /\b\d{1,5}\s+[A-Za-z0-9.\s]{2,25}\b(?:street|st|road|rd|avenue|ave|lane|ln|blvd|apt|apartment|flat|floor)\b/gi,
      ' ',
    )
    .replace(
      /\b(?:my\s+(?:resume|cv|experience|skills?|phone|email|address|profile)|from\s+my\s+cv)\b/gi,
      ' ',
    );

  if (profile) {
    const piiTokens = [profile.fullName, profile.email, profile.phone].filter(
      (v) => v && v.trim().length >= 3,
    );
    for (const pii of piiTokens) {
      const escaped = pii.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      q = q.replace(new RegExp(escaped, 'gi'), ' ');
    }
  }

  return q.replace(/\s+/g, ' ').trim().slice(0, 140);
}

export class TavilyWebSearchProvider implements WebSearchProvider {
  readonly id = 'tavily';
  readonly requiresKey = true;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async search(
    sanitizedQuery: string,
    options: { maxResults: number; timeoutMs: number },
  ): Promise<WebSearchHit[]> {
    const res = await this.fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        query: sanitizedQuery,
        search_depth: 'basic',
        max_results: Math.max(1, Math.min(5, options.maxResults)),
        include_answer: false,
      }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Tavily HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
    };
    return (data.results ?? [])
      .filter((r) => typeof r.url === 'string' && r.url.startsWith('http'))
      .slice(0, options.maxResults)
      .map((r) => ({
        title: sanitizeSnippetText(r.title || 'Web result'),
        url: r.url!,
        snippet: sanitizeSnippetText(r.content || ''),
        publishedAt: r.published_date ?? null,
      }));
  }
}

export class BraveWebSearchProvider implements WebSearchProvider {
  readonly id = 'brave';
  readonly requiresKey = true;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async search(
    sanitizedQuery: string,
    options: { maxResults: number; timeoutMs: number },
  ): Promise<WebSearchHit[]> {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', sanitizedQuery);
    url.searchParams.set('count', String(Math.max(1, Math.min(5, options.maxResults))));
    const res = await this.fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'x-subscription-token': this.apiKey,
      },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Brave Search HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      web?: {
        results?: Array<{ title?: string; url?: string; description?: string; age?: string }>;
      };
    };
    return (data.web?.results ?? [])
      .filter((r) => typeof r.url === 'string' && r.url.startsWith('http'))
      .slice(0, options.maxResults)
      .map((r) => ({
        title: sanitizeSnippetText(r.title || 'Web result'),
        url: r.url!,
        snippet: sanitizeSnippetText(r.description || ''),
        publishedAt: r.age ?? null,
      }));
  }
}

export class DuckDuckGoFreeSearchProvider implements WebSearchProvider {
  readonly id = 'duckduckgo_free';
  readonly requiresKey = false;

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(
    sanitizedQuery: string,
    options: { maxResults: number; timeoutMs: number },
  ): Promise<WebSearchHit[]> {
    const apiUrl = new URL('https://api.duckduckgo.com/');
    apiUrl.searchParams.set('q', sanitizedQuery);
    apiUrl.searchParams.set('format', 'json');
    apiUrl.searchParams.set('no_html', '1');
    apiUrl.searchParams.set('skip_disambig', '1');

    const hits: WebSearchHit[] = [];
    const res = await this.fetchImpl(apiUrl.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`DuckDuckGo HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      Heading?: string;
      AbstractText?: string;
      AbstractURL?: string;
      RelatedTopics?: Array<{
        Text?: string;
        FirstURL?: string;
        Topics?: Array<{ Text?: string; FirstURL?: string }>;
      }>;
    };

    if (data.AbstractText && data.AbstractURL && data.AbstractURL.startsWith('http')) {
      hits.push({
        title: sanitizeSnippetText(data.Heading || sanitizedQuery),
        url: data.AbstractURL,
        snippet: sanitizeSnippetText(data.AbstractText),
      });
    }

    for (const topic of data.RelatedTopics ?? []) {
      const subItems = Array.isArray(topic.Topics) ? topic.Topics : [topic];
      for (const t of subItems) {
        if (hits.length >= options.maxResults) break;
        if (t.FirstURL && t.FirstURL.startsWith('http') && t.Text) {
          hits.push({
            title: sanitizeSnippetText(t.Text.split(' - ')[0] || 'Result'),
            url: t.FirstURL,
            snippet: sanitizeSnippetText(t.Text),
          });
        }
      }
      if (hits.length >= options.maxResults) break;
    }

    return hits.slice(0, options.maxResults);
  }
}

export interface HybridSearchOutput {
  question: string;
  scope: HybridSearchScope;
  sanitizedWebQuery: string;
  fromJobsData: string[];
  fromWeb: Array<{ title: string; url: string; snippet: string }>;
  webStatus:
    'ok' | 'skipped_internal_sufficient' | 'disabled_local_only' | 'rate_limited' | 'unavailable';
  webProviderId: string | null;
  webWarning?: string;
  uncertaintyNote?: string;
  companySaved?: string | null;
  formattedText: string;
  untrustedWebWrapped: string | null;
  groundedData: {
    urls: string[];
    titles: string[];
    numbers: string[];
  };
}

export interface DetectedAtsBoard {
  provider: 'greenhouse' | 'lever' | 'ashby' | 'smartrecruiters' | 'workable';
  boardSlug: string;
  boardUrl: string;
}

export interface DeepResearchResult {
  objective: string;
  queriesUsed: string[];
  pagesFetched: Array<{ url: string; viaBrowser: boolean; excerpt: string }>;
  detectedAts: DetectedAtsBoard | null;
  companySaved: string | null;
  findings: Array<{ text: string; sourceUrl: string }>;
  warnings: string[];
  formattedText: string;
  untrustedWebWrapped: string | null;
}

export function decomposeResearchQueries(
  objective: string,
  company?: string | null,
  profile?: Profile | null,
): string[] {
  const cleanObjective = sanitizeWebSearchQuery(objective, profile);
  const candidates: string[] = [];
  if (cleanObjective) candidates.push(cleanObjective);
  if (company && company.trim()) {
    const c = sanitizeWebSearchQuery(company, profile);
    if (c) {
      candidates.push(`${c} official careers engineering jobs`);
      candidates.push(`${c} greenhouse lever ashby job board`);
    }
  } else if (cleanObjective) {
    candidates.push(`${cleanObjective} official documentation engineering`);
  }
  return Array.from(new Set(candidates.map((q) => q.trim()).filter(Boolean))).slice(0, 3);
}

export function detectAtsBoardFromText(sourceUrl: string, htmlOrText: string): DetectedAtsBoard | null {
  const haystack = `${sourceUrl}\n${htmlOrText}`;
  const patterns: Array<{
    provider: DetectedAtsBoard['provider'];
    re: RegExp;
    buildUrl: (slug: string) => string;
  }> = [
    {
      provider: 'greenhouse',
      re: /https?:\/\/(?:boards|job-boards)\.greenhouse\.io\/([a-z0-9_-]+)/i,
      buildUrl: (slug) => `https://boards.greenhouse.io/${slug}`,
    },
    {
      provider: 'lever',
      re: /https?:\/\/jobs\.lever\.co\/([a-z0-9_-]+)/i,
      buildUrl: (slug) => `https://jobs.lever.co/${slug}`,
    },
    {
      provider: 'ashby',
      re: /https?:\/\/jobs\.ashbyhq\.com\/([a-z0-9_-]+)/i,
      buildUrl: (slug) => `https://jobs.ashbyhq.com/${slug}`,
    },
    {
      provider: 'smartrecruiters',
      re: /https?:\/\/jobs\.smartrecruiters\.com\/([a-z0-9_-]+)/i,
      buildUrl: (slug) => `https://jobs.smartrecruiters.com/${slug}`,
    },
    {
      provider: 'workable',
      re: /https?:\/\/apply\.workable\.com\/([a-z0-9_-]+)/i,
      buildUrl: (slug) => `https://apply.workable.com/${slug}`,
    },
  ];
  for (const p of patterns) {
    const m = haystack.match(p.re);
    if (m?.[1]) {
      return { provider: p.provider, boardSlug: m[1], boardUrl: p.buildUrl(m[1]) };
    }
  }
  return null;
}

function stripHtmlForResearch(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class HybridSearchService {
  private readonly cache = new Map<string, { expiresAt: number; hits: WebSearchHit[] }>();
  private readonly webCallTimestamps: number[] = [];

  constructor(
    private readonly deps: {
      jobs: JobRepository;
      profile: ProfileRepository;
      contacts: ContactsRepository;
      settings: SettingsRepository;
      policyGuard: PolicyGuard;
      agentRepo?: AgentRepository;
      resolveWebProvider?: () => WebSearchProvider | null;
      fetchImpl?: typeof fetch;
      browserInspectFallback?: (url: string) => Promise<{ title: string; text: string }>;
    },
  ) {}

  private pickWebProvider(): WebSearchProvider | null {
    if (this.deps.resolveWebProvider) {
      return this.deps.resolveWebProvider();
    }
    const tavilyKey = (process.env.TAVILY_API_KEY || '').trim();
    if (tavilyKey) return new TavilyWebSearchProvider(tavilyKey);
    const braveKey = (process.env.BRAVE_SEARCH_API_KEY || '').trim();
    if (braveKey) return new BraveWebSearchProvider(braveKey);
    return new DuckDuckGoFreeSearchProvider();
  }

  private detectCompanyCandidate(question: string, explicitCompany?: string | null): string | null {
    if (explicitCompany && explicitCompany.trim()) {
      return cleanJobFieldText(explicitCompany, 'company') || explicitCompany.trim();
    }
    const isPattern = question.match(/\b(?:is|at|about|for|like)\s+([A-Z][A-Za-z0-9&.-]{1,28})\b/);
    if (isPattern?.[1]) return isPattern[1].trim();
    return null;
  }

  async search(params: {
    question: string;
    scope?: HybridSearchScope;
    company?: string;
    jobId?: string;
    maxWebResults?: number;
  }): Promise<HybridSearchOutput> {
    const scope = params.scope ?? 'auto';
    const maxWeb = Math.max(1, Math.min(4, params.maxWebResults ?? 3));
    const profile = this.deps.profile.getProfile();
    const localOnlyMode = Boolean(profile?.preferences.localOnlyMode);

    // 1. Internal JobPilot data first (keyword + semantic context)
    const { items: storedJobs } = this.deps.jobs.list({
      page: 1,
      pageSize: 500,
      sortBy: 'fetchedAt',
      sortDir: 'desc',
    });
    const activeJobs = storedJobs.filter((j) => j.status !== 'incomplete');
    const qTokens = params.question
      .toLowerCase()
      .split(/[^a-z0-9+#]+/)
      .filter(
        (t) =>
          t.length >= 2 &&
          ![
            'what',
            'this',
            'like',
            'more',
            'with',
            'from',
            'roles',
            'role',
            'typical',
            'about',
            'hiring',
          ].includes(t),
      );

    const targetJob = params.jobId ? this.deps.jobs.getById(params.jobId) : null;
    const companyHint = this.detectCompanyCandidate(
      params.question,
      params.company ?? targetJob?.company ?? null,
    );

    const scoredInternal = activeJobs
      .map((j) => {
        const hay =
          `${j.title} ${j.company} ${j.location} ${j.description.slice(0, 600)}`.toLowerCase();
        let hits = 0;
        for (const tok of qTokens) {
          if (hay.includes(tok)) hits += tok === (companyHint ?? '').toLowerCase() ? 3 : 1;
        }
        if (companyHint && j.company.toLowerCase().includes(companyHint.toLowerCase())) {
          hits += 4;
        }
        if (targetJob && j.id === targetJob.id) hits += 10;
        return { job: j, hits };
      })
      .filter((x) => x.hits > 0)
      .sort(
        (a, b) =>
          b.hits - a.hits || (b.job.latestScore?.score ?? 0) - (a.job.latestScore?.score ?? 0),
      );

    const fromJobsData: string[] = [];
    const internalUrls: string[] = [];
    const internalTitles: string[] = [];

    if (scoredInternal.length > 0) {
      const sample = scoredInternal.slice(0, 4);
      const countByStatus = {
        matched: scoredInternal.filter(
          (x) =>
            x.job.status === 'scored' ||
            x.job.status === 'pending_approval' ||
            x.job.status === 'approved' ||
            x.job.status === 'applied',
        ).length,
        skippedOrRejected: scoredInternal.filter(
          (x) => x.job.status === 'skipped' || x.job.status === 'rejected_gate',
        ).length,
      };
      fromJobsData.push(
        `Stored jobs matching your question: ${scoredInternal.length} found (${countByStatus.matched} fit/active, ${countByStatus.skippedOrRejected} skipped/gated).`,
      );
      for (const { job } of sample) {
        const cleanTitle = cleanJobFieldText(job.title, 'title') || job.title;
        const cleanCompany = cleanJobFieldText(job.company, 'company') || job.company;
        const dateStr = formatFriendlyPostedDate(job.postedAt, job.sourcePostedText);
        const sc = job.latestScore?.score;
        const sal = job.salaryText ? ` | Salary listed: ${job.salaryText}` : '';
        fromJobsData.push(
          `${cleanTitle} at ${cleanCompany} (${job.remote ? 'Remote' : job.location}, ${dateStr}${sc !== undefined ? `, score ${sc}` : ''})${sal} - ${job.url}`,
        );
        internalUrls.push(job.url);
        internalTitles.push(cleanTitle);
      }
    }

    const existingCompany = companyHint ? this.deps.contacts.getCompanyByName(companyHint) : null;
    if (existingCompany && existingCompany.contextFacts.length > 0) {
      for (const cf of existingCompany.contextFacts.slice(0, 3)) {
        fromJobsData.push(`Saved note on ${existingCompany.name}: ${cf.text} (${cf.sourceUrl})`);
        if (cf.sourceUrl.startsWith('http')) internalUrls.push(cf.sourceUrl);
      }
    }

    if (profile) {
      const roles = profile.preferences.targetRoles.slice(0, 4).join(', ');
      if (roles) {
        fromJobsData.push(
          `Your Search Profile targets: ${roles} (threshold ${profile.preferences.scoreThreshold}).`,
        );
      }
    }

    if (fromJobsData.length === 0) {
      fromJobsData.push('No directly matching stored jobs or saved company notes yet.');
    }

    // 2. Live Web Search (for current hiring, company background, salary norms, trends)
    const sanitizedWebQuery = sanitizeWebSearchQuery(params.question, profile);
    const shouldQueryWeb = scope !== 'internal' && !localOnlyMode && sanitizedWebQuery.length >= 3;

    let webStatus: HybridSearchOutput['webStatus'] = 'ok';
    let webProviderId: string | null = null;
    let webWarning: string | undefined;
    let fromWeb: HybridSearchOutput['fromWeb'] = [];
    let companySaved: string | null = null;

    if (scope === 'internal') {
      webStatus = 'skipped_internal_sufficient';
    } else if (localOnlyMode) {
      webStatus = 'disabled_local_only';
      webWarning = "Local-Only mode is enabled, so I didn't query the web.";
    } else if (shouldQueryWeb) {
      const provider = this.pickWebProvider();
      if (!provider) {
        webStatus = 'unavailable';
        webWarning = "I couldn't check the web right now.";
      } else {
        webProviderId = provider.id;
        const now = Date.now();
        const cacheKey = `${provider.id}:${sanitizedWebQuery.toLowerCase()}`;
        const cached = this.cache.get(cacheKey);

        if (cached && cached.expiresAt > now) {
          fromWeb = cached.hits.slice(0, maxWeb);
        } else {
          // Enforce sliding 60s rate limit before hitting external web
          while (this.webCallTimestamps.length > 0 && this.webCallTimestamps[0]! < now - 60_000) {
            this.webCallTimestamps.shift();
          }
          if (this.webCallTimestamps.length >= MAX_WEB_CALLS_PER_MINUTE) {
            webStatus = 'rate_limited';
            webWarning =
              "I couldn't check the web right now due to rate limits; showing JobPilot data only.";
          } else {
            this.webCallTimestamps.push(now);
            try {
              const rawHits = await provider.search(sanitizedWebQuery, {
                maxResults: maxWeb,
                timeoutMs: DEFAULT_TIMEOUT_MS,
              });
              const safeHits: WebSearchHit[] = [];
              for (const hit of rawHits) {
                try {
                  const validatedUrl = this.deps.policyGuard.assertAllowedUrl(hit.url);
                  if (validatedUrl.protocol !== 'https:' && validatedUrl.protocol !== 'http:')
                    continue;
                  safeHits.push({
                    title: sanitizeSnippetText(hit.title),
                    url: validatedUrl.toString(),
                    snippet: sanitizeSnippetText(hit.snippet),
                    publishedAt: hit.publishedAt ?? null,
                  });
                } catch {
                  // Skip SSRF / unsafe/local URLs cleanly
                }
              }
              fromWeb = safeHits.slice(0, maxWeb);
              if (this.cache.size >= 200) {
                const oldestKey = this.cache.keys().next().value;
                if (oldestKey) this.cache.delete(oldestKey);
              }
              this.cache.set(cacheKey, {
                expiresAt: now + DEFAULT_CACHE_TTL_MS,
                hits: fromWeb,
              });
            } catch {
              webStatus = 'unavailable';
              webWarning = "I couldn't check the web right now.";
            }
          }
        }
      }
    }

    // 3. Persist useful company research into ContactsRepository so later tailoring can reuse it
    if (companyHint && fromWeb.length > 0) {
      const nowIso = new Date().toISOString();
      const prevFacts = existingCompany?.contextFacts ?? [];
      const newFacts: CompanyContextFact[] = fromWeb
        .filter((h) => !prevFacts.some((pf) => pf.sourceUrl === h.url))
        .map((h) => ({
          id: `web_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          text: sanitizeSnippetText(`${h.title}: ${h.snippet}`).slice(0, 240),
          sourceUrl: h.url,
          fetchedAt: nowIso,
        }));
      if (newFacts.length > 0) {
        this.deps.contacts.upsertCompany({
          name: existingCompany?.name ?? companyHint,
          contextFacts: [...prevFacts, ...newFacts].slice(-15),
          ttlDays: 3,
        });
        companySaved = existingCompany?.name ?? companyHint;
      }
    }

    // 4. Separate explicitly into "From your jobs data:" and "From the web:"
    const lines: string[] = [
      'From your jobs data:',
      ...fromJobsData.map((l) => `- ${l}`),
      '',
      'From the web:',
    ];
    if (fromWeb.length > 0) {
      for (const h of fromWeb) {
        lines.push(`- ${h.title}: ${h.snippet} (${h.url})`);
      }
    } else {
      lines.push(webWarning || 'No additional live web results available.');
    }

    let uncertaintyNote: string | undefined;
    if (webStatus === 'unavailable' || webStatus === 'rate_limited') {
      uncertaintyNote =
        'Live web check was unavailable, so details reflect stored JobPilot data only.';
    } else if (fromWeb.length === 0 && scope !== 'internal') {
      uncertaintyNote = 'No verified public web snippets matched this specific query cleanly.';
    }
    if (uncertaintyNote) {
      lines.push('', `Note: ${uncertaintyNote}`);
    }

    const formattedText = sanitizePlainPhoneText(lines.join('\n').replace(/^- /gm, ''));
    const webPayloadText = fromWeb.map((h) => `${h.title}: ${h.snippet} (${h.url})`).join('\n');
    const untrustedWebWrapped = webPayloadText
      ? wrapUntrustedData('web_search_result', webPayloadText)
      : null;

    const grounding = collectGroundingFromBackendPayloads([
      {
        urls: [...internalUrls, ...fromWeb.map((h) => h.url)],
        titles: [...internalTitles, ...fromWeb.map((h) => h.title)],
        formattedText,
      },
    ]);

    return {
      question: params.question,
      scope,
      sanitizedWebQuery,
      fromJobsData,
      fromWeb,
      webStatus,
      webProviderId,
      webWarning,
      uncertaintyNote,
      companySaved,
      formattedText,
      untrustedWebWrapped,
      groundedData: {
        urls: grounding.allowedUrls.slice(),
        titles: (grounding.allowedTitles ?? []).slice(),
        numbers: grounding.allowedNumbers.slice(),
      },
    };
  }

  async fetchPublicPageWithSsrfCheck(
    rawUrl: string,
    maxRedirects = 3,
  ): Promise<{ finalUrl: string; text: string; html: string; viaBrowser: boolean }> {
    const fetchFn = this.deps.fetchImpl ?? fetch;
    let current = rawUrl;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      this.deps.policyGuard.assertAllowedUrl(current);
      const res = await fetchFn(current, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        if (hop === maxRedirects) {
          throw new Error(`Too many redirects while fetching ${rawUrl}`);
        }
        current = new URL(loc, current).toString();
        this.deps.policyGuard.assertAllowedUrl(current);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${current}`);
      }
      const html = (await res.text()).slice(0, 512 * 1024);
      const stripped = stripHtmlForResearch(html);
      const looksJsOnly =
        stripped.length < 120 &&
        /<div\s+id=["']?(?:root|app|__next)["']?|enable javascript/i.test(html);
      if (looksJsOnly && this.deps.browserInspectFallback) {
        const rendered = await this.deps.browserInspectFallback(current);
        return {
          finalUrl: current,
          text: sanitizeSnippetText(`${rendered.title} ${rendered.text}`).slice(0, 3000),
          html,
          viaBrowser: true,
        };
      }
      return {
        finalUrl: current,
        text: stripped.replace(INJECTION_LINE_RE, '[redacted directive]').slice(0, 4000),
        html,
        viaBrowser: false,
      };
    }
    throw new Error(`Redirect loop fetching ${rawUrl}`);
  }

  async deepResearchTopic(params: {
    objective: string;
    company?: string;
    seedUrls?: string[];
    maxPages?: number;
  }): Promise<DeepResearchResult> {
    const profile = this.deps.profile.getProfile();
    const companyHint = this.detectCompanyCandidate(params.objective, params.company ?? null);
    const queries = decomposeResearchQueries(params.objective, companyHint, profile);
    const maxPages = Math.max(1, Math.min(4, params.maxPages ?? 2));
    const warnings: string[] = [];
    const candidateUrls: string[] = [...(params.seedUrls ?? [])];
    const findings: Array<{ text: string; sourceUrl: string }> = [];
    const pagesFetched: DeepResearchResult['pagesFetched'] = [];
    let detectedAts: DetectedAtsBoard | null = null;

    if (!profile?.preferences.localOnlyMode) {
      const provider = this.pickWebProvider();
      for (const q of queries) {
        if (!provider) break;
        const now = Date.now();
        while (
          this.webCallTimestamps.length > 0 &&
          now - this.webCallTimestamps[0]! >= 60_000
        ) {
          this.webCallTimestamps.shift();
        }
        if (this.webCallTimestamps.length >= MAX_WEB_CALLS_PER_MINUTE) {
          warnings.push('Web research paused briefly due to per-minute search rate cap.');
          break;
        }
        this.webCallTimestamps.push(now);
        try {
          const hits = await provider.search(q, {
            maxResults: 3,
            timeoutMs: DEFAULT_TIMEOUT_MS,
          });
          for (const h of hits) {
            try {
              this.deps.policyGuard.assertAllowedUrl(h.url);
              if (!candidateUrls.includes(h.url)) candidateUrls.push(h.url);
              findings.push({ text: `${h.title}: ${h.snippet}`, sourceUrl: h.url });
              detectedAts ??= detectAtsBoardFromText(h.url, h.snippet);
            } catch {
              // Blocked unsafe hit URL
            }
          }
        } catch (err) {
          warnings.push(`Search step failed for "${q}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else {
      warnings.push('Local-only mode is active; external web requests were skipped.');
    }

    for (const url of candidateUrls.slice(0, maxPages)) {
      try {
        const fetched = await this.fetchPublicPageWithSsrfCheck(url);
        pagesFetched.push({
          url: fetched.finalUrl,
          viaBrowser: fetched.viaBrowser,
          excerpt: fetched.text.slice(0, 500),
        });
        detectedAts ??= detectAtsBoardFromText(fetched.finalUrl, `${fetched.html}\n${fetched.text}`);
        if (fetched.text) {
          findings.push({
            text: sanitizeSnippetText(fetched.text),
            sourceUrl: fetched.finalUrl,
          });
        }
      } catch (err) {
        warnings.push(`Blocked/failed page fetch for ${url}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    let companySaved: string | null = null;
    if (companyHint && (findings.length > 0 || detectedAts)) {
      const nowIso = new Date().toISOString();
      const existingCompany = this.deps.contacts.getCompanyByName(companyHint);
      const prevFacts = existingCompany?.contextFacts ?? [];
      const newFacts: CompanyContextFact[] = findings
        .filter((f) => !prevFacts.some((pf) => pf.sourceUrl === f.sourceUrl))
        .slice(0, 6)
        .map((f) => ({
          id: `res_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          text: f.text.slice(0, 240),
          sourceUrl: f.sourceUrl,
          fetchedAt: nowIso,
        }));
      this.deps.contacts.upsertCompany({
        name: existingCompany?.name ?? companyHint,
        ...(detectedAts ? { careersUrl: detectedAts.boardUrl } : {}),
        contextFacts: [...prevFacts, ...newFacts].slice(-15),
        ttlDays: 3,
      });
      companySaved = existingCompany?.name ?? companyHint;
      this.deps.agentRepo?.remember({
        kind: 'company_note',
        memoryKey: companyHint.toLowerCase(),
        summary: detectedAts
          ? `Uses ${detectedAts.provider} (${detectedAts.boardUrl}); researched ${pagesFetched.length} page(s).`
          : `Researched ${pagesFetched.length} page(s); ${findings.length} sourced note(s).`,
        source: 'untrusted_external',
        untrusted: true,
      });
    }

    const lines = [
      `Research summary for ${params.objective}:`,
      ...(detectedAts
        ? [`Detected ATS: ${detectedAts.provider} (${detectedAts.boardUrl})`]
        : []),
      ...findings.slice(0, 5).map((f) => `${f.text} (${f.sourceUrl})`),
      ...(warnings.length > 0 ? [`Warnings: ${warnings.join(' | ')}`] : []),
    ];
    const formattedText = sanitizePlainPhoneText(lines.join('\n'));
    const rawWebPayload = findings.map((f) => `${f.text} (${f.sourceUrl})`).join('\n');

    return {
      objective: params.objective,
      queriesUsed: queries,
      pagesFetched,
      detectedAts,
      companySaved,
      findings,
      warnings,
      formattedText,
      untrustedWebWrapped: rawWebPayload
        ? wrapUntrustedData('deep_research', rawWebPayload)
        : null,
    };
  }
}
