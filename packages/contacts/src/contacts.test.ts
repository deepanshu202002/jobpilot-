import { describe, expect, it } from 'vitest';
import { AuditLogger, PolicyGuard } from '@jobpilot/core';
import {
  ContactsRepository,
  JobRepository,
  ProfileRepository,
  RunRepository,
  createSqliteDatabase,
} from '@jobpilot/db';
import { ContactDiscoveryService } from './discovery.js';
import type { FetchLike } from './guarded-fetcher.js';

describe('@jobpilot/contacts', () => {
  it('discovers literal contacts in priority order, records provenance, and caches by TTL', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const contactsRepo = new ContactsRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const runRepo = new RunRepository(handle.db);
      const policyGuard = new PolicyGuard();
      const auditLogger = new AuditLogger((e) => {
        runRepo.insertAuditLog(e);
      });

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'company-careers',
        externalId: 'c1',
        url: 'https://acme.ai/jobs/ai-engineer',
        company: 'Acme AI',
        title: 'AI Engineer',
        location: 'Remote',
        remote: true,
        description:
          'Apply online or send your CV to careers@acme.ai. General questions: info@acme.ai.',
        dedupeHash: 'contacts-test-1',
      });

      let fetchCalls = 0;
      const fakeFetch: FetchLike = async (url) => {
        fetchCalls += 1;
        if (url.includes('/about')) {
          return {
            ok: true,
            status: 200,
            url,
            text: async () =>
              '<html><body><p>Acme AI builds deterministic evaluation tools for enterprise software teams worldwide.</p><a href="mailto:jane.doe@acme.ai">Contact Jane Doe, Technical Recruiter</a></body></html>',
          };
        }
        return {
          ok: true,
          status: 200,
          url,
          text: async () =>
            '<html><body><p>Join our engineering team at Acme AI.</p></body></html>',
        };
      };

      const discovery = new ContactDiscoveryService({
        contactsRepo,
        profileRepo,
        policyGuard,
        auditLogger,
        fetchFn: fakeFetch,
        mxResolver: async () => [{ exchange: 'mx.acme.ai', priority: 10 }],
        domainCooldownMs: 0,
      });

      const res = await discovery.discoverForJob(job);
      expect(res.fromCache).toBe(false);
      expect(res.eligibleContacts.map((c) => c.email)).toContain('careers@acme.ai');
      expect(res.eligibleContacts.map((c) => c.email)).toContain('jane.doe@acme.ai');
      expect(res.confirmationRequiredContacts.map((c) => c.email)).toContain('info@acme.ai');
      expect(res.recommendation).toBe('select_contact');
      expect(res.companyContext.length).toBeGreaterThan(0);

      const careers = res.contacts.find((c) => c.email === 'careers@acme.ai');
      expect(careers?.type).toBe('application_inbox');
      expect(careers?.roleBased).toBe(true);
      expect(careers?.verifiedMx).toBe('mx_valid');
      expect(careers?.sourceSnippet).toContain('careers@acme.ai');

      const callsAfterFirst = fetchCalls;
      const cached = await discovery.discoverForJob(job);
      expect(cached.fromCache).toBe(true);
      expect(fetchCalls).toBe(callsAfterFirst);
    } finally {
      handle.close();
    }
  });

  it('stops immediately on CAPTCHA or 429 and never fabricates fallback addresses', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const contactsRepo = new ContactsRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const policyGuard = new PolicyGuard();

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'greenhouse',
        externalId: 'c2',
        url: 'https://boards.greenhouse.io/secretco/jobs/42',
        company: 'SecretCo',
        title: 'Backend Engineer',
        location: 'Remote',
        remote: true,
        description: 'Apply through our portal. No email listed here.',
        dedupeHash: 'contacts-test-2',
      });

      const captchaFetch: FetchLike = async (url) => ({
        ok: false,
        status: 429,
        url,
        text: async () => '<html><body>Please verify you are human (cf-turnstile)</body></html>',
      });

      const discovery = new ContactDiscoveryService({
        contactsRepo,
        profileRepo,
        policyGuard,
        fetchFn: captchaFetch,
        mxResolver: async () => [{ exchange: 'mx.secretco.com', priority: 10 }],
        domainCooldownMs: 0,
      });

      const res = await discovery.discoverForJob(job);
      expect(res.contacts).toHaveLength(0);
      expect(res.eligibleContacts).toHaveLength(0);
      expect(res.recommendation).toBe('apply_via_portal_or_manual');
      expect(res.blockedNotices.length).toBeGreaterThan(0);
    } finally {
      handle.close();
    }
  });

  it('enforces suppression list and supports manual contact addition', async () => {
    const handle = createSqliteDatabase({ dbPath: ':memory:' });
    try {
      const contactsRepo = new ContactsRepository(handle.db);
      const jobRepo = new JobRepository(handle.db);
      const profileRepo = new ProfileRepository(handle.db);
      const policyGuard = new PolicyGuard();

      const { job } = jobRepo.upsertByDedupeHash({
        source: 'stub',
        externalId: 'c3',
        url: 'https://example.org/jobs/3',
        company: 'Nova Labs',
        title: 'ML Engineer',
        location: 'Remote',
        remote: true,
        description: 'Email recruiting@novalabs.io to apply.',
        dedupeHash: 'contacts-test-3',
      });

      contactsRepo.addSuppression({
        emailOrDomain: 'novalabs.io',
        reason: 'unsubscribe',
      });

      const discovery = new ContactDiscoveryService({
        contactsRepo,
        profileRepo,
        policyGuard,
        mxResolver: async () => [{ exchange: 'mx.novalabs.io', priority: 10 }],
      });

      const res = await discovery.discoverForJob(job, { skipNetwork: true });
      expect(res.eligibleContacts).toHaveLength(0);
      expect(res.contacts[0]?.status).toBe('suppressed');

      await expect(
        discovery.addManualContact({
          companyName: 'Nova Labs',
          jobId: job.id,
          email: 'recruiter@novalabs.io',
        }),
      ).rejects.toThrow(/suppressed/i);

      const manual = await discovery.addManualContact({
        companyName: 'Beta Corp',
        email: 'hiring@betacorp.io',
        name: 'Hiring Team',
      });
      expect(manual.sourceUrl).toBe('manual://user-entered');
      expect(manual.status).toBe('active');
    } finally {
      handle.close();
    }
  });
});
