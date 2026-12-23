export const JOB_STATUSES = [
  'new',
  'pending_jd',
  'rejected',
  'scored',
  'queued',
  'tailoring',
  'ready',
  'applying',
  'below_threshold',
  'rejected_gate',
  'unverified',
  'pending_approval',
  'approved',
  'needs_human',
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

export const APPLICATION_STATUSES = [
  'claimed',
  'filling',
  'awaiting_human',
  'submitting',
  'filled',
  'submitted',
  'confirmed',
  'unconfirmed',
  'blocked',
  'failed',
  'withdrawn',
] as const;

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
  'paused',
  'budget_exhausted',
  'completed',
  'failed',
  'session_needed',
  'cancelled',
] as const;

export const AGENT_TASK_KINDS = [
  'scraping',
  'matching',
  'tailoring',
  'application',
  'goal',
  'research',
  'connection',
  'briefing',
  'outreach',
] as const;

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

export const CONNECTION_TYPES = ['oauth', 'browser_session', 'plugin'] as const;

export const CONNECTION_STATUSES = [
  'not_connected',
  'pending',
  'connected',
  'expired',
  'needs_attention',
] as const;

export const KNOWN_CONNECTION_PROVIDERS = [
  'google_gmail',
  'google_calendar',
  'linkedin',
  'naukri',
  'instahyre',
  'cuttshort',
  'wellfound',
  'composio',
] as const;

export const TAKEOVER_STATUSES = [
  'waiting_for_human',
  'human_in_control',
  'completed',
  'cancelled',
  'failed',
] as const;

export const TAKEOVER_REASONS = [
  'login',
  'otp',
  'captcha',
  'mfa',
  'passkey',
  'google_approval',
  'consent_scope',
  'browser_blocked',
  'recovery',
  'payment',
  'manual_review',
] as const;

export const GOOGLE_ACCOUNT_SITE_KEY = 'google_account' as const;

export const GOOGLE_SESSION_POLICIES = ['keep_session', 'sign_out_after_login'] as const;

export const CREDENTIAL_AUTH_TYPES = [
  'password',
  'google_oauth',
  'manual_browser',
  'google_account',
] as const;

export const CREDENTIAL_LOGIN_OUTCOMES = [
  'login_successful',
  'invalid_credentials',
  'additional_verification_required',
  'google_oauth_required',
  'consent_blocked',
  'browser_blocked',
  'account_created',
  'credentials_missing',
  'domain_rejected',
  'login_failed',
] as const;

export const AGENT_MEMORY_KINDS = [
  'preference',
  'style_note',
  'outreach_learning',
  'task_episode',
  'company_note',
] as const;

export const SCHEDULED_TASK_KINDS = [
  'reminder',
  'briefing',
  'inbox_check',
  'follow_up',
  'custom',
] as const;

export const TRUST_PROFILES = ['guarded', 'balanced', 'full_auto_test'] as const;

export const PERMISSION_CAPABILITIES = [
  'discovery',
  'tailor',
  'apply_verified_ats',
  'send_application_inbox',
  'answer_screening',
] as const;

export const PERMISSION_DECISION_OUTCOMES = ['approved', 'skipped', 'edited', 'rejected'] as const;

export const PERMISSION_RULE_STATUSES = ['proposed', 'accepted', 'rejected', 'snoozed'] as const;

export const SKIP_REASON_TAGS = [
  'too_senior',
  'wrong_field',
  'wrong_location',
  'low_salary',
  'other',
] as const;

export const TRUST_ACTIONS = [
  'discovery',
  'memory_write',
  'tailor',
  'draft_email',
  'apply_verified_ats',
  'apply_unknown_portal',
  'send_application_inbox',
  'send_sensitive_contact',
  'calendar_write',
  'calendar_external_invite',
  'captcha_otp_login',
  'profile_fact_change',
  'settings_or_delete',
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
    id: 'unsloth',
    name: 'Unsloth Studio (local)',
    defaultBaseUrl: 'http://127.0.0.1:8888/v1',
    defaultModel: 'unsloth/Llama-3.2-3B-Instruct-GGUF',
    defaultEmbeddingModel: null,
    requiresApiKey: false,
    isLocal: true,
    suggestedRpmLimit: 120,
    suggestedDailyLimit: 5000,
    freeTierHint:
      'OpenAI-compatible inference at /v1/chat/completions (default port 8888). Paste your sk-unsloth-... token from Unsloth Studio Settings -> API if enabled.',
    privacyNotice: 'Local-only inference: prompts and resumes never leave your machine.',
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
