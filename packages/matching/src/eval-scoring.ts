import fs from 'node:fs';
import {
  type Job,
  type Profile,
  type ProfileFact,
  type ProfilePreferences,
  type RequirementMatchRow,
  type Resume,
  profilePreferencesSchema,
} from '@jobpilot/shared';
import { buildIntelligentCandidateProfile } from '@jobpilot/rag';
import { computeCandidateExperience } from './candidate.js';
import { extractJobRequirements } from './extract.js';
import { evaluateHardGates } from './gates.js';
import { retrieveCandidateJobs } from './retrieval.js';
import { selectBestResume } from './resume-selector.js';
import { computeRubricSubScores } from './scorer.js';

export interface ScoringEvalCase {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  description: string;
  expectedSeniority: string;
  expectedMinYears: number | null;
  expectedDecision: 'apply' | 'review' | 'reject';
  expectedScoreRange: [number, number];
  expectedGate: string | null;
  stubTable: RequirementMatchRow[];
}

export interface ScoringEvalReport {
  total: number;
  passed: number;
  failed: number;
  precisionAtThreshold: number;
  recallAtThreshold: number;
  thresholdUsed: number;
  suggestedThreshold: number;
  confusionBySeniority: Record<string, Record<string, number>>;
  failures: Array<{ id: string; note: string }>;
}

const DEFAULT_EVAL_PREFS: ProfilePreferences = profilePreferencesSchema.parse({
  targetRoles: ['AI Engineer', 'ML Engineer'],
  locations: ['Bengaluru', 'Gurugram', 'Mumbai', 'Noida'],
  seniority: ['entry', 'junior'],
  yearsOfExperience: 1,
  maxYearsGap: 1,
  countInternshipsAsExperience: true,
  employmentTypes: ['full_time'],
  blockedCompanies: ['SpamCorp'],
  dealBreakers: ['WordPress PHP'],
  workAuthorization: 'India',
  scoreThreshold: 75,
  reviewThreshold: 55,
  borderlineBand: 8,
});

const DEFAULT_EVAL_PROFILE: Profile = {
  id: 1,
  fullName: 'Eval Candidate',
  email: 'eval@example.com',
  phone: '',
  location: 'Bengaluru',
  links: {},
  preferences: DEFAULT_EVAL_PREFS,
  updatedAt: '2026-12-08T00:00:00.000Z',
};

const DEFAULT_EVAL_FACTS: ProfileFact[] = [
  {
    id: 'f-exp1',
    kind: 'experience',
    text: 'Full Stack & AI Developer Intern (2024-01 - 2024-12): Built Python, FastAPI, React, TypeScript services.',
    structured: {
      company: 'TechBeta',
      title: 'Software Developer Intern',
      startDate: '2024-01',
      endDate: '2024-12',
      isInternship: true,
    },
    sourceResumeId: null,
    createdAt: '2026-12-08T00:00:00.000Z',
  },
  {
    id: 'f-proj1',
    kind: 'project',
    text: 'LegalEase RAG Pipeline: End-to-end RAG system built with Python, FastAPI, LangChain, Gemini API, and MongoDB Atlas Vector Search.',
    structured: {},
    sourceResumeId: null,
    createdAt: '2026-12-08T00:00:00.000Z',
  },
  {
    id: 'f-proj2',
    kind: 'project',
    text: 'Revio NLP Fine-Tuning: Fine-tuned DistilBERT with PyTorch & Hugging Face Transformers and deployed behind FastAPI.',
    structured: {},
    sourceResumeId: null,
    createdAt: '2026-12-08T00:00:00.000Z',
  },
  {
    id: 'f-skill',
    kind: 'skill',
    text: 'Python, TypeScript, React, FastAPI, LangChain, RAG, PyTorch, Hugging Face, Gemini, Docker, AWS, PostgreSQL, Redis, MongoDB',
    structured: {},
    sourceResumeId: null,
    createdAt: '2026-12-08T00:00:00.000Z',
  },
  {
    id: 'f-edu1',
    kind: 'education',
    text: 'B.Tech in Information Technology',
    structured: {},
    sourceResumeId: null,
    createdAt: '2026-12-08T00:00:00.000Z',
  },
  {
    id: 'f-edu2',
    kind: 'education',
    text: 'MSc in Business Analytics',
    structured: {},
    sourceResumeId: null,
    createdAt: '2026-12-08T00:00:00.000Z',
  },
];

const DEFAULT_EVAL_RESUMES: Resume[] = [
  {
    id: 'res-ai',
    roleTag: 'AI Engineer',
    label: 'AI Engineer Resume',
    filename: 'ai-resume.pdf',
    filePath: '/tmp/ai.pdf',
    isDefault: true,
    createdAt: '2026-12-08T00:00:00.000Z',
    parsed: {
      summary: 'Early-career AI Engineer skilled in Python, FastAPI, LangChain, RAG, PyTorch.',
      skills: [
        'Python',
        'TypeScript',
        'React',
        'FastAPI',
        'LangChain',
        'RAG',
        'PyTorch',
        'Hugging Face',
        'Gemini',
        'Docker',
        'AWS',
        'PostgreSQL',
        'Redis',
        'MongoDB',
      ],
      experiences: [
        {
          company: 'TechBeta',
          title: 'Software Developer Intern',
          startDate: '2024-01',
          endDate: '2024-12',
          bullets: ['Built Python FastAPI and React microservices'],
        },
      ],
      projects: [
        {
          name: 'LegalEase',
          technologies: ['Python', 'FastAPI', 'LangChain', 'MongoDB'],
          bullets: ['RAG pipeline in LangChain and FastAPI'],
        },
      ],
      education: [{ institution: 'NIT', degree: 'B.Tech', field: 'IT' }],
      links: [],
      certifications: [],
      achievements: [],
    },
  },
];

export async function runScoringEvalSuite(
  fixturePath: string,
  options?: {
    threshold?: number;
    extraLabeledJobs?: Array<
      Job & {
        latestScore: { feedback?: { label: 'good_match' | 'wrong_match'; reason: string } | null };
      }
    >;
  },
): Promise<ScoringEvalReport> {
  const cases = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as ScoringEvalCase[];
  const thresholdUsed = options?.threshold ?? DEFAULT_EVAL_PREFS.scoreThreshold;
  const evalPrefs: ProfilePreferences = {
    ...DEFAULT_EVAL_PREFS,
    scoreThreshold: thresholdUsed,
  };
  const candidate = computeCandidateExperience(
    DEFAULT_EVAL_PROFILE,
    DEFAULT_EVAL_FACTS,
    DEFAULT_EVAL_RESUMES,
    evalPrefs,
  );

  const failures: Array<{ id: string; note: string }> = [];
  const confusionBySeniority: Record<string, Record<string, number>> = {};
  const scoredRecords: Array<{ expectedApply: boolean; score: number; gated: boolean }> = [];

  for (const c of cases) {
    const job: Job = {
      id: c.id,
      source: 'eval',
      externalId: c.id,
      url: `https://example.com/jobs/${c.id}`,
      company: c.company,
      title: c.title,
      location: c.location,
      remote: c.remote,
      description: c.description,
      salaryText: null,
      postedAt: '2026-12-08T00:00:00.000Z',
      fetchedAt: '2026-12-08T00:00:00.000Z',
      dedupeHash: `eval-${c.id}`,
      status: 'new',
      searchQuery: null,
    };

    const req = await extractJobRequirements(job);
    const expKey = c.expectedSeniority || 'unknown';
    const actKey = req.seniority || 'unknown';
    confusionBySeniority[expKey] = confusionBySeniority[expKey] ?? {};
    confusionBySeniority[expKey]![actKey] = (confusionBySeniority[expKey]![actKey] ?? 0) + 1;

    const gate = evaluateHardGates(job, req, candidate, evalPrefs);
    let finalScore = 0;
    let actualDecision: 'apply' | 'review' | 'reject' = 'reject';

    if (gate.passed) {
      const chosen = await selectBestResume(job, DEFAULT_EVAL_RESUMES, undefined, {
        requirements: req,
      });
      const sub = computeRubricSubScores({
        job,
        requirements: req,
        candidate,
        preferences: evalPrefs,
        requirementTable: c.stubTable,
        resumeCoverageScore: chosen.coverageScore,
        resumeReason: chosen.reason,
        unknownWarningsCount: gate.unknownWarnings.length,
      });
      finalScore = sub.finalScore;
      actualDecision = sub.decision;
    }

    scoredRecords.push({
      expectedApply: c.expectedDecision === 'apply',
      score: finalScore,
      gated: !gate.passed,
    });

    const notes: string[] = [];
    if (req.seniority !== c.expectedSeniority) {
      notes.push(`seniority got "${req.seniority}" expected "${c.expectedSeniority}"`);
    }
    if (c.expectedMinYears !== null && req.minYears !== c.expectedMinYears) {
      notes.push(`minYears got ${req.minYears} expected ${c.expectedMinYears}`);
    }
    if (c.expectedGate !== null && gate.gateName !== c.expectedGate) {
      notes.push(`gate got "${gate.gateName}" expected "${c.expectedGate}"`);
    }
    if (c.expectedGate === null && !gate.passed) {
      notes.push(`unexpected gate "${gate.gateName}": ${gate.reason}`);
    }
    if (actualDecision !== c.expectedDecision) {
      notes.push(
        `decision got "${actualDecision}" (score=${finalScore}) expected "${c.expectedDecision}"`,
      );
    }
    if (finalScore < c.expectedScoreRange[0] || finalScore > c.expectedScoreRange[1]) {
      notes.push(
        `score ${finalScore} outside [${c.expectedScoreRange[0]}, ${c.expectedScoreRange[1]}]`,
      );
    }

    if (notes.length > 0) {
      failures.push({ id: c.id, note: notes.join('; ') });
    }
  }

  // Evaluate user-labeled feedback jobs from DB if provided (without failing fixed suite count assertions unnecessarily unless wrong)
  for (const lj of options?.extraLabeledJobs ?? []) {
    const label = lj.latestScore.feedback?.label;
    if (!label) continue;
    const req = await extractJobRequirements(lj);
    const gate = evaluateHardGates(lj, req, candidate, evalPrefs);
    const scoreVal = gate.passed ? ((lj.latestScore as { score?: number }).score ?? 0) : 0;
    scoredRecords.push({
      expectedApply: label === 'good_match',
      score: scoreVal,
      gated: !gate.passed,
    });
  }

  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const rec of scoredRecords) {
    const predApply = !rec.gated && rec.score >= thresholdUsed;
    if (predApply && rec.expectedApply) tp += 1;
    else if (predApply && !rec.expectedApply) fp += 1;
    else if (!predApply && rec.expectedApply) fn += 1;
  }

  const precisionAtThreshold = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(3)) : 1;
  const recallAtThreshold = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(3)) : 1;

  // Sweep candidate thresholds to suggest optimal threshold maximizing F1 with precision >= 0.85
  let suggestedThreshold = thresholdUsed;
  let bestF1 = -1;
  for (let cand = 55; cand <= 90; cand += 5) {
    let cTp = 0;
    let cFp = 0;
    let cFn = 0;
    for (const rec of scoredRecords) {
      const p = !rec.gated && rec.score >= cand;
      if (p && rec.expectedApply) cTp += 1;
      else if (p && !rec.expectedApply) cFp += 1;
      else if (!p && rec.expectedApply) cFn += 1;
    }
    const prec = cTp + cFp > 0 ? cTp / (cTp + cFp) : 1;
    const recV = cTp + cFn > 0 ? cTp / (cTp + cFn) : 1;
    const f1 = prec + recV > 0 ? (2 * prec * recV) / (prec + recV) : 0;
    if (prec >= 0.85 && f1 > bestF1) {
      bestF1 = f1;
      suggestedThreshold = cand;
    }
  }

  return {
    total: cases.length,
    passed: cases.length - failures.length,
    failed: failures.length,
    precisionAtThreshold,
    recallAtThreshold,
    thresholdUsed,
    suggestedThreshold,
    confusionBySeniority,
    failures,
  };
}

export interface RecallEvalCase {
  id: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  description: string;
  expectedRelevant: boolean;
  opportunityType: 'direct' | 'adjacent' | 'irrelevant';
}

export interface RecallEvalReport {
  total: number;
  relevantCount: number;
  irrelevantCount: number;
  truePositives: number;
  falseNegatives: number;
  falsePositives: number;
  recall: number;
  precision: number;
  directRecall: number;
  adjacentRecall: number;
  hitCountsByStrategy: Record<string, number>;
  missedRelevantIds: string[];
}

export const DEFAULT_HIGH_RECALL_EVAL_CASES: RecallEvalCase[] = [
  {
    id: 'recall-direct-ai',
    title: 'AI Application Developer',
    company: 'VectorLabs',
    location: 'Bengaluru, India',
    remote: true,
    description:
      'Build RAG pipelines, AI agents, and FastAPI microservices using Python and MongoDB. Nice to have: AWS Lambda.',
    expectedRelevant: true,
    opportunityType: 'direct',
  },
  {
    id: 'recall-terminology-nextjs',
    title: 'Frontend Product Engineer',
    company: 'CraftUI',
    location: 'Remote',
    remote: true,
    description:
      'We build responsive web apps using Next.js, TypeScript, and modern SSR component patterns. Bonus: GraphQL experience.',
    expectedRelevant: true,
    opportunityType: 'direct',
  },
  {
    id: 'recall-transferable-k8s',
    title: 'Cloud Platform Engineer',
    company: 'InfraScale',
    location: 'Bengaluru, India',
    remote: false,
    description:
      'Own container orchestration, deployment pipelines, Kubernetes manifests, GitHub Actions CI/CD, and cloud observability.',
    expectedRelevant: true,
    opportunityType: 'adjacent',
  },
  {
    id: 'recall-project-capability',
    title: 'LLM Systems Engineer',
    company: 'NovaMind',
    location: 'Remote',
    remote: true,
    description:
      '2+ years building production LLM workflows, vector search retrieval, evaluation suites, and FastAPI endpoints.',
    expectedRelevant: true,
    opportunityType: 'adjacent',
  },
  {
    id: 'recall-hybrid-solutions',
    title: 'Solutions Engineer',
    company: 'EnterpriseAI',
    location: 'Remote',
    remote: true,
    description:
      'Partner with customers to design API integrations, prototype Python/React AI workflows, and translate business requirements.',
    expectedRelevant: true,
    opportunityType: 'adjacent',
  },
  {
    id: 'recall-hybrid-apm',
    title: 'Associate Product Manager - AI Platform',
    company: 'ProductPulse',
    location: 'Bengaluru, India',
    remote: true,
    description:
      'Define roadmap for developer tooling and analytics dashboards, collaborate with engineering on API specs and SQL metrics.',
    expectedRelevant: true,
    opportunityType: 'adjacent',
  },
  {
    id: 'recall-neg-nursing',
    title: 'Registered Pediatric ICU Nurse',
    company: 'City Hospital',
    location: 'Bengaluru, India',
    remote: false,
    description:
      'Provide bedside intensive clinical care, medication administration, patient triage, and ICU monitoring in pediatrics.',
    expectedRelevant: false,
    opportunityType: 'irrelevant',
  },
  {
    id: 'recall-neg-civil',
    title: 'Structural Bridge Civil Engineer',
    company: 'BuildCorp',
    location: 'Mumbai, India',
    remote: false,
    description:
      'Design reinforced concrete bridge foundations using AutoCAD and STAAD Pro and supervise highway construction sites.',
    expectedRelevant: false,
    opportunityType: 'irrelevant',
  },
];

export async function runRecallEvalSuite(
  cases: RecallEvalCase[] = DEFAULT_HIGH_RECALL_EVAL_CASES,
): Promise<RecallEvalReport> {
  const insight = await buildIntelligentCandidateProfile({
    resumes: DEFAULT_EVAL_RESUMES,
    facts: DEFAULT_EVAL_FACTS,
    profile: DEFAULT_EVAL_PROFILE,
  });

  const jobs: Job[] = cases.map((c) => ({
    id: c.id,
    source: 'eval',
    externalId: c.id,
    url: `https://example.com/jobs/${c.id}`,
    company: c.company,
    title: c.title,
    location: c.location,
    remote: c.remote,
    description: c.description,
    salaryText: null,
    postedAt: '2026-12-08T00:00:00.000Z',
    fetchedAt: '2026-12-08T00:00:00.000Z',
    dedupeHash: `recall-eval-${c.id}`,
    status: 'new',
    searchQuery: null,
  }));

  const retrieval = await retrieveCandidateJobs({
    jobs,
    profile: DEFAULT_EVAL_PROFILE,
    resumes: DEFAULT_EVAL_RESUMES,
    facts: DEFAULT_EVAL_FACTS,
    insight,
  });

  let tp = 0;
  let fp = 0;
  let fn = 0;
  let directTotal = 0;
  let directHits = 0;
  let adjacentTotal = 0;
  let adjacentHits = 0;
  const missedRelevantIds: string[] = [];

  for (const c of cases) {
    const sig = retrieval.signalsByJobId.get(c.id);
    const predictedRelevant = Boolean(sig?.included);
    if (c.opportunityType === 'direct') {
      directTotal += 1;
      if (predictedRelevant) directHits += 1;
    } else if (c.opportunityType === 'adjacent') {
      adjacentTotal += 1;
      if (predictedRelevant) adjacentHits += 1;
    }

    if (predictedRelevant && c.expectedRelevant) tp += 1;
    else if (predictedRelevant && !c.expectedRelevant) fp += 1;
    else if (!predictedRelevant && c.expectedRelevant) {
      fn += 1;
      missedRelevantIds.push(c.id);
    }
  }

  return {
    total: cases.length,
    relevantCount: cases.filter((c) => c.expectedRelevant).length,
    irrelevantCount: cases.filter((c) => !c.expectedRelevant).length,
    truePositives: tp,
    falseNegatives: fn,
    falsePositives: fp,
    recall: tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(3)) : 1,
    precision: tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(3)) : 1,
    directRecall: directTotal > 0 ? Number((directHits / directTotal).toFixed(3)) : 1,
    adjacentRecall: adjacentTotal > 0 ? Number((adjacentHits / adjacentTotal).toFixed(3)) : 1,
    hitCountsByStrategy: retrieval.hitCountsByStrategy,
    missedRelevantIds,
  };
}
