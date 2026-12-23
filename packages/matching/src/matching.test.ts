import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type Job,
  type Profile,
  type ProfileFact,
  profilePreferencesSchema,
  type Resume,
} from '@jobpilot/shared';
import { buildIntelligentCandidateProfile } from '@jobpilot/rag';
import {
  JobScorer,
  chunkJobDescription,
  computeCandidateExperience,
  computeRubricSubScores,
  evaluateHardGates,
  extractJobRequirements,
  extractSeniorityDeterministic,
  extractYearsDeterministic,
  prefilterJob,
  retrieveCandidateJobs,
  runRecallEvalSuite,
  runScoringEvalSuite,
  scoreWithQuoteRetry,
  selectBestResume,
  stripResumeContactDetails,
  validateStage2Score,
} from './index.js';

describe('@jobpilot/matching', () => {
  it('flags deal-breakers and non-remote mismatches in prefilter', async () => {
    const prefs = profilePreferencesSchema.parse({
      targetRoles: ['AI Engineer'],
      remotePreference: 'remote_only',
      dealBreakers: ['security clearance'],
    });

    const bad = await prefilterJob(
      {
        title: 'AI Engineer',
        location: 'Washington DC',
        remote: false,
        salaryText: null,
        description: 'Requires active Top Secret security clearance.',
      },
      prefs,
      [],
    );
    expect(bad.pass).toBe(false);
    expect(bad.hardMismatches.length).toBeGreaterThanOrEqual(2);
  });

  it('selects best resume matching role tag', async () => {
    const resumes: Resume[] = [
      {
        id: 'r1',
        roleTag: 'Product Manager',
        label: 'PM Resume',
        filename: 'pm.pdf',
        filePath: '/tmp/pm.pdf',
        parsed: null,
        isDefault: true,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'r2',
        roleTag: 'ML Engineer',
        label: 'ML Resume',
        filename: 'ml.pdf',
        filePath: '/tmp/ml.pdf',
        parsed: null,
        isDefault: false,
        createdAt: new Date().toISOString(),
      },
    ];

    const pick = await selectBestResume(
      { title: 'Senior ML Engineer', description: 'Train LLM models' },
      resumes,
    );
    expect(pick.resume?.id).toBe('r2');
  });

  it('rejects unrelated roles and blocked companies even if recently posted', async () => {
    const prefs = profilePreferencesSchema.parse({
      targetRoles: ['Full Stack Developer', 'Software Engineer', 'AI/ML Engineer'],
      blockedCompanies: ['SpamCorp'],
    });

    const writer = await prefilterJob(
      {
        title: 'Freelance Writer',
        company: 'IAPWE',
        location: 'Remote',
        remote: true,
        salaryText: null,
        description: 'Write blog posts and articles about lifestyle topics.',
      },
      prefs,
      [],
    );
    expect(writer.pass).toBe(false);
    expect(writer.hardMismatches.length).toBeGreaterThan(0);

    const blocked = await prefilterJob(
      {
        title: 'Full Stack Developer',
        company: 'SpamCorp Inc',
        location: 'Remote',
        remote: true,
        salaryText: null,
        description: 'Build React and Node.js applications with TypeScript.',
      },
      prefs,
      [],
    );
    expect(blocked.pass).toBe(false);
    expect(blocked.hardMismatches.some((m) => m.includes('blocklist'))).toBe(true);

    const fresherPrefs = profilePreferencesSchema.parse({
      targetRoles: ['Software Engineer'],
      yearsOfExperience: 0,
    });
    const seniorJob = await prefilterJob(
      {
        title: 'Software Engineer',
        location: 'Remote',
        remote: true,
        salaryText: null,
        description:
          'Requires 5+ years of software engineering experience with distributed systems.',
      },
      fresherPrefs,
      [],
    );
    expect(seniorJob.pass).toBe(false);
    expect(seniorJob.hardMismatches.some((m) => m.includes('5+ years experience'))).toBe(true);

    // Location & strict title checks
    const cityPrefs = profilePreferencesSchema.parse({
      targetRoles: ['Full Stack Developer', 'Software Engineer'],
      locations: ['Bengaluru', 'Pune'],
      remotePreference: 'any',
    });

    const wrongCity = await prefilterJob(
      {
        title: 'Software Engineer',
        location: 'Berlin, Germany',
        remote: false,
        salaryText: null,
        description: 'Build TypeScript and Node.js backend APIs.',
      },
      cityPrefs,
      [],
    );
    expect(wrongCity.pass).toBe(false);
    expect(wrongCity.hardMismatches.some((m) => m.includes('preferred cities'))).toBe(true);

    const aliasCity = await prefilterJob(
      {
        title: 'Full Stack Developer',
        location: 'Bangalore, India',
        remote: false,
        salaryText: null,
        description: 'Build React and Node.js full stack services.',
      },
      cityPrefs,
      [],
    );
    expect(aliasCity.pass).toBe(true);

    const cityWithRemotePrefs = profilePreferencesSchema.parse({
      targetRoles: ['Software Engineer'],
      locations: ['Bengaluru', 'Remote'],
      remotePreference: 'any',
    });
    const usRemoteLocked = await prefilterJob(
      {
        title: 'Software Engineer',
        location: 'Remote - US Only',
        remote: true,
        salaryText: null,
        description: 'Must be located in the United States.',
      },
      cityWithRemotePrefs,
      [],
    );
    expect(usRemoteLocked.pass).toBe(false);

    const unrelatedWithTechKeywords = await prefilterJob(
      {
        title: 'Customer Success Manager',
        location: 'Bengaluru',
        remote: false,
        salaryText: null,
        description: 'Partner closely with our software engineering team on Python API onboarding.',
      },
      cityPrefs,
      [],
    );
    expect(unrelatedWithTechKeywords.pass).toBe(false);
  });

  it('extracts deterministic years and seniority without confusing company age or foreign years', async () => {
    const r3to5 = extractYearsDeterministic(
      'Senior AI Engineer',
      'We require 3-5 years of production Python and LLM engineering experience.',
    );
    expect(r3to5.minYears).toBe(3);
    expect(r3to5.maxYears).toBe(5);
    expect(
      extractSeniorityDeterministic('Senior AI Engineer', '', r3to5.minYears, r3to5.freshersAllowed)
        .seniority,
    ).toBe('senior');

    const r5plus = extractYearsDeterministic(
      'Backend Engineer',
      'Minimum 5+ yrs in distributed systems required.',
    );
    expect(r5plus.minYears).toBe(5);
    expect(r5plus.maxYears).toBeNull();

    const r0to1 = extractYearsDeterministic(
      'Junior ML Engineer',
      '0-1 years experience; freshers welcome to apply for this entry level role.',
    );
    expect(r0to1.minYears).toBe(0);
    expect(r0to1.maxYears).toBe(1);
    expect(r0to1.freshersAllowed).toBe(true);
    expect(
      extractSeniorityDeterministic(
        'Junior ML Engineer',
        'freshers welcome',
        r0to1.minYears,
        r0to1.freshersAllowed,
      ).seniority,
    ).toBe('junior');

    // Ignores company-age phrasing ("10 years in business")
    const companyAge = extractYearsDeterministic(
      'AI Engineer',
      'Founded over 10 years ago, our startup builds AI agents with Python and FastAPI for enterprise teams.',
    );
    expect(companyAge.minYears).toBeNull();

    // Caches extracted requirements by dedupe_hash
    const cacheMap = new Map<string, Awaited<ReturnType<typeof extractJobRequirements>>>();
    const job: Job = {
      id: 'job-ext-1',
      source: 'linkedin',
      externalId: 'ext-1',
      url: 'https://www.linkedin.com/jobs/view/ext-1',
      title: 'Associate AI Engineer',
      company: 'AcmeAI',
      location: 'Bengaluru',
      remote: false,
      description:
        'Looking for an Associate AI Engineer with minimum 2 years experience in Python, FastAPI, LangChain, and RAG.',
      salaryText: null,
      postedAt: '2026-12-08T00:00:00.000Z',
      fetchedAt: '2026-12-08T00:00:00.000Z',
      dedupeHash: 'hash-ext-1',
      searchQuery: 'AI Engineer',
      status: 'new',
    };
    const firstReq = await extractJobRequirements(job, {
      cache: {
        getCachedRequirements: (h) => cacheMap.get(h) ?? null,
        setCachedRequirements: (h, r) => {
          cacheMap.set(h, r);
        },
      },
    });
    expect(firstReq.minYears).toBe(2);
    expect(cacheMap.has('hash-ext-1')).toBe(true);
  });

  it('computes structured candidate experience with separate internships/projects toggles', () => {
    const profile: Profile = {
      id: 1,
      fullName: 'Deepak',
      email: 'd@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
      preferences: profilePreferencesSchema.parse({
        targetRoles: ['AI Engineer'],
        locations: ['Bengaluru'],
        yearsOfExperience: 0,
      }),
      updatedAt: '2026-12-08T00:00:00.000Z',
    };
    const facts: ProfileFact[] = [
      {
        id: 'fact-intern',
        kind: 'experience',
        text: 'AI Engineering Intern building RAG workflows',
        structured: { isInternship: true, startDate: '2024-01', endDate: '2024-06' },
        sourceResumeId: null,
        createdAt: '2026-12-08T00:00:00.000Z',
      },
      {
        id: 'fact-proj',
        kind: 'project',
        text: 'Built Multi-Agent Researcher using LangGraph',
        structured: {},
        sourceResumeId: null,
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ];
    const noIntern = computeCandidateExperience(profile, facts, [], {
      countInternshipsAsExperience: false,
      countProjectsAsExperience: false,
    });
    expect(noIntern.fullTimeMonths).toBe(0);
    expect(noIntern.internshipMonths).toBe(6);
    expect(noIntern.effectiveYears).toBe(0);

    const withIntern = computeCandidateExperience(profile, facts, [], {
      countInternshipsAsExperience: true,
      countProjectsAsExperience: true,
    });
    expect(withIntern.internshipYears).toBe(0.5);
    expect(withIntern.effectiveYears).toBeGreaterThanOrEqual(0.5);
  });

  it('enforces every hard gate before LLM scoring while keeping unknown fields non-blocking', async () => {
    const prefs = profilePreferencesSchema.parse({
      targetRoles: ['AI Engineer'],
      locations: ['Bengaluru', 'Remote'],
      seniority: ['entry', 'junior'],
      yearsOfExperience: 1,
      maxYearsGap: 1,
      employmentTypes: ['full_time'],
      blockedCompanies: ['EvilCorp'],
      dealBreakers: ['PHP WordPress'],
      excludedTitleKeywords: ['Support Engineer'],
      workAuthorization: 'India',
    });
    const baseJob: Job = {
      id: 'g-1',
      source: 'linkedin',
      externalId: 'g-1',
      url: 'https://www.linkedin.com/jobs/view/g-1',
      title: 'Junior AI Engineer',
      company: 'GoodAI',
      location: 'Bengaluru',
      remote: false,
      description:
        'Build Python FastAPI LLM pipelines in Bengaluru. Full-time role with 0-2 years experience.',
      salaryText: null,
      postedAt: '2026-12-08T00:00:00.000Z',
      fetchedAt: '2026-12-08T00:00:00.000Z',
      dedupeHash: 'hash-g-1',
      searchQuery: null,
      status: 'new',
    };
    const cand = computeCandidateExperience(null, [], [], prefs);

    const blockedReq = await extractJobRequirements({ ...baseJob, company: 'EvilCorp' });
    expect(
      evaluateHardGates({ ...baseJob, company: 'EvilCorp' }, blockedReq, cand, prefs).gateName,
    ).toBe('company_blocked');

    const titleExReq = await extractJobRequirements({ ...baseJob, title: 'AI Support Engineer' });
    expect(
      evaluateHardGates({ ...baseJob, title: 'AI Support Engineer' }, titleExReq, cand, prefs)
        .gateName,
    ).toBe('excluded_title_keyword');

    const roleMisReq = await extractJobRequirements({ ...baseJob, title: 'iOS Swift Developer' });
    expect(
      evaluateHardGates({ ...baseJob, title: 'iOS Swift Developer' }, roleMisReq, cand, prefs)
        .gateName,
    ).toBe('role_mismatch');

    const clearanceJob = {
      ...baseJob,
      description: `${baseJob.description} Active US Security Clearance required and US citizenship.`,
    };
    expect(
      evaluateHardGates(clearanceJob, await extractJobRequirements(clearanceJob), cand, prefs)
        .gateName,
    ).toBe('work_authorization');

    const internJob = {
      ...baseJob,
      title: 'AI Intern',
      description: '6 month internship in Bengaluru.',
    };
    expect(
      evaluateHardGates(internJob, await extractJobRequirements(internJob), cand, prefs).gateName,
    ).toBe('employment_type');

    const srJob = {
      ...baseJob,
      title: 'Senior AI Engineer',
      description: 'Senior AI Engineer with 6+ years experience.',
    };
    expect(
      evaluateHardGates(srJob, await extractJobRequirements(srJob), cand, prefs).gateName,
    ).toBe('seniority_mismatch');

    const yearsJob = {
      ...baseJob,
      description: 'AI Engineer requiring minimum 5 years of production software work.',
    };
    expect(
      evaluateHardGates(yearsJob, await extractJobRequirements(yearsJob), cand, prefs).gateName,
    ).toBe('years_gap');

    const locJob = { ...baseJob, location: 'Paris, France', remote: false };
    expect(
      evaluateHardGates(locJob, await extractJobRequirements(locJob), cand, prefs).gateName,
    ).toBe('location_mismatch');

    // Unknown seniority/years should NOT auto-reject, but record unknownWarnings
    const unknownJob = {
      ...baseJob,
      title: 'AI Engineer',
      description: 'Work on Python LLM APIs in Bengaluru on modern GenAI systems.',
    };
    const unknownGate = evaluateHardGates(
      unknownJob,
      await extractJobRequirements(unknownJob),
      cand,
      prefs,
    );
    expect(unknownGate.passed).toBe(true);
    expect(unknownGate.unknownWarnings.length).toBeGreaterThan(0);
  });

  it('computes calibrated rubric caps, chunks >12k JDs, and runs JobScorer with 0 LLM calls on gated jobs', async () => {
    const longDesc = `${'Intro context '.repeat(750)}\nQualifications: Minimum 7 years Kubernetes + Rust + Go.`;
    const chunks = chunkJobDescription(longDesc);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('\n')).toContain('Minimum 7 years Kubernetes');

    const prefs = profilePreferencesSchema.parse({
      targetRoles: ['AI Engineer'],
      locations: ['Bengaluru'],
      seniority: ['entry', 'junior'],
      yearsOfExperience: 1,
      scoreThreshold: 75,
      reviewThreshold: 55,
      borderlineBand: 8,
    });
    const cand = computeCandidateExperience(null, [], [], prefs);
    const shortJob: Job = {
      id: 'stub-1',
      source: 'linkedin',
      externalId: 's1',
      url: 'https://linkedin.com/jobs/view/s1',
      title: 'AI Engineer',
      company: 'Co',
      location: 'Bengaluru',
      remote: false,
      description: 'AI Engineer Bengaluru Python',
      salaryText: null,
      postedAt: '2026-12-08T00:00:00.000Z',
      fetchedAt: '2026-12-08T00:00:00.000Z',
      dedupeHash: 'h-stub-1',
      searchQuery: null,
      status: 'new',
    };
    const shortReq = await extractJobRequirements(shortJob);
    const stubSub = computeRubricSubScores({
      job: {
        title: 'AI Engineer',
        description: 'AI Engineer Bengaluru Python',
        location: 'Bengaluru',
        remote: false,
      },
      requirements: shortReq,
      candidate: cand,
      preferences: prefs,
      requirementTable: [
        {
          requirement: 'AI Engineer',
          category: 'role',
          matchedFactIds: ['f1'],
          status: 'matched',
          confidence: 0.9,
          evidence: 'match',
        },
      ],
      resumeCoverageScore: 80,
      resumeReason: 'Test',
      unknownWarningsCount: 2,
    });
    expect(stubSub.finalScore).toBeLessThanOrEqual(58);
    expect(stubSub.capsApplied.some((c) => c.includes('< 120'))).toBe(true);

    // JobScorer: gated job executes 0 LLM calls, non-gated job invokes temperature=0 LLM pass + borderline pass
    let llmCalls = 0;
    const observedTemps: Array<number | undefined> = [];
    const addedScores: unknown[] = [];
    const statusUpdates: Array<{ id: string; status: string }> = [];
    const stubRepo = {
      getCachedRequirements: () => null,
      setCachedRequirements: () => {},
      addScore: (input: unknown) => {
        addedScores.push(input);
        return {
          id: 'sc-1',
          createdAt: '2026-12-08T00:00:00.000Z',
          hardMismatches: [],
          reasons: [],
          resumeId: null,
          model: 'mock',
          ...(input as Record<string, unknown>),
        };
      },
      updateStatus: (id: string, status: string) => {
        statusUpdates.push({ id, status });
      },
    };
    let togglePass = 0;
    const stubLlm = {
      completeJson: async (req: { temperature?: number }) => {
        llmCalls += 1;
        observedTemps.push(req.temperature);
        togglePass += 1;
        return {
          model: 'stub-gemini',
          data: {
            requirementTable: [
              {
                requirement: 'AI Engineer',
                category: 'role',
                matchedFactIds: ['f-1'],
                status: 'matched',
                confidence: 0.9,
                evidence: 'ok',
              },
              {
                requirement: 'Kubernetes',
                category: 'must_skill',
                matchedFactIds: [],
                status: togglePass === 1 ? 'missing' : 'matched',
                confidence: 0.8,
                evidence: 'test',
              },
            ],
            roleSummary: 'Strong AI fit',
            domainSummary: 'LLM domain fit',
            reasons: ['Matched Python and AI pipeline'],
          },
        };
      },
    };
    const scorer = new JobScorer(stubRepo as never, stubLlm as never);
    const profile: Profile = {
      id: 1,
      fullName: 'Deepak',
      email: 'd@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
      preferences: prefs,
      updatedAt: '2026-12-08T00:00:00.000Z',
    };
    const gatedJob: Job = {
      id: 'gated-job',
      source: 'linkedin',
      externalId: 'gj1',
      url: 'https://linkedin.com/jobs/view/gj1',
      title: 'Staff ML Engineer',
      company: 'MegaCorp',
      location: 'Bengaluru',
      remote: false,
      description:
        'Requires 7+ years leadership experience in Bengaluru building large ML systems.',
      salaryText: null,
      postedAt: '2026-12-08T00:00:00.000Z',
      fetchedAt: '2026-12-08T00:00:00.000Z',
      dedupeHash: 'h-gj1',
      searchQuery: null,
      status: 'new',
    };
    const gatedRes = await scorer.scoreJob({ job: gatedJob, profile, resumes: [], facts: [] });
    expect(gatedRes.nextStatus).toBe('rejected_gate');
    expect(llmCalls).toBe(0);

    const borderlineJob: Job = {
      ...gatedJob,
      id: 'border-job',
      externalId: 'bj1',
      title: 'Junior AI Engineer',
      dedupeHash: 'h-bj1',
      description:
        'Looking for a Junior AI Engineer (0-2 years experience) in Bengaluru with Python, FastAPI, LangChain, RAG, Docker, and vector databases to ship reliable enterprise LLM applications.',
    };
    const facts: ProfileFact[] = [
      {
        id: 'f-1',
        kind: 'project',
        text: 'Built Python FastAPI LangChain RAG pipelines and Docker services.',
        structured: {},
        sourceResumeId: null,
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ];
    const borderRes = await scorer.scoreJob({ job: borderlineJob, profile, resumes: [], facts });
    expect(llmCalls).toBeGreaterThanOrEqual(1);
    expect(observedTemps.every((t) => t === 0)).toBe(true);
    expect(borderRes.jobScore.subScores).toBeTruthy();
    expect(statusUpdates.some((u) => u.id === 'gated-job' && u.status === 'rejected_gate')).toBe(
      true,
    );
    expect(addedScores.length).toBe(2);
  });

  it('passes calibrated scoring eval suite (fixtures/eval/scoring-cases.json)', async () => {
    const fixturePath = path.resolve(
      fileURLToPath(new URL('../../../fixtures/eval/scoring-cases.json', import.meta.url)),
    );
    const report = await runScoringEvalSuite(fixturePath);
    expect(report.total).toBeGreaterThanOrEqual(40);
    expect(report.failures).toEqual([]);
    expect(report.failed).toBe(0);
  });

  it('retrieves equivalent skills and project-backed adjacent opportunities with high recall', async () => {
    const resumes = [
      {
        id: 'r-1',
        roleTag: 'Full Stack & AI Engineer',
        label: 'Primary',
        filename: 'cv.pdf',
        filePath: '/tmp/cv.pdf',
        isDefault: true,
        createdAt: '2026-12-08T00:00:00.000Z',
        parsed: {
          skills: ['React', 'TypeScript', 'Docker', 'LangChain', 'Python', 'FastAPI', 'SQL'],
          experiences: [
            {
              company: 'Acme',
              title: 'Software Engineer',
              startDate: '2025-01',
              endDate: '2026-06',
              bullets: [
                'Built FastAPI RAG agents with LangChain and deployed containerized services with Docker CI/CD',
              ],
            },
          ],
          projects: [
            {
              name: 'UIKit',
              technologies: ['React', 'TypeScript', 'PostgreSQL'],
              bullets: ['Built reusable frontend modules and analytics views'],
            },
          ],
          education: [{ institution: 'NIT', degree: 'B.Tech', field: 'CS' }],
          certifications: [],
          achievements: [],
          links: [],
        },
      },
    ];
    const facts = [
      {
        id: 'f-1',
        kind: 'project' as const,
        text: 'Built React frontend + FastAPI RAG agent in Python and deployed via Docker',
        structured: {},
        sourceResumeId: 'r-1',
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ];
    const profile = {
      id: 1 as const,
      fullName: 'Ada Dev',
      email: 'ada@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
      updatedAt: '2026-12-08T00:00:00.000Z',
      preferences: profilePreferencesSchema.parse({
        targetRoles: ['AI Engineer', 'Full Stack Developer'],
        yearsOfExperience: 1,
        highRecallMode: true,
      }),
    };

    const insight = await buildIntelligentCandidateProfile({ resumes, facts, profile });

    const equivalentJob = {
      id: 'eq-job',
      source: 'remotive',
      externalId: 'eq-1',
      url: 'https://example.com/jobs/eq-1',
      company: 'NextLabs',
      title: 'Frontend Platform Engineer',
      location: 'Remote',
      remote: true,
      description:
        'Build scalable SSR web applications with Next.js and Kubernetes CI/CD deployment workflows. Bonus: GraphQL.',
      salaryText: null,
      postedAt: '2026-12-08T00:00:00.000Z',
      fetchedAt: '2026-12-08T00:00:00.000Z',
      dedupeHash: 'eq-1',
      status: 'new' as const,
      searchQuery: null,
    };
    const req = await extractJobRequirements(equivalentJob);
    expect(req.bonusSkills.length + req.niceToHaveSkills.length).toBeGreaterThan(0);

    const stage1 = await retrieveCandidateJobs({
      jobs: [equivalentJob],
      profile,
      resumes,
      facts,
      insight,
    });
    const sig = stage1.signalsByJobId.get('eq-job');
    expect(sig?.included).toBe(true);
    expect(sig?.strategies).toEqual(
      expect.arrayContaining(['related_skill', 'transferable_skill']),
    );

    const recallReport = await runRecallEvalSuite();
    expect(recallReport.recall).toBeGreaterThanOrEqual(0.85);
    expect(recallReport.missedRelevantIds).toEqual([]);
  });

  it('rejects all real DB senior, unrelated, foreign, and stub regression cases from fixtures/relevance/bad-jobs.json', async () => {
    const fs = await import('node:fs');
    const badPath = path.resolve(
      fileURLToPath(new URL('../../../fixtures/relevance/bad-jobs.json', import.meta.url)),
    );
    const cases = JSON.parse(fs.readFileSync(badPath, 'utf8')) as Array<{
      id: string;
      title: string;
      company: string;
      location: string;
      remote: boolean;
      description: string;
      skipReason: string;
    }>;
    expect(cases.length).toBeGreaterThanOrEqual(12);

    const internPrefs = profilePreferencesSchema.parse({
      targetRoles: ['AI Engineer', 'ML Engineer'],
      locations: ['bengaluru', 'gurugram', 'mumbai', 'noida'],
      seniority: ['intern', 'entry', 'junior'],
      yearsOfExperience: 1,
      scoreThreshold: 50,
      reviewThreshold: 50,
      highRecallMode: true,
    });
    const profile: Profile = {
      id: 1,
      fullName: 'Deepanshu',
      email: 'user@example.com',
      phone: '',
      location: 'Bengaluru',
      links: {},
      preferences: internPrefs,
      updatedAt: '2026-12-20T00:00:00.000Z',
    };
    const facts: ProfileFact[] = [
      {
        id: 'f-proj',
        kind: 'project',
        text: 'Built Python FastAPI LangChain RAG pipelines with React TypeScript UI and AWS Docker.',
        structured: {},
        sourceResumeId: null,
        createdAt: '2026-12-20T00:00:00.000Z',
      },
    ];
    const insight = await buildIntelligentCandidateProfile({ resumes: [], facts, profile });

    const stubRepo = {
      addScore: (entry: Record<string, unknown>) => ({
        id: 'sc-1',
        createdAt: '2026-12-20T00:00:00.000Z',
        ...entry,
      }),
      updateStatus: () => null,
    };
    const stubLlm = {
      completeJson: async () => {
        throw new Error('No enabled providers configured');
      },
    };
    const scorer = new JobScorer(stubRepo as never, stubLlm as never);

    for (const c of cases) {
      const job: Job = {
        id: c.id,
        source: 'linkedin',
        externalId: c.id,
        url: `https://example.com/jobs/${c.id}`,
        company: c.company,
        title: c.title,
        location: c.location,
        remote: c.remote,
        description: c.description,
        salaryText: null,
        postedAt: '2026-12-20T00:00:00.000Z',
        fetchedAt: '2026-12-20T00:00:00.000Z',
        dedupeHash: `hash-${c.id}`,
        searchQuery: 'ML Engineer',
        status: 'new',
      };
      const retrieval = await retrieveCandidateJobs({
        jobs: [job],
        profile,
        resumes: [],
        facts,
        insight,
      });
      const res = await scorer.scoreJob({
        job,
        profile,
        resumes: [],
        facts,
        candidateInsight: insight,
        retrievalSignal: retrieval.signalsByJobId.get(job.id),
      });
      expect(res.nextStatus, `Regression failed for ${c.id} (${c.title})`).not.toBe('scored');
      expect(
        res.jobScore.subScores?.decision,
        `Decision must not be apply for ${c.id} (${c.title})`,
      ).not.toBe('apply');
    }
  });

  it('drops agency posts and below-floor compensation (<6 LPA FT, <20k/mo intern) on full JD and flags missing salary', async () => {
    const prefs = profilePreferencesSchema.parse({
      targetRoles: ['AI Engineer', 'Software Engineer'],
      seniority: ['intern', 'entry', 'junior'],
      employmentTypes: ['full_time', 'internship'],
      locations: ['Bengaluru', 'Remote'],
      yearsOfExperience: 1,
    });
    const cand = computeCandidateExperience(null, [], [], prefs);

    // 1. Agency post is rejected
    const agencyJob = {
      title: 'AI Engineer',
      company: 'Apex Staffing Solutions',
      location: 'Bengaluru',
      remote: false,
      description: 'Hiring for our client in Bengaluru. Compensation: 8 LPA. 0-2 years experience.',
      dedupeHash: 'step3-agency-1',
    };
    const agencyGate = evaluateHardGates(
      agencyJob,
      await extractJobRequirements(agencyJob),
      cand,
      prefs,
    );
    expect(agencyGate.passed).toBe(false);
    expect(agencyGate.failedGates?.some((g) => g.gateName === 'agency_post')).toBe(true);

    // 2. Full-time < 6 LPA is rejected; >= 6 LPA passes
    const lowFtJob = {
      title: 'Junior Software Engineer',
      company: 'ProductCo',
      location: 'Bengaluru',
      remote: false,
      description: 'Full-time Software Engineer, 0-2 years. Salary: 4.5 LPA.',
      dedupeHash: 'step3-low-ft',
    };
    const lowFtGate = evaluateHardGates(
      lowFtJob,
      await extractJobRequirements(lowFtJob),
      cand,
      prefs,
    );
    expect(lowFtGate.passed).toBe(false);
    expect(lowFtGate.failedGates?.some((g) => g.gateName === 'compensation_too_low')).toBe(true);

    const okFtJob = {
      ...lowFtJob,
      description: 'Full-time Software Engineer, 0-2 years. Salary: 6.5 - 9 LPA.',
      dedupeHash: 'step3-ok-ft',
    };
    expect(
      evaluateHardGates(okFtJob, await extractJobRequirements(okFtJob), cand, prefs).passed,
    ).toBe(true);

    // 3. Internship < 20k/month is rejected; >= 20k/month passes
    const lowIntern = {
      title: 'AI Engineer Intern',
      company: 'StartupAI',
      location: 'Remote',
      remote: true,
      description: 'AI internship, 0-1 years. Stipend: 15k/month.',
      dedupeHash: 'step3-low-intern',
    };
    const lowInternGate = evaluateHardGates(
      lowIntern,
      await extractJobRequirements(lowIntern),
      cand,
      prefs,
    );
    expect(lowInternGate.passed).toBe(false);
    expect(lowInternGate.failedGates?.some((g) => g.gateName === 'stipend_too_low')).toBe(true);

    const okIntern = {
      ...lowIntern,
      description: 'AI internship, 0-1 years. Stipend: ₹25,000/month.',
      dedupeHash: 'step3-ok-intern',
    };
    expect(
      evaluateHardGates(okIntern, await extractJobRequirements(okIntern), cand, prefs).passed,
    ).toBe(true);

    // 4. Missing compensation is flagged in unknownWarnings so assistant can ask user
    const missingSalaryJob = {
      title: 'AI Engineer',
      company: 'StealthLab',
      location: 'Bengaluru',
      remote: false,
      description: 'Building LLM agents. 0-2 years experience.',
      dedupeHash: 'step3-missing-sal',
    };
    const missingGate = evaluateHardGates(
      missingSalaryJob,
      await extractJobRequirements(missingSalaryJob),
      cand,
      prefs,
    );
    expect(missingGate.passed).toBe(true);
    expect(missingGate.unknownWarnings).toContain('Compensation/salary unspecified in JD');

    // 5. Paid-tool / registration fee posts are rejected; Mon-Sat passes with flag
    const paidJob = {
      ...okFtJob,
      description: 'Junior Software Engineer, 0-2 years. 7 LPA. Registration fee Rs 1500 required.',
      dedupeHash: 'step3-paid-1',
    };
    const paidGate = evaluateHardGates(paidJob, await extractJobRequirements(paidJob), cand, prefs);
    expect(paidGate.passed).toBe(false);
    expect(paidGate.failedGates?.some((g) => g.gateName === 'paid_tool')).toBe(true);

    const sixDayJob = {
      ...okFtJob,
      description: 'Junior Software Engineer, 0-2 years. 7 LPA. Mon-Sat working days.',
      dedupeHash: 'step3-sixday-1',
    };
    const sixDayGate = evaluateHardGates(
      sixDayJob,
      await extractJobRequirements(sixDayJob),
      cand,
      prefs,
    );
    expect(sixDayGate.passed).toBe(true);
    expect(sixDayGate.unknownWarnings).toContain('Six-day workweek (Mon-Sat) mentioned');
  });

  it('validates Stage-2 verbatim JD quotes, strips contact details, and routes 2nd quote failure to needs_human', async () => {
    const jdText =
      'We are looking for an AI Engineer to build and ship RAG pipelines over internal document stores using Python, FastAPI and vector databases.';
    const stripped = stripResumeContactDetails(
      'Ada Lovelace\nada@example.com | +91 9876543210 | https://github.com/ada',
    );
    expect(stripped).not.toContain('ada@example.com');
    expect(stripped).not.toContain('9876543210');

    // Made-up quote is rejected
    const fakeScore = {
      fit: 8.5,
      family: 'ai_ml',
      must_have_gaps: [],
      evidence: [
        { quote: 'Build and ship RAG pipelines over internal document stores', why: 'matches' },
        { quote: 'Requires 10 years of quantum computing', why: 'fabricated' },
      ],
      red_flags: [],
    };
    expect(validateStage2Score(fakeScore, jdText)).toBeNull();

    // Two invalid attempts -> needs_human (not low_fit)
    const invalidRes = await scoreWithQuoteRetry({
      jdText,
      runModel: async () => fakeScore,
    });
    expect(invalidRes.verdict).toBe('invalid');
    expect(invalidRes.nextStatus).toBe('needs_human');
    expect(invalidRes.score).toBeNull();

    // Valid retry succeeds and classifies >= 7.0 as scored
    const validScore = {
      fit: 7.4,
      family: 'ai_ml',
      must_have_gaps: [],
      evidence: [
        { quote: 'Build and ship RAG pipelines over internal document stores', why: 'matches' },
        { quote: 'Python, FastAPI and vector databases', why: 'on resume' },
      ],
      red_flags: [],
    };
    const validRes = await scoreWithQuoteRetry({
      jdText,
      runModel: async (attempt) => (attempt === 0 ? fakeScore : validScore),
    });
    expect(validRes.verdict).toBe('pass');
    expect(validRes.nextStatus).toBe('scored');
  });
});
