export const JOB_STATUSES = [
  'new',
  'scored',
  'below_threshold',
  'rejected_gate',
  'pending_approval',
  'approved',
  'skipped',
  'applied',
  'failed',
  'expired',
  'incomplete',
] as const;

export const SENIORITY_LEVELS = [
  'intern',
  'entry',
  'junior',
  'mid',
  'senior',
  'lead',
  'manager',
  'executive',
  'unknown',
] as const;

export const EMPLOYMENT_TYPES = [
  'full_time',
  'part_time',
  'contract',
  'internship',
  'freelance',
  'unknown',
] as const;

export const MATCH_DECISION_BANDS = ['apply', 'review', 'reject'] as const;

export const MATCH_TIERS = ['direct', 'adjacent', 'discovery', 'low'] as const;
export type MatchTier = (typeof MATCH_TIERS)[number];

export const RETRIEVAL_STRATEGIES = [
  'exact_skill',
  'semantic_embedding',
  'related_skill',
  'responsibility_similarity',
  'title_expansion',
  'transferable_skill',
  'project_to_job',
] as const;

export const FACT_KINDS = [
  'experience',
  'project',
  'skill',
  'education',
  'achievement',
  'certification',
  'link',
  'other',
] as const;

export const APPROVAL_STATUSES = ['pending', 'approved', 'skipped', 'expired'] as const;

export const APPLICATION_MODES = ['dry_run', 'submitted'] as const;

export const APPLICATION_STATUSES = ['filled', 'submitted', 'blocked', 'failed'] as const;

export const VALIDATION_STATUSES = ['passed', 'failed'] as const;

export const EMAIL_CLASSIFICATIONS = [
  'interview',
  'assessment',
  'rejection',
  'bounce',
  'unsubscribe',
  'alert',
  'other',
] as const;

export const CONTACT_TYPES = [
  'application_inbox',
  'named_recruiter',
  'generic_info',
  'personal',
] as const;

export const CONTACT_MX_STATUSES = ['unverified', 'syntax_ok', 'mx_valid', 'invalid'] as const;

export const CONTACT_CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;

export const CONTACT_STATUSES = ['active', 'unconfirmed', 'suppressed', 'invalid'] as const;

export const OUTREACH_KINDS = ['application', 'follow_up', 'reply'] as const;

export const OUTREACH_TONES = ['formal', 'friendly', 'concise'] as const;

export const OUTREACH_STATUSES = [
  'drafted',
  'pending_approval',
  'approved',
  'sending',
  'sent',
  'bounced',
  'replied',
  'suppressed',
  'failed',
  'discarded',
] as const;

export const OUTREACH_EVENT_TYPES = [
  'drafted',
  'approved',
  'sent',
  'bounced',
  'replied',
  'suppressed',
  'failed',
  'discarded',
] as const;

export const SUPPRESSION_REASONS = [
  'bounce',
  'unsubscribe',
  'user_blocked',
  'company_blocked',
  'invalid',
] as const;

export const MAX_DAILY_OUTREACH_SEND_CAP = 25;

export const AUDIT_ACTORS = ['system', 'agent', 'user'] as const;

export const RUN_TRIGGERS = ['schedule', 'manual'] as const;

export const RUN_STATUSES = ['running', 'completed', 'failed', 'cancelled'] as const;

export const AGENT_TOKEN_SCOPES = ['read', 'write', 'gated'] as const;

export const AGENT_TASK_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'session_needed',
  'cancelled',
] as const;

export const AGENT_TASK_KINDS = ['scraping', 'matching', 'tailoring', 'application'] as const;

export const AGENT_NOTIFICATION_TYPES = [
  'task_completed',
  'task_progress',
  'task_failed',
  'approval_needed',
  'reply_received',
  'session_needed',
] as const;

export const DEFAULT_APPLY_SCORE_THRESHOLD = 75;
export const DEFAULT_REVIEW_SCORE_THRESHOLD = 55;
export const DEFAULT_BORDERLINE_BAND = 8;
export const DEFAULT_DAILY_PROACTIVE_CAP = 6;
export const MAX_DAILY_PROACTIVE_CAP = 24;

export const APPROVAL_KINDS = [
  'application',
  'outreach',
  'tailor_documents',
  'fact_confirm',
  'resume_update',
  'settings_change',
  'delete_record',
] as const;

export const FACT_PROVENANCE_SOURCES = [
  'user_confirmed',
  'resume_parse',
  'pending_confirmation',
] as const;

export const UNTRUSTED_DATA_START = '<<<UNTRUSTED_DATA_START>>>';
export const UNTRUSTED_DATA_END = '<<<UNTRUSTED_DATA_END>>>';

export interface ProviderPreset {
  id: string;
  name: string;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultEmbeddingModel: string | null;
  requiresApiKey: boolean;
  isLocal: boolean;
  suggestedRpmLimit: number;
  suggestedDailyLimit: number;
  freeTierHint: string;
  privacyNotice: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.1:8b',
    defaultEmbeddingModel: 'nomic-embed-text',
    requiresApiKey: false,
    isLocal: true,
    suggestedRpmLimit: 120,
    suggestedDailyLimit: 5000,
    freeTierHint: 'Runs 100% locally on your hardware with no API quotas.',
    privacyNotice: 'Local-only: prompts and resumes never leave your machine.',
  },
  {
    id: 'groq',
    name: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    defaultEmbeddingModel: null,
    requiresApiKey: true,
    isLocal: false,
    suggestedRpmLimit: 30,
    suggestedDailyLimit: 1000,
    freeTierHint: 'Editable hint: free tier is typically rate-limited per minute and day.',
    privacyNotice:
      'Cloud free tier: check provider terms; prompts may be logged or used for product improvement depending on plan.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (:free)',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    defaultEmbeddingModel: null,
    requiresApiKey: true,
    isLocal: false,
    suggestedRpmLimit: 20,
    suggestedDailyLimit: 200,
    freeTierHint: 'Editable hint: :free models have provider-enforced daily and per-minute caps.',
    privacyNotice:
      'Cloud free tier: some :free model endpoints log prompts for model/product improvement. Enable local-only mode if undesired.',
  },
  {
    id: 'nvidia-nim',
    name: 'NVIDIA NIM',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'meta/llama-3.1-70b-instruct',
    defaultEmbeddingModel: null,
    requiresApiKey: true,
    isLocal: false,
    suggestedRpmLimit: 40,
    suggestedDailyLimit: 1000,
    freeTierHint: 'Editable hint: free developer credits are subject to NVIDIA trial quotas.',
    privacyNotice: 'Cloud API: data is transmitted to NVIDIA endpoints.',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    defaultModel: 'gemini-2.5-flash',
    defaultEmbeddingModel: 'text-embedding-004',
    requiresApiKey: true,
    isLocal: false,
    suggestedRpmLimit: 15,
    suggestedDailyLimit: 1500,
    freeTierHint: 'Editable hint: Gemini free tier limits vary by model and region.',
    privacyNotice:
      'Cloud free tier: Google AI Studio free tier may use prompts to improve products unless on a paid billing tier.',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    defaultEmbeddingModel: 'text-embedding-3-small',
    requiresApiKey: true,
    isLocal: false,
    suggestedRpmLimit: 60,
    suggestedDailyLimit: 2000,
    freeTierHint: 'Paid API key required; configure budget-safe daily request limits.',
    privacyNotice: 'Cloud API: data sent to OpenAI per API data usage policy.',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-sonnet-latest',
    defaultEmbeddingModel: null,
    requiresApiKey: true,
    isLocal: false,
    suggestedRpmLimit: 50,
    suggestedDailyLimit: 1000,
    freeTierHint: 'Paid API key required; configure budget-safe daily request limits.',
    privacyNotice: 'Cloud API: data sent to Anthropic per commercial API terms.',
  },
] as const;

export const ALLOWED_RESUME_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;

export const MAX_RESUME_BYTES = 10 * 1024 * 1024; // 10 MB
