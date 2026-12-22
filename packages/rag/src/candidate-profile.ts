import crypto from 'node:crypto';
import { z } from 'zod';
import {
  type CandidateProfileInsight,
  type Profile,
  type ProfileFact,
  type Resume,
  type SkillRelationshipEntry,
  candidateProfileInsightSchema,
} from '@jobpilot/shared';
import type { LlmService } from '@jobpilot/llm';

const LANGUAGE_PATTERNS = [
  'Python',
  'TypeScript',
  'JavaScript',
  'Java',
  'Go',
  'Golang',
  'Rust',
  'C++',
  'C#',
  'SQL',
  'Bash',
  'Kotlin',
  'Swift',
];
const BACKEND_FRONTEND_PATTERNS = [
  'React',
  'Next.js',
  'Remix',
  'Node.js',
  'Express',
  'FastAPI',
  'Django',
  'Flask',
  'GraphQL',
  'REST API',
  'HTML',
  'CSS',
  'Tailwind',
  'Vue',
  'Angular',
  'Microservices',
];
const CLOUD_DEVOPS_PATTERNS = [
  'Docker',
  'Kubernetes',
  'AWS',
  'GCP',
  'Azure',
  'Terraform',
  'CI/CD',
  'GitHub Actions',
  'Jenkins',
  'Linux',
  'Nginx',
  'Serverless',
];
const AI_ML_LLM_PATTERNS = [
  'LangChain',
  'LangGraph',
  'LlamaIndex',
  'RAG',
  'LLM',
  'PyTorch',
  'TensorFlow',
  'Hugging Face',
  'Transformers',
  'Fine-Tuning',
  'DistilBERT',
  'XGBoost',
  'Scikit-Learn',
  'Prompt Engineering',
  'Embeddings',
  'Vector Search',
  'Gemini',
  'OpenAI',
  'MLOps',
  'NLP',
  'AI Agents',
];
const DATABASE_PATTERNS = [
  'PostgreSQL',
  'MongoDB',
  'Redis',
  'MySQL',
  'SQLite',
  'Pinecone',
  'Weaviate',
  'Qdrant',
  'ChromaDB',
  'pgvector',
  'Vector Database',
];
const BUSINESS_PRODUCT_PATTERNS = [
  'Business Analytics',
  'Product Management',
  'Data Analysis',
  'Stakeholder Management',
  'A/B Testing',
  'Metrics',
  'Agile',
  'Technical Writing',
  'Solutions Architecture',
  'Customer Onboarding',
];

// Fallback cluster definitions used only when LLM enrichment is unavailable or offline.
// When an LLM provider is configured, AI expands skill relationships and roles dynamically.
const OFFLINE_CAPABILITY_CLUSTERS: Array<{
  trigger: RegExp;
  equivalents: string[];
  related: string[];
  transferable: string[];
  domains: string[];
  roles: { direct: string[]; adjacent: string[]; emergingHybrid: string[] };
}> = [
  {
    trigger: /\b(react|next\.?js|remix|vue|angular|frontend|tailwind|typescript)\b/i,
    equivalents: ['Next.js', 'Remix', 'SPA Frameworks'],
    related: ['TypeScript', 'Frontend Engineering', 'UI Engineering', 'Component Architecture'],
    transferable: ['Frontend Architecture', 'Design Systems', 'Client State Management'],
    domains: ['frontend', 'fullstack', 'web'],
    roles: {
      direct: ['Frontend Engineer', 'React Developer'],
      adjacent: ['Full Stack Developer', 'Software Engineer', 'UI Engineer'],
      emergingHybrid: ['AI Product Engineer', 'Solutions Engineer'],
    },
  },
  {
    trigger:
      /\b(fastapi|django|flask|node\.?js|express|python|backend|rest\s*api|microservices)\b/i,
    equivalents: ['REST Services', 'API Engineering', 'Asynchronous Backends'],
    related: ['FastAPI', 'Node.js', 'Backend Development', 'System Design', 'Webhooks'],
    transferable: ['API Design', 'Service Integration', 'Production Reliability'],
    domains: ['backend', 'fullstack', 'software'],
    roles: {
      direct: ['Backend Engineer', 'Python Developer', 'Software Engineer'],
      adjacent: ['Full Stack Engineer', 'Platform Engineer', 'Integration Engineer'],
      emergingHybrid: ['Implementation Engineer', 'Solutions Engineer', 'Technical Consultant'],
    },
  },
  {
    trigger:
      /\b(docker|kubernetes|aws|gcp|azure|ci\/cd|github\s*actions|jenkins|terraform|linux)\b/i,
    equivalents: ['Containerization', 'Deployment Automation', 'Infrastructure Orchestration'],
    related: ['Docker', 'Kubernetes', 'CI/CD', 'GitHub Actions', 'Cloud Infrastructure'],
    transferable: ['Release Engineering', 'Observability', 'Cloud Deployment'],
    domains: ['devops', 'cloud', 'platform'],
    roles: {
      direct: ['DevOps Engineer', 'Cloud Engineer'],
      adjacent: ['Site Reliability Engineer', 'Platform Engineer', 'MLOps Engineer'],
      emergingHybrid: ['Solutions Architect', 'Implementation Engineer'],
    },
  },
  {
    trigger:
      /\b(langchain|langgraph|rag|llm|genai|generative\s*ai|gemini|openai|hugging\s*face|pytorch|distilbert|xgboost|ml)\b/i,
    equivalents: ['LLM Applications', 'RAG Pipelines', 'Model Fine-Tuning', 'NLP Workflows'],
    related: ['AI Agents', 'Embeddings', 'Vector Databases', 'Prompt Evaluation', 'ML Serving'],
    transferable: ['Applied AI Architecture', 'Unstructured Data Extraction', 'AI Safety & Evals'],
    domains: ['ai_ml', 'llm', 'genai'],
    roles: {
      direct: ['AI Engineer', 'ML Engineer', 'LLM Engineer', 'Applied AI Engineer'],
      adjacent: ['AI Application Developer', 'GenAI Engineer', 'MLOps Engineer', 'NLP Engineer'],
      emergingHybrid: ['Solutions Engineer', 'Forward Deployed Engineer', 'AI Product Engineer'],
    },
  },
  {
    trigger:
      /\b(sql|postgresql|mongodb|redis|analytics|business\s+analytics|tableau|power\s*bi|pandas|data)\b/i,
    equivalents: ['Relational Modeling', 'Query Optimization', 'Data Pipelines'],
    related: ['PostgreSQL', 'MongoDB', 'Data Analysis', 'ETL Workflows', 'Experimentation'],
    transferable: ['Analytical Problem Solving', 'KPI Instrumentation', 'Data Storytelling'],
    domains: ['data', 'analytics', 'product'],
    roles: {
      direct: ['Data Analyst', 'Analytics Engineer'],
      adjacent: ['Business Analyst', 'Data Engineer', 'Technical Product Analyst'],
      emergingHybrid: [
        'Associate Product Manager',
        'Product Operations Specialist',
        'Technical Consultant',
      ],
    },
  },
];

const llmInsightSchema = z.object({
  languages: z.array(z.string()).default([]),
  backendFrontend: z.array(z.string()).default([]),
  cloudDevOps: z.array(z.string()).default([]),
  aiMlLlm: z.array(z.string()).default([]),
  databases: z.array(z.string()).default([]),
  businessProduct: z.array(z.string()).default([]),
  suitableSeniorities: z.array(z.string()).default([]),
  expandedRoles: z
    .object({
      direct: z.array(z.string()).default([]),
      adjacent: z.array(z.string()).default([]),
      emergingHybrid: z.array(z.string()).default([]),
    })
    .default({ direct: [], adjacent: [], emergingHybrid: [] }),
  skillRelationships: z
    .array(
      z.object({
        skill: z.string(),
        equivalents: z.array(z.string()).default([]),
        related: z.array(z.string()).default([]),
        transferableCapabilities: z.array(z.string()).default([]),
        domains: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  capabilitySummary: z.string().default(''),
});

export function computeCandidateFingerprint(
  resumes: readonly Resume[],
  facts: readonly ProfileFact[],
  preferences?: Profile['preferences'] | null,
): string {
  const payload = {
    resumes: resumes.map((r) => ({
      id: r.id,
      roleTag: r.roleTag,
      parsed: r.parsed,
    })),
    facts: facts.map((f) => ({ id: f.id, kind: f.kind, text: f.text })),
    roles: preferences?.targetRoles ?? [],
    yoe: preferences?.yearsOfExperience ?? null,
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload), 'utf8')
    .digest('hex')
    .slice(0, 24);
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function extractMatchingTerms(text: string, dictionary: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return dictionary.filter((term) => {
    const t = term.toLowerCase();
    if (t.length <= 3) {
      const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`, 'i').test(lower);
    }
    return lower.includes(t);
  });
}

function buildDeterministicEvidence(
  resumes: readonly Resume[],
  facts: readonly ProfileFact[],
  profile?: Profile | null,
) {
  const demonstratedTokens: string[] = [];
  const listedTokens: string[] = [];
  const projectsSummary: CandidateProfileInsight['projectsSummary'] = [];
  const experiencesSummary: CandidateProfileInsight['experiencesSummary'] = [];
  const educationCerts: string[] = [];

  for (const r of resumes) {
    listedTokens.push(...(r.parsed?.skills ?? []));
    for (const ex of r.parsed?.experiences ?? []) {
      const text = `${ex.title} ${ex.bullets.join(' ')}`;
      const caps = dedupeStrings([
        ...extractMatchingTerms(text, [
          ...LANGUAGE_PATTERNS,
          ...BACKEND_FRONTEND_PATTERNS,
          ...CLOUD_DEVOPS_PATTERNS,
          ...AI_ML_LLM_PATTERNS,
          ...DATABASE_PATTERNS,
          ...BUSINESS_PRODUCT_PATTERNS,
        ]),
      ]);
      demonstratedTokens.push(...caps);
      experiencesSummary.push({
        role: ex.title,
        company: ex.company,
        capabilities: caps,
        responsibilities: ex.bullets.slice(0, 6),
      });
    }
    for (const proj of r.parsed?.projects ?? []) {
      const text = `${proj.name} ${proj.description ?? ''} ${proj.technologies.join(' ')} ${proj.bullets.join(' ')}`;
      const caps = dedupeStrings([
        ...proj.technologies,
        ...extractMatchingTerms(text, [
          ...LANGUAGE_PATTERNS,
          ...BACKEND_FRONTEND_PATTERNS,
          ...CLOUD_DEVOPS_PATTERNS,
          ...AI_ML_LLM_PATTERNS,
          ...DATABASE_PATTERNS,
          ...BUSINESS_PRODUCT_PATTERNS,
        ]),
      ]);
      demonstratedTokens.push(...caps);
      projectsSummary.push({
        name: proj.name,
        capabilities: caps,
        technologies: dedupeStrings(proj.technologies),
        summary: [proj.description, ...proj.bullets].filter(Boolean).join(' ').slice(0, 320),
      });
    }
    for (const edu of r.parsed?.education ?? []) {
      const label = [edu.institution, edu.degree, edu.field, edu.graduationDate]
        .filter(Boolean)
        .join(' — ');
      if (label) educationCerts.push(label);
    }
    educationCerts.push(...(r.parsed?.certifications ?? []));
  }

  for (const f of facts) {
    if (f.kind === 'experience' || f.kind === 'project') {
      const caps = extractMatchingTerms(f.text, [
        ...LANGUAGE_PATTERNS,
        ...BACKEND_FRONTEND_PATTERNS,
        ...CLOUD_DEVOPS_PATTERNS,
        ...AI_ML_LLM_PATTERNS,
        ...DATABASE_PATTERNS,
        ...BUSINESS_PRODUCT_PATTERNS,
      ]);
      demonstratedTokens.push(...caps);
      if (f.kind === 'project' && projectsSummary.length < 10) {
        const already = projectsSummary.some((p) =>
          f.text.toLowerCase().includes(p.name.toLowerCase()),
        );
        if (!already) {
          projectsSummary.push({
            name: f.text.split(/[:[\]]/)[0]?.trim() || 'Project',
            capabilities: caps,
            technologies: caps,
            summary: f.text.slice(0, 320),
          });
        }
      }
    } else if (f.kind === 'skill') {
      for (const s of f.text.replace(/^verified skills?:/i, '').split(/[,;|/]+/)) {
        const clean = s.trim();
        if (clean.length >= 2 && clean.length <= 40) listedTokens.push(clean);
      }
    } else if (f.kind === 'education' || f.kind === 'certification') {
      educationCerts.push(f.text);
    }
  }

  const demonstratedSkills = dedupeStrings(demonstratedTokens);
  const demoSet = new Set(demonstratedSkills.map((s) => s.toLowerCase()));
  const listedOnlySkills = dedupeStrings(listedTokens).filter((s) => !demoSet.has(s.toLowerCase()));

  const fullCorpus = [
    profile?.preferences.targetRoles.join(' ') ?? '',
    ...demonstratedSkills,
    ...listedOnlySkills,
    ...educationCerts,
    ...projectsSummary.map((p) => `${p.name} ${p.summary}`),
    ...experiencesSummary.map((e) => `${e.role} ${e.responsibilities.join(' ')}`),
  ].join('\n');

  const languages = dedupeStrings(extractMatchingTerms(fullCorpus, LANGUAGE_PATTERNS));
  const backendFrontend = dedupeStrings(
    extractMatchingTerms(fullCorpus, BACKEND_FRONTEND_PATTERNS),
  );
  const cloudDevOps = dedupeStrings(extractMatchingTerms(fullCorpus, CLOUD_DEVOPS_PATTERNS));
  const aiMlLlm = dedupeStrings(extractMatchingTerms(fullCorpus, AI_ML_LLM_PATTERNS));
  const databases = dedupeStrings(extractMatchingTerms(fullCorpus, DATABASE_PATTERNS));
  const businessProduct = dedupeStrings(
    extractMatchingTerms(fullCorpus, BUSINESS_PRODUCT_PATTERNS),
  );

  const directRoles: string[] = [...(profile?.preferences.targetRoles ?? [])];
  const adjacentRoles: string[] = [];
  const hybridRoles: string[] = [];
  const skillRelationships: SkillRelationshipEntry[] = [];

  for (const cluster of OFFLINE_CAPABILITY_CLUSTERS) {
    if (!cluster.trigger.test(fullCorpus)) continue;
    directRoles.push(...cluster.roles.direct);
    adjacentRoles.push(...cluster.roles.adjacent);
    hybridRoles.push(...cluster.roles.emergingHybrid);
    const matchingSkills = [...demonstratedSkills, ...listedOnlySkills].filter((s) =>
      cluster.trigger.test(s),
    );
    const anchor = matchingSkills[0] ?? cluster.related[0] ?? 'Core Stack';
    skillRelationships.push({
      skill: anchor,
      equivalents: cluster.equivalents,
      related: cluster.related,
      transferableCapabilities: cluster.transferable,
      domains: cluster.domains,
    });
  }

  const yoe = profile?.preferences.yearsOfExperience ?? null;
  const suitableSeniorities = dedupeStrings([
    ...(profile?.preferences.seniority ?? []),
    ...(yoe === null || yoe <= 2 ? ['intern', 'entry', 'junior'] : []),
    ...(projectsSummary.length >= 2 && (yoe ?? 0) >= 1 ? ['mid'] : []),
  ]);

  return {
    demonstratedSkills,
    listedOnlySkills,
    languages,
    backendFrontend,
    cloudDevOps,
    aiMlLlm,
    databases,
    businessProduct,
    projectsSummary,
    experiencesSummary,
    educationCertifications: dedupeStrings(educationCerts),
    suitableSeniorities,
    expandedRoles: {
      direct: dedupeStrings(directRoles).slice(0, 10),
      adjacent: dedupeStrings(adjacentRoles).slice(0, 12),
      emergingHybrid: dedupeStrings(hybridRoles).slice(0, 10),
    },
    skillRelationships,
    fullCorpus,
  };
}

/**
 * Analyzes the complete CV (experiences, projects, skills, education, facts) to build
 * an intelligent capability profile with dynamic skill relationships and broad role discovery.
 */
export async function buildIntelligentCandidateProfile(params: {
  resumes: readonly Resume[];
  facts: readonly ProfileFact[];
  profile?: Profile | null;
  llm?: LlmService;
  localOnlyMode?: boolean;
}): Promise<CandidateProfileInsight> {
  const { resumes, facts, profile, llm } = params;
  const fingerprint = computeCandidateFingerprint(resumes, facts, profile?.preferences);
  const det = buildDeterministicEvidence(resumes, facts, profile);

  if (llm && (resumes.length > 0 || facts.length > 0)) {
    const cvContext = [
      `Configured Target Roles: ${profile?.preferences.targetRoles.join(', ') || 'Unspecified'}`,
      `Years of Experience Setting: ${profile?.preferences.yearsOfExperience ?? 'Unspecified'}`,
      `Demonstrated Skills (from projects & experience): ${det.demonstratedSkills.join(', ') || 'None'}`,
      `Other Listed Skills: ${det.listedOnlySkills.join(', ') || 'None'}`,
      ...resumes.map((r) =>
        [
          `Resume [${r.roleTag}]: ${r.parsed?.summary ?? ''}`,
          ...(r.parsed?.experiences ?? []).map(
            (ex) =>
              `EXP ${ex.title} @ ${ex.company} (${ex.startDate ?? ''}..${ex.endDate ?? ''}): ${ex.bullets.join('; ')}`,
          ),
          ...(r.parsed?.projects ?? []).map(
            (p) =>
              `PROJ ${p.name} [${p.technologies.join(', ')}]: ${p.description ?? ''} ${p.bullets.join('; ')}`,
          ),
          ...(r.parsed?.education ?? []).map(
            (e) => `EDU ${e.institution} ${e.degree ?? ''} ${e.field ?? ''}`,
          ),
          r.parsed?.certifications?.length ? `CERTS: ${r.parsed.certifications.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      ),
      ...facts
        .filter((f) => f.kind === 'experience' || f.kind === 'project' || f.kind === 'education')
        .slice(0, 20)
        .map((f) => `FACT[${f.kind}]: ${f.text}`),
    ]
      .join('\n\n')
      .slice(0, 12_000);

    try {
      const res = await llm.completeJson(
        {
          localOnlyMode: params.localOnlyMode ?? profile?.preferences.localOnlyMode,
          temperature: 0,
          maxTokens: 1600,
          messages: [
            {
              role: 'system',
              content:
                'You are an expert technical career strategist maximizing job discovery recall from a candidate CV without ever inventing false credentials.\n' +
                'Analyze the full CV (giving higher weight to skills/projects actually implemented than generic skill tags).\n' +
                '1. Classify skills into languages, backendFrontend, cloudDevOps, aiMlLlm, databases, businessProduct.\n' +
                '2. Discover DYNAMIC semantic skill relationships (equivalents, related frameworks, transferable capabilities, domains) grounded in what the candidate actually built — do NOT limit to fixed mappings.\n' +
                '3. Generate a broad set of suitable job titles across 3 tiers: direct roles, adjacent technical roles, and emerging/hybrid technical+business roles.\n' +
                '4. Return ONLY valid JSON matching: {languages:[], backendFrontend:[], cloudDevOps:[], aiMlLlm:[], databases:[], businessProduct:[], suitableSeniorities:[], expandedRoles:{direct:[], adjacent:[], emergingHybrid:[]}, skillRelationships:[{skill, equivalents:[], related:[], transferableCapabilities:[], domains:[]}], capabilitySummary:string}.',
            },
            {
              role: 'user',
              content: cvContext,
            },
          ],
        },
        llmInsightSchema,
        1,
      );

      const d = res.data;
      return candidateProfileInsightSchema.parse({
        demonstratedSkills: det.demonstratedSkills,
        listedOnlySkills: det.listedOnlySkills,
        languages: dedupeStrings([...det.languages, ...d.languages]),
        backendFrontend: dedupeStrings([...det.backendFrontend, ...d.backendFrontend]),
        cloudDevOps: dedupeStrings([...det.cloudDevOps, ...d.cloudDevOps]),
        aiMlLlm: dedupeStrings([...det.aiMlLlm, ...d.aiMlLlm]),
        databases: dedupeStrings([...det.databases, ...d.databases]),
        businessProduct: dedupeStrings([...det.businessProduct, ...d.businessProduct]),
        projectsSummary: det.projectsSummary,
        experiencesSummary: det.experiencesSummary,
        educationCertifications: det.educationCertifications,
        suitableSeniorities: dedupeStrings([...det.suitableSeniorities, ...d.suitableSeniorities]),
        expandedRoles: {
          direct: dedupeStrings([...det.expandedRoles.direct, ...d.expandedRoles.direct]).slice(
            0,
            12,
          ),
          adjacent: dedupeStrings([
            ...det.expandedRoles.adjacent,
            ...d.expandedRoles.adjacent,
          ]).slice(0, 15),
          emergingHybrid: dedupeStrings([
            ...det.expandedRoles.emergingHybrid,
            ...d.expandedRoles.emergingHybrid,
          ]).slice(0, 12),
        },
        skillRelationships:
          d.skillRelationships.length > 0 ? d.skillRelationships : det.skillRelationships,
        capabilitySummary:
          d.capabilitySummary ||
          `Demonstrated capabilities in ${det.demonstratedSkills.slice(0, 10).join(', ')} across ${det.projectsSummary.length} project(s) and ${det.experiencesSummary.length} experience(s).`,
        generatedAt: new Date().toISOString(),
        source: 'llm',
        fingerprint,
      });
    } catch {
      // Fall back cleanly to deterministic capability profile
    }
  }

  return candidateProfileInsightSchema.parse({
    demonstratedSkills: det.demonstratedSkills,
    listedOnlySkills: det.listedOnlySkills,
    languages: det.languages,
    backendFrontend: det.backendFrontend,
    cloudDevOps: det.cloudDevOps,
    aiMlLlm: det.aiMlLlm,
    databases: det.databases,
    businessProduct: det.businessProduct,
    projectsSummary: det.projectsSummary,
    experiencesSummary: det.experiencesSummary,
    educationCertifications: det.educationCertifications,
    suitableSeniorities: det.suitableSeniorities,
    expandedRoles: det.expandedRoles,
    skillRelationships: det.skillRelationships,
    capabilitySummary:
      det.demonstratedSkills.length > 0
        ? `Demonstrated capabilities in ${det.demonstratedSkills.slice(0, 12).join(', ')} across ${det.projectsSummary.length} project(s) and ${det.experiencesSummary.length} role(s).`
        : 'Upload a CV or add profile facts to unlock full capability and transferable skill discovery.',
    generatedAt: new Date().toISOString(),
    source: 'deterministic',
    fingerprint,
  });
}
