import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, Trash2 } from 'lucide-react';
import {
  CONTACT_TYPES,
  MAX_DAILY_OUTREACH_SEND_CAP,
  PROVIDER_PRESETS,
  type ContactType,
  type LlmNetworkConfig,
  type OutreachTone,
  type ProviderConfigInput,
  resolveMailPreferences,
} from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { ConfirmDialog } from '../components/ui/ConfirmDialog.js';
import { Input } from '../components/ui/Input.js';
import { Switch } from '../components/ui/Switch.js';
import { ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function SettingsPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [wipeOpen, setWipeOpen] = useState(false);
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false);
  const [linkedinConfirmOpen, setLinkedinConfirmOpen] = useState(false);
  const [naukriConfirmOpen, setNaukriConfirmOpen] = useState(false);
  const defaultPreset = PROVIDER_PRESETS.find((p) => p.id === 'groq') ?? PROVIDER_PRESETS[0]!;
  const [selectedPresetId, setSelectedPresetId] = useState(defaultPreset.id);
  const [modelInput, setModelInput] = useState(defaultPreset.defaultModel);
  const [priorityInput, setPriorityInput] = useState(defaultPreset.isLocal ? '1' : '0');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [editModel, setEditModel] = useState('');
  const [editBaseUrl, setEditBaseUrl] = useState('');
  const [editPriority, setEditPriority] = useState('0');
  const [editApiKey, setEditApiKey] = useState('');
  const [editModelsList, setEditModelsList] = useState<string[]>([]);
  const [testResults, setTestResults] = useState<
    Record<
      string,
      {
        ok: boolean;
        category?: string | null;
        statusCode?: number | null;
        latencyMs: number;
        message: string;
        fixHint?: string;
        stages?: Record<string, { ok: boolean; ms: number; detail: string }>;
      }
    >
  >({});
  const [proxyUrlInput, setProxyUrlInput] = useState('');
  const [noProxyInput, setNoProxyInput] = useState('');
  const [preferIpv4Input, setPreferIpv4Input] = useState(false);
  const [connectTimeoutInput, setConnectTimeoutInput] = useState('10000');
  const [totalTimeoutInput, setTotalTimeoutInput] = useState('60000');
  const [netInitialized, setNetInitialized] = useState(false);
  const [applyThresholdInput, setApplyThresholdInput] = useState('75');
  const [reviewThresholdInput, setReviewThresholdInput] = useState('55');
  const [borderlineBandInput, setBorderlineBandInput] = useState('8');
  const [dailyProactiveCapInput, setDailyProactiveCapInput] = useState('6');
  const [thresholdsInitialized, setThresholdsInitialized] = useState(false);
  const [rpmLimit, setRpmLimit] = useState(String(defaultPreset.suggestedRpmLimit));
  const [dailyLimit, setDailyLimit] = useState(String(defaultPreset.suggestedDailyLimit));
  const [tgToken, setTgToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [inkboxApiKey, setInkboxApiKey] = useState('');
  const [showInkboxKey, setShowInkboxKey] = useState(false);
  const [inkboxHandle, setInkboxHandle] = useState('');
  const [inkboxPhone, setInkboxPhone] = useState('');
  const [inkboxEmail, setInkboxEmail] = useState('');
  const [gmailUser, setGmailUser] = useState('');
  const [gmailAppPassword, setGmailAppPassword] = useState('');
  const [mailSendConfirmOpen, setMailSendConfirmOpen] = useState(false);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthRedirectUri, setOauthRedirectUri] = useState('http://127.0.0.1:4310/oauth/gmail');
  const [oauthCode, setOauthCode] = useState('');
  const [oauthUrl, setOauthUrl] = useState('');
  const [loginUrl, setLoginUrl] = useState('https://www.naukri.com');

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: apiClient.getProviders,
  });

  const usageQuery = useQuery({
    queryKey: ['providerUsage'],
    queryFn: () => apiClient.getProviderUsage(new Date().toISOString().slice(0, 10)),
  });

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  useEffect(() => {
    const p = prefsQuery.data?.preferences;
    if (p && !thresholdsInitialized) {
      setApplyThresholdInput(String(p.scoreThreshold ?? 75));
      setReviewThresholdInput(String(p.reviewThreshold ?? 55));
      setBorderlineBandInput(String(p.borderlineBand ?? 8));
      setDailyProactiveCapInput(String(p.dailyProactiveCap ?? 6));
      setThresholdsInitialized(true);
    }
  }, [prefsQuery.data, thresholdsInitialized]);

  const connectionsQuery = useQuery({
    queryKey: ['connections'],
    queryFn: apiClient.getConnections,
  });

  const linkTgMutation = useMutation({
    mutationFn: apiClient.linkTelegram,
    onSuccess: (res) => {
      setTgToken('');
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      pushToast({
        title: `Telegram linked (@${res.botUsername ?? 'bot'})`,
        description: 'Send /start to your bot in Telegram if Chat ID is not yet set.',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Telegram link failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const openLoginMutation = useMutation({
    mutationFn: (url: string) => apiClient.openBrowserLogin(url),
    onSuccess: (res) => {
      pushToast({
        title: 'Browser profile opened',
        description: `Complete one-time sign-in at ${res.url}. Sessions stay inside ~/.jobpilot/browser-profile/.`,
        variant: 'info',
      });
    },
  });

  const gmailMutation = useMutation({
    mutationFn: apiClient.testGmail,
    onSuccess: (res) => {
      if (res.ok) setGmailAppPassword('');
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      pushToast({
        title: res.ok ? 'Gmail connected' : 'Gmail connection failed',
        description: res.fixHint ?? res.message,
        variant: res.ok ? 'success' : 'danger',
      });
    },
  });

  const linkedinMutation = useMutation({
    mutationFn: apiClient.toggleLinkedIn,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      pushToast({
        title: res.enabled ? 'LinkedIn jobs-only module enabled' : 'LinkedIn module disabled',
        variant: res.enabled ? 'warning' : 'info',
      });
    },
  });

  const naukriMutation = useMutation({
    mutationFn: apiClient.toggleNaukri,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      pushToast({
        title: res.enabled ? 'Naukri browser module enabled' : 'Naukri module disabled',
        variant: res.enabled ? 'warning' : 'info',
      });
    },
  });

  const pluginMutation = useMutation({
    mutationFn: apiClient.configurePlugin,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      pushToast({
        title: `${res.plugin} ${res.enabled ? 'enabled' : 'disabled'}`,
        variant: 'info',
      });
    },
  });

  const setupInkboxMutation = useMutation({
    mutationFn: apiClient.setupInkboxIMessage,
    onSuccess: (res) => {
      setInkboxApiKey('');
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      pushToast({
        title: `iMessage ready (@${res.agentHandle})`,
        description: res.message,
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Inkbox setup failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const testInkboxMutation = useMutation({
    mutationFn: apiClient.testInkboxIMessage,
    onSuccess: () => {
      pushToast({
        title: 'Test iMessage sent',
        description: 'Check Apple Messages on your phone/Mac.',
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Test iMessage failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const saveProviderMutation = useMutation({
    mutationFn: (input: ProviderConfigInput) => apiClient.saveProvider(input),
    onSuccess: () => {
      setApiKeyInput('');
      setEditApiKey('');
      setEditingProviderId(null);
      void queryClient.invalidateQueries({ queryKey: ['providers'] });
      pushToast({ title: 'Provider saved', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Failed to save provider',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'danger',
      });
    },
  });

  const testProviderMutation = useMutation({
    mutationFn: (id: string) => apiClient.testProvider(id),
    onSuccess: (res) => {
      setTestResults((prev) => ({ ...prev, [res.providerId]: res }));
      void queryClient.invalidateQueries({ queryKey: ['providers'] });
      pushToast({
        title: res.ok
          ? `Connected (${res.latencyMs}ms)`
          : `Connection failed (${res.category ?? 'error'}${res.statusCode ? ` HTTP ${res.statusCode}` : ''})`,
        description: res.fixHint ?? res.message,
        variant: res.ok ? 'success' : 'danger',
      });
    },
  });

  const saveNetworkMutation = useMutation({
    mutationFn: (cfg: LlmNetworkConfig) => apiClient.saveLlmNetworkConfig(cfg),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['providers'] });
      pushToast({ title: 'LLM network & proxy settings saved', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Invalid network setting',
        description: err instanceof Error ? err.message : 'Check URL and timeout bounds.',
        variant: 'danger',
      });
    },
  });

  const listModelsMutation = useMutation({
    mutationFn: ({ id }: { id: string; target: 'inline' | 'preset' }) =>
      apiClient.listProviderModels(id),
    onSuccess: (res, vars) => {
      if (res.ok && res.models.length > 0) {
        if (vars.target === 'inline') {
          setEditModelsList(res.models);
          if (!res.models.includes(editModel.trim())) {
            setEditModel(res.models[0]!);
          }
        } else {
          setAvailableModels(res.models);
          if (!res.models.includes(modelInput.trim())) {
            setModelInput(res.models[0]!);
          }
        }
        pushToast({
          title: `Found ${res.models.length} models`,
          description: 'Click any model chip, then click Save.',
          variant: 'success',
        });
      } else {
        if (vars.target === 'inline') {
          setEditModelsList([]);
        } else {
          setAvailableModels([]);
        }
        pushToast({
          title: 'No chat models returned',
          description:
            res.message ?? 'Verify API key or check model permissions in provider console.',
          variant: 'warning',
        });
      }
    },
  });

  const savePrefsMutation = useMutation({
    mutationFn: apiClient.savePreferences,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      pushToast({ title: 'Preferences updated', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Failed to update preferences',
        description: err instanceof Error ? err.message : 'Check settings and try again.',
        variant: 'danger',
      });
    },
  });

  const wipeMutation = useMutation({
    mutationFn: apiClient.wipeData,
    onSuccess: (res) => {
      pushToast({
        title: 'All data wiped',
        description: res.newPasscode ? `New passcode: ${res.newPasscode}` : undefined,
        variant: 'warning',
      });
      void queryClient.invalidateQueries();
    },
  });

  if (providersQuery.isLoading || prefsQuery.isLoading) {
    return <Skeleton className="h-64" />;
  }

  if (providersQuery.isError) {
    return (
      <ErrorState
        message={providersQuery.error.message}
        onRetry={() => void providersQuery.refetch()}
      />
    );
  }

  const providers = providersQuery.data?.providers ?? [];
  const healthMap = providersQuery.data?.health ?? {};
  const usageList = usageQuery.data?.usage ?? [];
  const prefs = prefsQuery.data?.preferences;
  const preset = PROVIDER_PRESETS.find((p) => p.id === selectedPresetId) ?? PROVIDER_PRESETS[0]!;

  useEffect(() => {
    const net = providersQuery.data?.networkConfig;
    if (net && !netInitialized) {
      setProxyUrlInput(net.proxyUrl ?? '');
      setNoProxyInput(net.noProxy ?? '');
      setPreferIpv4Input(Boolean(net.preferIpv4));
      setConnectTimeoutInput(String(net.connectTimeoutMs ?? 10000));
      setTotalTimeoutInput(String(net.totalTimeoutMs ?? 60000));
      setNetInitialized(true);
    }
  }, [netInitialized, providersQuery.data]);

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-fg">Settings</h1>

      <Card
        title="LLM Providers & Failover"
        description="Requests try enabled providers in priority order, automatically failing over on 429/5xx/timeouts."
      >
        <div className="mb-4 rounded-sm border border-warning/30 bg-warning/10 p-3 text-xs text-fg">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div>
              <p className="font-semibold">Free-tier privacy notice</p>
              <p className="mt-0.5 text-fg-muted">
                Some cloud free-tier APIs (such as OpenRouter :free or Google AI Studio free tier)
                may log prompts for product improvement. Enable <strong>Local-Only Mode</strong>{' '}
                below to restrict all AI calls to Ollama on your own machine.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          {providers.map((p) => {
            const todayUsage = usageList.find((u) => u.providerId === p.id);
            const isEditing = editingProviderId === p.id;
            const h = healthMap[p.id];
            const diag = testResults[p.id];
            return (
              <div key={p.id} className="space-y-3 rounded-sm border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{p.name}</span>
                      <Badge variant={p.localOnly ? 'success' : 'info'}>
                        {p.localOnly ? 'Local' : 'Cloud'}
                      </Badge>
                      <Badge variant={p.enabled ? 'success' : 'neutral'}>
                        {p.enabled ? `Priority ${p.priority}` : 'Disabled'}
                      </Badge>
                      {h && h.status !== 'unknown' && (
                        <Badge
                          variant={
                            h.status === 'healthy'
                              ? 'success'
                              : h.status === 'misconfigured'
                                ? 'danger'
                                : 'warning'
                          }
                        >
                          {h.status}
                          {h.lastErrorCategory ? ` [${h.lastErrorCategory}]` : ''}
                        </Badge>
                      )}
                    </div>
                    <p className="font-mono text-xs text-fg-muted">
                      {p.model} · {p.baseUrl}
                    </p>
                    <p className="text-xs text-fg-muted">
                      Today: {todayUsage?.requests ?? 0}/{p.dailyLimit} reqs ·{' '}
                      {todayUsage?.tokens ?? 0} tokens · {todayUsage?.errors ?? 0} errors
                      {h?.cooldownUntil && Date.parse(h.cooldownUntil) > Date.now()
                        ? ` · Cooldown until ${new Date(h.cooldownUntil).toLocaleTimeString()}`
                        : ''}
                    </p>
                    {h?.lastFixHint && h.status !== 'healthy' && (
                      <p className="text-xs text-warning">
                        Last issue ({h.lastErrorCategory ?? 'error'}): {h.lastFixHint}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (isEditing) {
                          setEditingProviderId(null);
                          return;
                        }
                        setEditingProviderId(p.id);
                        setEditModel(p.model);
                        setEditBaseUrl(p.baseUrl);
                        setEditPriority(String(p.priority));
                        setEditApiKey('');
                        setEditModelsList([]);
                      }}
                    >
                      {isEditing ? 'Close' : 'Edit'}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={testProviderMutation.isPending}
                      onClick={() => testProviderMutation.mutate(p.id)}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Test
                    </Button>
                    <Switch
                      checked={p.enabled}
                      onCheckedChange={(enabled) =>
                        saveProviderMutation.mutate({
                          id: p.id,
                          name: p.name,
                          baseUrl: p.baseUrl,
                          model: p.model,
                          embeddingModel: p.embeddingModel,
                          priority: p.priority,
                          enabled,
                          localOnly: p.localOnly,
                          rpmLimit: p.rpmLimit,
                          dailyLimit: p.dailyLimit,
                        })
                      }
                    />
                  </div>
                </div>

                {diag && (
                  <div
                    className={`rounded-sm border px-3 py-2 text-xs ${
                      diag.ok
                        ? 'border-success/40 bg-success/10 text-fg'
                        : 'border-danger/40 bg-danger/10 text-fg'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span>{diag.ok ? 'PASS' : `FAIL [${diag.category ?? 'unknown'}]`}</span>
                      {diag.statusCode && <span>HTTP {diag.statusCode}</span>}
                      <span>{diag.latencyMs}ms</span>
                    </div>
                    <p className="mt-0.5 text-fg-muted">{diag.message}</p>
                    {diag.fixHint && <p className="mt-0.5 font-medium">Fix: {diag.fixHint}</p>}
                    {diag.stages && (
                      <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                        {Object.entries(diag.stages).map(([k, st]) => (
                          <span
                            key={k}
                            className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono"
                          >
                            {k}: {st.ok ? 'OK' : 'FAIL'} ({st.ms}ms)
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {isEditing && (
                  <div className="space-y-3 border-t border-border pt-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <div className="flex items-end gap-2">
                          <div className="flex-1">
                            <Input
                              id={`edit-model-${p.id}`}
                              label={`Model ID (${p.name})`}
                              value={editModel}
                              onChange={(e) => setEditModel(e.target.value)}
                              placeholder={p.model}
                            />
                          </div>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            loading={listModelsMutation.isPending}
                            onClick={() =>
                              listModelsMutation.mutate({ id: p.id, target: 'inline' })
                            }
                          >
                            Fetch Models
                          </Button>
                        </div>
                      </div>
                      <Input
                        id={`edit-priority-${p.id}`}
                        label="Priority (0 = first)"
                        type="number"
                        min={0}
                        max={1000}
                        value={editPriority}
                        onChange={(e) => setEditPriority(e.target.value)}
                      />
                    </div>

                    {editModelsList.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {editModelsList.slice(0, 12).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setEditModel(m)}
                            className={`rounded-sm border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                              editModel === m
                                ? 'border-accent bg-accent/15 text-fg'
                                : 'border-border bg-surface text-fg-muted hover:text-fg'
                            }`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-end gap-3">
                      <div className="min-w-[240px] flex-1">
                        <Input
                          id={`edit-baseurl-${p.id}`}
                          label="Base URL (scheme & trailing slash validated)"
                          value={editBaseUrl}
                          onChange={(e) => setEditBaseUrl(e.target.value)}
                          placeholder={p.baseUrl}
                          hint={
                            p.id === 'gemini'
                              ? 'Must be https://generativelanguage.googleapis.com/v1beta/openai/'
                              : undefined
                          }
                        />
                      </div>
                      <div className="min-w-[220px] flex-1">
                        <Input
                          id={`edit-apikey-${p.id}`}
                          label="Replace API Key (optional)"
                          type="password"
                          value={editApiKey}
                          onChange={(e) => setEditApiKey(e.target.value)}
                          placeholder="Leave blank to keep existing key"
                        />
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        loading={saveProviderMutation.isPending}
                        onClick={() =>
                          saveProviderMutation.mutate({
                            id: p.id,
                            name: p.name,
                            baseUrl: editBaseUrl.trim() || p.baseUrl,
                            model: editModel.trim() || p.model,
                            embeddingModel: p.embeddingModel,
                            priority: Number.isFinite(Number(editPriority))
                              ? Number(editPriority)
                              : p.priority,
                            enabled: true,
                            localOnly: p.localOnly,
                            apiKey: editApiKey.trim() || undefined,
                            rpmLimit: p.rpmLimit,
                            dailyLimit: p.dailyLimit,
                          })
                        }
                      >
                        Save Changes
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditingProviderId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Add/Update provider form */}
        <form
          className="mt-5 grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            saveProviderMutation.mutate({
              id: preset.id,
              name: preset.name,
              baseUrl: preset.defaultBaseUrl,
              model: modelInput.trim() || preset.defaultModel,
              embeddingModel: preset.defaultEmbeddingModel,
              priority: Number.isFinite(Number(priorityInput)) ? Number(priorityInput) : 10,
              enabled: true,
              localOnly: preset.isLocal,
              apiKey: apiKeyInput || undefined,
              rpmLimit: Number(rpmLimit) || preset.suggestedRpmLimit,
              dailyLimit: Number(dailyLimit) || preset.suggestedDailyLimit,
            });
          }}
        >
          <div>
            <label htmlFor="preset-select" className="mb-1 block text-xs font-medium text-fg">
              Add / Update Provider Preset
            </label>
            <select
              id="preset-select"
              value={selectedPresetId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedPresetId(nextId);
                setAvailableModels([]);
                const next = PROVIDER_PRESETS.find((x) => x.id === nextId);
                if (next) {
                  setModelInput(next.defaultModel);
                  setPriorityInput(next.isLocal ? '1' : '0');
                  setRpmLimit(String(next.suggestedRpmLimit));
                  setDailyLimit(String(next.suggestedDailyLimit));
                }
              }}
              className="h-9 w-full rounded-sm border border-border bg-surface px-3 text-sm text-fg"
            >
              {PROVIDER_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.defaultModel})
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-fg-muted">{preset.privacyNotice}</p>
          </div>

          <Input
            label="API Key (stored AES-256-GCM encrypted)"
            type="password"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            placeholder={
              preset.requiresApiKey
                ? 'Paste API key (or leave blank to keep existing)...'
                : 'Optional for Ollama'
            }
            hint={preset.freeTierHint}
          />

          <div className="space-y-1.5">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Input
                  label="Model ID"
                  value={modelInput}
                  onChange={(e) => setModelInput(e.target.value)}
                  placeholder={preset.defaultModel}
                  hint="Editable if a provider changes or deprecates a model ID."
                />
              </div>
              {providers.some((p) => p.id === preset.id) && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mb-5"
                  loading={listModelsMutation.isPending}
                  onClick={() => listModelsMutation.mutate({ id: preset.id, target: 'preset' })}
                >
                  Fetch Models
                </Button>
              )}
            </div>
            {availableModels.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {availableModels.slice(0, 12).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModelInput(m)}
                    className={`rounded-sm border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      modelInput === m
                        ? 'border-accent bg-accent/15 text-fg'
                        : 'border-border bg-surface text-fg-muted hover:text-fg'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          <Input
            label="Priority (lower = tried first)"
            type="number"
            min={0}
            max={1000}
            value={priorityInput}
            onChange={(e) => setPriorityInput(e.target.value)}
            hint="0 runs before Ollama (Priority 1)."
          />

          <Input
            label="RPM Limit Hint (editable)"
            type="number"
            value={rpmLimit}
            onChange={(e) => setRpmLimit(e.target.value)}
          />
          <Input
            label="Daily Request Limit Hint (editable)"
            type="number"
            value={dailyLimit}
            onChange={(e) => setDailyLimit(e.target.value)}
          />

          <div className="sm:col-span-2">
            <Button type="submit" size="sm" loading={saveProviderMutation.isPending}>
              Save Provider Configuration
            </Button>
          </div>
        </form>

        {/* Proxy, IPv4 & Timeouts */}
        <form
          className="mt-5 grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            saveNetworkMutation.mutate({
              proxyUrl: proxyUrlInput.trim() || null,
              noProxy: noProxyInput.trim() || null,
              preferIpv4: preferIpv4Input,
              connectTimeoutMs: Math.max(1000, Number(connectTimeoutInput) || 10000),
              totalTimeoutMs: Math.max(2000, Number(totalTimeoutInput) || 60000),
            });
          }}
        >
          <div className="sm:col-span-2">
            <p className="text-sm font-medium">LLM Network, Proxy & DNS Options</p>
            <p className="text-xs text-fg-muted">
              Honors HTTP_PROXY/HTTPS_PROXY/NO_PROXY env vars automatically via undici. For custom
              enterprise CAs, set <code className="font-mono">NODE_EXTRA_CA_CERTS</code> in your
              environment (TLS certificate verification is always enforced).
            </p>
          </div>
          <Input
            label="Explicit Proxy URL (optional)"
            value={proxyUrlInput}
            onChange={(e) => setProxyUrlInput(e.target.value)}
            placeholder="http://127.0.0.1:8888"
          />
          <Input
            label="NO_PROXY hosts (comma separated)"
            value={noProxyInput}
            onChange={(e) => setNoProxyInput(e.target.value)}
            placeholder="localhost,127.0.0.1"
          />
          <Input
            label="Connect Timeout (ms)"
            type="number"
            min={1000}
            max={60000}
            value={connectTimeoutInput}
            onChange={(e) => setConnectTimeoutInput(e.target.value)}
          />
          <Input
            label="Total Request Timeout (ms)"
            type="number"
            min={2000}
            max={600000}
            value={totalTimeoutInput}
            onChange={(e) => setTotalTimeoutInput(e.target.value)}
          />
          <div className="flex items-center justify-between gap-4 sm:col-span-2">
            <div>
              <p className="text-sm font-medium">Prefer IPv4 DNS Ordering (ipv4first)</p>
              <p className="text-xs text-fg-muted">
                Recommended if IPv6 stalls or drops connections to Gemini / OpenAI APIs.
              </p>
            </div>
            <Switch checked={preferIpv4Input} onCheckedChange={setPreferIpv4Input} />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              loading={saveNetworkMutation.isPending}
            >
              Save Network Settings
            </Button>
          </div>
        </form>
      </Card>

      {prefs && (
        <Card
          title="Matching Thresholds & Outbound Policy"
          description="Only jobs at or above Apply Threshold enter the Approval Queue (e.g. score 68 stays in Review & Digest only when Apply Threshold is 75). Proactive iMessages send at most 1 digest per run within the daily cap."
        >
          <form
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              const apply = Math.max(0, Math.min(100, Number(applyThresholdInput) || 75));
              const review = Math.min(
                apply,
                Math.max(0, Math.min(100, Number(reviewThresholdInput) || 55)),
              );
              const band = Math.max(0, Math.min(25, Number(borderlineBandInput) || 8));
              const proactiveCap = Math.max(1, Math.min(24, Number(dailyProactiveCapInput) || 6));
              savePrefsMutation.mutate({
                ...prefs,
                scoreThreshold: apply,
                reviewThreshold: review,
                borderlineBand: band,
                dailyProactiveCap: proactiveCap,
              });
            }}
          >
            <Input
              label="Apply Threshold (0-100)"
              type="number"
              min="0"
              max="100"
              value={applyThresholdInput}
              onChange={(e) => setApplyThresholdInput(e.target.value)}
            />
            <Input
              label="Review Band Floor (0-100)"
              type="number"
              min="0"
              max="100"
              value={reviewThresholdInput}
              onChange={(e) => setReviewThresholdInput(e.target.value)}
            />
            <Input
              label="Borderline Band (+/-)"
              type="number"
              min="0"
              max="25"
              value={borderlineBandInput}
              onChange={(e) => setBorderlineBandInput(e.target.value)}
            />
            <Input
              label="Daily Proactive iMessage Cap (1-24)"
              type="number"
              min="1"
              max="24"
              value={dailyProactiveCapInput}
              onChange={(e) => setDailyProactiveCapInput(e.target.value)}
            />
            <div className="sm:col-span-2 lg:col-span-4 flex items-center justify-between gap-4">
              <p className="text-xs text-fg-muted">
                Active bands: &ge; {applyThresholdInput || '75'} = Approval Queue &amp; Top Picks ·{' '}
                {reviewThresholdInput || '55'}–
                {Math.max(0, (Number(applyThresholdInput) || 75) - 1)} = Review Digest only · &lt;{' '}
                {reviewThresholdInput || '55'} = Rejected.
              </p>
              <Button type="submit" size="sm" loading={savePrefsMutation.isPending}>
                Save Thresholds &amp; Cap
              </Button>
            </div>
          </form>
        </Card>
      )}

      {prefs && (
        <Card title="Safety & Privacy Controls">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium">Local-Only Mode (Ollama only)</p>
                <p className="text-xs text-fg-muted">
                  Blocks all cloud LLM providers so resumes and job descriptions stay on your
                  laptop.
                </p>
              </div>
              <Switch
                checked={prefs.localOnlyMode}
                onCheckedChange={(localOnlyMode) =>
                  savePrefsMutation.mutate({ ...prefs, localOnlyMode })
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
              <div>
                <p className="text-sm font-medium">Live Submission Mode</p>
                <p className="text-xs text-fg-muted">
                  When OFF (default), the applier fills forms and takes screenshots without
                  submitting.
                </p>
              </div>
              <Switch
                checked={prefs.liveMode}
                onCheckedChange={(checked) => {
                  if (checked) {
                    setLiveConfirmOpen(true);
                  } else {
                    savePrefsMutation.mutate({ ...prefs, liveMode: false });
                  }
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
              <div>
                <p className="text-sm font-medium">Pipeline Search Schedule</p>
                <p className="text-xs text-fg-muted">
                  How often jobpilot automatically searches all enabled sites and company career
                  pages (currently: <span className="font-mono">{prefs.scheduleCron}</span>).
                </p>
              </div>
              <select
                aria-label="Pipeline Search Schedule"
                value={prefs.scheduleCron}
                onChange={(e) =>
                  savePrefsMutation.mutate({ ...prefs, scheduleCron: e.target.value })
                }
                className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
              >
                <option value="interval:15m">Every 15 minutes</option>
                <option value="interval:30m">Every 30 minutes</option>
                <option value="interval:45m">Every 45 minutes</option>
                <option value="0 * * * *">Every 60 minutes (hourly)</option>
                <option value="0 */2 * * *">Every 2 hours</option>
                {![
                  'interval:15m',
                  'interval:30m',
                  'interval:45m',
                  '0 * * * *',
                  '0 */2 * * *',
                ].includes(prefs.scheduleCron) && (
                  <option value={prefs.scheduleCron}>Custom ({prefs.scheduleCron})</option>
                )}
              </select>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
              <div>
                <p className="text-sm font-medium">Slow Mode Pacing (2x delays)</p>
                <p className="text-xs text-fg-muted">
                  Doubles all human-like read pauses, scroll delays, and click think-time floors.
                </p>
              </div>
              <Switch
                checked={prefs.scraperSlowMode ?? false}
                onCheckedChange={(scraperSlowMode) =>
                  savePrefsMutation.mutate({ ...prefs, scraperSlowMode })
                }
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
              <div>
                <p className="text-sm font-medium">Scraper Active Hours Window (optional)</p>
                <p className="text-xs text-fg-muted">
                  Restrict browser scraping to local hours (0–24). Leave blank to allow anytime.
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <label className="flex items-center gap-1">
                  Start
                  <input
                    aria-label="Active hours start"
                    type="number"
                    min={0}
                    max={23}
                    placeholder="8"
                    value={prefs.scraperActiveHoursStart ?? ''}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      const start = val === '' ? null : Math.max(0, Math.min(23, Number(val)));
                      savePrefsMutation.mutate({ ...prefs, scraperActiveHoursStart: start });
                    }}
                    className="h-8 w-16 rounded-sm border border-border bg-surface px-2 text-sm text-fg"
                  />
                </label>
                <span>to</span>
                <label className="flex items-center gap-1">
                  End
                  <input
                    aria-label="Active hours end"
                    type="number"
                    min={1}
                    max={24}
                    placeholder="22"
                    value={prefs.scraperActiveHoursEnd ?? ''}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      const end = val === '' ? null : Math.max(1, Math.min(24, Number(val)));
                      savePrefsMutation.mutate({ ...prefs, scraperActiveHoursEnd: end });
                    }}
                    className="h-8 w-16 rounded-sm border border-border bg-surface px-2 text-sm text-fg"
                  />
                </label>
              </div>
            </div>
          </div>
        </Card>
      )}

      <Card
        title="Telegram Approval & Q&A Channel"
        description="Webhook-free long polling via grammy. Create a bot with @BotFather, paste its token, then send /start in Telegram. You'll receive Apply/Skip buttons, reply directly with missing form info/OTPs, and can send /status or /run."
      >
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <Badge variant={connectionsQuery.data?.telegram.hasToken ? 'success' : 'neutral'}>
            Token: {connectionsQuery.data?.telegram.hasToken ? 'Saved' : 'Not set'}
          </Badge>
          <Badge variant={connectionsQuery.data?.telegram.chatId ? 'success' : 'warning'}>
            Chat ID: {connectionsQuery.data?.telegram.chatId ?? 'Send /start to bot'}
          </Badge>
        </div>
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            linkTgMutation.mutate({
              botToken: tgToken,
              chatId: tgChatId || undefined,
            });
          }}
        >
          <Input
            label="Bot Token"
            type="password"
            value={tgToken}
            onChange={(e) => setTgToken(e.target.value)}
            placeholder="123456:ABC-DEF..."
          />
          <Input
            label="Chat ID (optional — auto-captured on /start)"
            value={tgChatId}
            onChange={(e) => setTgChatId(e.target.value)}
            placeholder="e.g. 987654321"
          />
          <div className="sm:col-span-2">
            <Button
              type="submit"
              size="sm"
              disabled={!tgToken.trim()}
              loading={linkTgMutation.isPending}
            >
              Verify & Link Telegram Bot
            </Button>
          </div>
        </form>
      </Card>

      <Card
        title="iMessage & Email Channel (Inkbox)"
        description="Two-way iMessage approvals (reply APPLY / SKIP) and missing-field answers from iPhone/Mac via Inkbox."
      >
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <Badge variant={connectionsQuery.data?.inkbox.configured ? 'success' : 'neutral'}>
            {connectionsQuery.data?.inkbox.configured ? 'Configured' : 'Not configured'}
          </Badge>
          {connectionsQuery.data?.inkbox.agentHandle && (
            <Badge variant="info">@{connectionsQuery.data.inkbox.agentHandle}</Badge>
          )}
          {connectionsQuery.data?.inkbox.running && <Badge variant="success">Polling active</Badge>}
          <div className="ml-auto flex items-center gap-2">
            <span className="text-fg-muted">Enabled</span>
            <Switch
              checked={connectionsQuery.data?.inkbox.enabled ?? false}
              onCheckedChange={(enabled) => pluginMutation.mutate({ plugin: 'inkbox', enabled })}
            />
          </div>
        </div>

        {connectionsQuery.data?.inkbox.connectCommand &&
          connectionsQuery.data?.inkbox.triageNumber && (
            <div className="mb-4 rounded-sm border border-accent/30 bg-accent/10 p-3 text-xs text-fg">
              <p className="font-semibold">Step to link your Apple Messages:</p>
              <p className="mt-1">
                From your iPhone or Mac Messages app, text{' '}
                <code className="rounded bg-surface px-1.5 py-0.5 font-mono font-semibold">
                  {connectionsQuery.data.inkbox.connectCommand}
                </code>{' '}
                to{' '}
                <code className="rounded bg-surface px-1.5 py-0.5 font-mono font-semibold">
                  {connectionsQuery.data.inkbox.triageNumber}
                </code>
                , then click <strong>Send Test iMessage</strong>.
              </p>
            </div>
          )}

        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setupInkboxMutation.mutate({
              apiKey: inkboxApiKey || undefined,
              agentHandle:
                inkboxHandle || connectionsQuery.data?.inkbox.agentHandle || 'jobpilot-agent',
              recipientPhone: inkboxPhone || connectionsQuery.data?.inkbox.recipientPhone || '',
              recipientEmail:
                inkboxEmail || connectionsQuery.data?.inkbox.recipientEmail || undefined,
            });
          }}
        >
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Input
                id="inkbox-api-key"
                name="inkbox_api_key"
                autoComplete="new-password"
                label="Inkbox API Key (AES-256-GCM encrypted)"
                type={showInkboxKey ? 'text' : 'password'}
                value={inkboxApiKey}
                onChange={(e) => setInkboxApiKey(e.target.value)}
                placeholder={
                  connectionsQuery.data?.inkbox.hasApiKey
                    ? 'Saved (leave blank to keep existing)'
                    : 'ApiKey_...'
                }
                hint="Use the full key (ApiKey_<id>.<secret>), not just the Key ID."
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mb-5"
              onClick={() => setShowInkboxKey((v) => !v)}
            >
              {showInkboxKey ? 'Hide' : 'Show'}
            </Button>
          </div>
          <Input
            label="Unique Agent Handle (no @)"
            value={inkboxHandle}
            onChange={(e) => setInkboxHandle(e.target.value)}
            placeholder={connectionsQuery.data?.inkbox.agentHandle ?? 'e.g. my-jobpilot-agent'}
            hint="Globally unique on Inkbox; auto-creates with iMessage enabled."
          />
          <Input
            label="Your iPhone / Apple Messages Number (E.164)"
            value={inkboxPhone}
            onChange={(e) => setInkboxPhone(e.target.value)}
            placeholder={connectionsQuery.data?.inkbox.recipientPhone ?? '+919876543210'}
            hint="Include country code (+91, +1, etc.)."
          />
          <Input
            label="Fallback Notification Email (optional)"
            type="email"
            value={inkboxEmail}
            onChange={(e) => setInkboxEmail(e.target.value)}
            placeholder={connectionsQuery.data?.inkbox.recipientEmail ?? 'you@example.com'}
          />
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button
              type="submit"
              size="sm"
              loading={setupInkboxMutation.isPending}
              disabled={
                !(inkboxPhone || connectionsQuery.data?.inkbox.recipientPhone) ||
                !(inkboxApiKey || connectionsQuery.data?.inkbox.hasApiKey)
              }
            >
              Provision & Save iMessage
            </Button>
            {connectionsQuery.data?.inkbox.configured &&
              connectionsQuery.data?.inkbox.recipientPhone && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={testInkboxMutation.isPending}
                  onClick={() => testInkboxMutation.mutate()}
                >
                  Send Test iMessage
                </Button>
              )}
          </div>
        </form>
      </Card>

      <Card
        title="Gmail Integration (Job Alerts, Reply Tracking, Drafts & Sending)"
        description="Supports Google App Password (IMAP + SMTP TLS) or Gmail API OAuth2. Sending is strictly opt-in and always requires explicit per-email approval."
      >
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <Badge variant={connectionsQuery.data?.gmail.configured ? 'success' : 'neutral'}>
            {connectionsQuery.data?.gmail.configured
              ? `Connected (${connectionsQuery.data.gmail.user} · ${connectionsQuery.data.gmail.mode ?? 'app_password'})`
              : 'Not connected'}
          </Badge>
          {(connectionsQuery.data?.gmail.scopes?.length ?? 0) > 0 && (
            <span className="text-fg-muted">
              Scopes: {connectionsQuery.data!.gmail.scopes!.join(', ')}
            </span>
          )}
        </div>
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            gmailMutation.mutate({
              user: gmailUser || undefined,
              appPassword: gmailAppPassword || undefined,
            });
          }}
        >
          <Input
            label="Gmail Address"
            type="email"
            value={gmailUser}
            onChange={(e) => setGmailUser(e.target.value)}
            placeholder="you@gmail.com"
          />
          <Input
            label="16-Character App Password"
            type="password"
            value={gmailAppPassword}
            onChange={(e) => setGmailAppPassword(e.target.value)}
            placeholder="xxxx xxxx xxxx xxxx"
          />
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" size="sm" loading={gmailMutation.isPending}>
              Test & Save App Password
            </Button>
            {connectionsQuery.data?.gmail.configured && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={gmailMutation.isPending}
                onClick={() => gmailMutation.mutate({})}
              >
                Test Existing Connection
              </Button>
            )}
          </div>
        </form>

        <details className="mt-4 border-t border-border pt-3 text-xs">
          <summary className="cursor-pointer font-medium text-fg-muted hover:text-fg">
            Optional: Connect via Gmail API OAuth2
          </summary>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Input
              label="OAuth Client ID"
              value={oauthClientId}
              onChange={(e) => setOauthClientId(e.target.value)}
              placeholder="12345.apps.googleusercontent.com"
            />
            <Input
              label="OAuth Client Secret"
              type="password"
              value={oauthClientSecret}
              onChange={(e) => setOauthClientSecret(e.target.value)}
            />
            <Input
              label="Redirect URI"
              value={oauthRedirectUri}
              onChange={(e) => setOauthRedirectUri(e.target.value)}
            />
            <div className="flex flex-wrap items-end gap-2 sm:col-span-3">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!oauthClientId.trim() || !oauthClientSecret.trim()}
                onClick={async () => {
                  const res = await apiClient.getGmailOAuthUrl({
                    clientId: oauthClientId.trim(),
                    clientSecret: oauthClientSecret.trim(),
                    redirectUri: oauthRedirectUri.trim(),
                  });
                  setOauthUrl(res.url);
                }}
              >
                Generate Consent URL
              </Button>
              {oauthUrl && (
                <a
                  href={oauthUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-accent underline"
                >
                  Open Google Consent Page
                </a>
              )}
            </div>
            <div className="flex items-end gap-2 sm:col-span-3">
              <div className="flex-1">
                <Input
                  label="Authorization Code"
                  value={oauthCode}
                  onChange={(e) => setOauthCode(e.target.value)}
                  placeholder="Paste code from redirect URL..."
                />
              </div>
              <Button
                type="button"
                size="sm"
                disabled={!oauthCode.trim()}
                onClick={async () => {
                  const res = await apiClient.completeGmailOAuth({
                    code: oauthCode.trim(),
                    clientId: oauthClientId.trim(),
                    clientSecret: oauthClientSecret.trim(),
                    redirectUri: oauthRedirectUri.trim(),
                  });
                  setOauthCode('');
                  void queryClient.invalidateQueries({ queryKey: ['connections'] });
                  pushToast({ title: `Gmail OAuth2 connected (${res.user})`, variant: 'success' });
                }}
              >
                Complete OAuth2
              </Button>
            </div>
          </div>
        </details>
      </Card>

      {prefs &&
        (() => {
          const mailPrefs = resolveMailPreferences(prefs);
          return (
            <Card
              title="Mail Writing & Outreach Guardrails"
              description="Controls draft vs send mode, daily send cap, per-domain cooldown, active hours, tone, signature, and eligible contact types."
            >
              <div className="space-y-4 text-xs">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">Direct Gmail Sending Mode (Opt-In)</p>
                    <p className="text-xs text-fg-muted">
                      When OFF (default), jobpilot only saves Gmail drafts. When ON, explicitly
                      approved emails can be sent from your Gmail account.
                    </p>
                  </div>
                  <Switch
                    checked={mailPrefs.mailSendMode === 'send'}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setMailSendConfirmOpen(true);
                      } else {
                        savePrefsMutation.mutate({ ...prefs, mailSendMode: 'draft' });
                      }
                    }}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-3">
                  <Input
                    label={`Daily Send Cap (max ${MAX_DAILY_OUTREACH_SEND_CAP})`}
                    type="number"
                    min={0}
                    max={MAX_DAILY_OUTREACH_SEND_CAP}
                    value={String(mailPrefs.dailyOutreachCap)}
                    onChange={(e) =>
                      savePrefsMutation.mutate({
                        ...prefs,
                        dailyOutreachCap: Math.max(
                          0,
                          Math.min(MAX_DAILY_OUTREACH_SEND_CAP, Number(e.target.value) || 0),
                        ),
                      })
                    }
                  />
                  <Input
                    label="Per-Domain Interval (days)"
                    type="number"
                    min={0}
                    max={90}
                    value={String(mailPrefs.mailDomainCooldownDays)}
                    onChange={(e) =>
                      savePrefsMutation.mutate({
                        ...prefs,
                        mailDomainCooldownDays: Math.max(
                          0,
                          Math.min(90, Number(e.target.value) || 0),
                        ),
                      })
                    }
                  />
                  <div>
                    <label className="mb-1 block text-xs font-medium text-fg">
                      Default Email Tone
                    </label>
                    <select
                      aria-label="Default email tone"
                      value={mailPrefs.mailTone}
                      onChange={(e) =>
                        savePrefsMutation.mutate({
                          ...prefs,
                          mailTone: e.target.value as OutreachTone,
                        })
                      }
                      className="h-9 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg"
                    >
                      <option value="concise">Concise</option>
                      <option value="formal">Formal</option>
                      <option value="friendly">Friendly</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
                  <div>
                    <p className="text-sm font-medium">Mail Active Sending Window (optional)</p>
                    <p className="text-xs text-fg-muted">
                      Restrict outgoing email sends to local hours (0–24). Leave blank to allow
                      anytime.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      aria-label="Mail active hours start"
                      type="number"
                      min={0}
                      max={23}
                      placeholder="9"
                      value={mailPrefs.mailActiveHoursStart ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        savePrefsMutation.mutate({
                          ...prefs,
                          mailActiveHoursStart:
                            val === '' ? null : Math.max(0, Math.min(23, Number(val))),
                        });
                      }}
                      className="h-8 w-16 rounded-sm border border-border bg-surface px-2 text-sm text-fg"
                    />
                    <span>to</span>
                    <input
                      aria-label="Mail active hours end"
                      type="number"
                      min={1}
                      max={24}
                      placeholder="18"
                      value={mailPrefs.mailActiveHoursEnd ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        savePrefsMutation.mutate({
                          ...prefs,
                          mailActiveHoursEnd:
                            val === '' ? null : Math.max(1, Math.min(24, Number(val))),
                        });
                      }}
                      className="h-8 w-16 rounded-sm border border-border bg-surface px-2 text-sm text-fg"
                    />
                  </div>
                </div>

                <div className="space-y-2 border-t border-border pt-4">
                  <p className="text-sm font-medium">Default Eligible Contact Types</p>
                  <div className="flex flex-wrap gap-3">
                    {CONTACT_TYPES.map((ct) => {
                      const checked = mailPrefs.mailEligibleContactTypes.includes(ct);
                      return (
                        <label key={ct} className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? Array.from(new Set([...mailPrefs.mailEligibleContactTypes, ct]))
                                : mailPrefs.mailEligibleContactTypes.filter((x) => x !== ct);
                              if (next.length > 0) {
                                savePrefsMutation.mutate({
                                  ...prefs,
                                  mailEligibleContactTypes: next as ContactType[],
                                });
                              }
                            }}
                          />
                          <span>{ct}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-2">
                  <Input
                    label="Custom Email Signature (optional)"
                    value={mailPrefs.mailSignature}
                    onChange={(e) =>
                      savePrefsMutation.mutate({ ...prefs, mailSignature: e.target.value })
                    }
                    placeholder="Leave blank to auto-build from Profile"
                  />
                  <div className="flex flex-wrap items-center gap-4 pt-4">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={mailPrefs.mailIncludePhone}
                        onChange={(e) =>
                          savePrefsMutation.mutate({ ...prefs, mailIncludePhone: e.target.checked })
                        }
                      />
                      <span>Include phone in signature</span>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={mailPrefs.mailIncludeLinkedIn}
                        onChange={(e) =>
                          savePrefsMutation.mutate({
                            ...prefs,
                            mailIncludeLinkedIn: e.target.checked,
                          })
                        }
                      />
                      <span>Include LinkedIn in signature</span>
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
                  <div className="flex items-center gap-3">
                    <Switch
                      checked={mailPrefs.mailFollowUpEnabled}
                      onCheckedChange={(mailFollowUpEnabled) =>
                        savePrefsMutation.mutate({ ...prefs, mailFollowUpEnabled })
                      }
                    />
                    <div>
                      <p className="text-sm font-medium">Single Polite Follow-Up Draft</p>
                      <p className="text-xs text-fg-muted">
                        Drafts at most 1 follow-up if no reply arrives (never auto-sent).
                      </p>
                    </div>
                  </div>
                  <Input
                    label="Wait Days"
                    type="number"
                    min={1}
                    max={30}
                    value={String(mailPrefs.mailFollowUpWaitDays)}
                    onChange={(e) =>
                      savePrefsMutation.mutate({
                        ...prefs,
                        mailFollowUpWaitDays: Math.max(
                          1,
                          Math.min(30, Number(e.target.value) || 7),
                        ),
                      })
                    }
                  />
                </div>
              </div>
            </Card>
          );
        })()}

      <Card
        title="Persistent Browser Profile (Manual One-Time Logins)"
        description="Log in once in jobpilot's dedicated Chromium profile (~/.jobpilot/browser-profile). Passwords are never stored or shared with the LLM."
      >
        <div className="mb-3 flex flex-wrap gap-1.5">
          {[
            { label: 'Naukri', url: 'https://www.naukri.com/nlogin/login' },
            { label: 'Cutshort', url: 'https://cutshort.io/login' },
            { label: 'Instahyre', url: 'https://www.instahyre.com/login/' },
            { label: 'Wellfound', url: 'https://wellfound.com/login' },
            { label: 'LinkedIn', url: 'https://www.linkedin.com/login' },
            { label: 'Google / Gmail', url: 'https://accounts.google.com/' },
          ].map((site) => (
            <Button
              key={site.label}
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setLoginUrl(site.url);
                openLoginMutation.mutate(site.url);
              }}
            >
              Login: {site.label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[260px] flex-1">
            <Input
              label="Site Login URL"
              value={loginUrl}
              onChange={(e) => setLoginUrl(e.target.value)}
            />
          </div>
          <Button
            variant="secondary"
            size="md"
            loading={openLoginMutation.isPending}
            onClick={() => openLoginMutation.mutate(loginUrl)}
          >
            Open Browser for Login
          </Button>
        </div>
      </Card>

      <Card
        title="Optional Sources & Plugins (Off by Default)"
        description="These integrations require no keys unless enabled."
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">LinkedIn Jobs-Only Module</p>
              <p className="text-xs text-fg-muted">
                Restricted strictly to /jobs/* first page with tight caps and delays. Use at your
                own risk per site Terms of Service.
              </p>
            </div>
            <Switch
              checked={connectionsQuery.data?.linkedin.enabled ?? false}
              onCheckedChange={(checked) => {
                if (checked) {
                  setLinkedinConfirmOpen(true);
                } else {
                  linkedinMutation.mutate(false);
                }
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
            <div>
              <p className="text-sm font-medium">Naukri Module</p>
              <p className="text-xs text-fg-muted">
                Opt-in browser search collection for Naukri with daily caps and polite pacing. Use
                at your own risk per Naukri Terms of Service.
              </p>
            </div>
            <Switch
              checked={connectionsQuery.data?.naukri.enabled ?? false}
              onCheckedChange={(checked) => {
                if (checked) {
                  setNaukriConfirmOpen(true);
                } else {
                  naukriMutation.mutate(false);
                }
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
            <div>
              <p className="text-sm font-medium">Composio Logging Plugin</p>
              <p className="text-xs text-fg-muted">
                Optional Sheets/Notion application logging via @composio/core (set COMPOSIO_API_KEY
                in .env).
              </p>
            </div>
            <Switch
              checked={connectionsQuery.data?.composio.enabled ?? false}
              onCheckedChange={(enabled) => pluginMutation.mutate({ plugin: 'composio', enabled })}
            />
          </div>
        </div>
      </Card>

      <Card title="Data Portability & Reset">
        <div className="flex flex-wrap gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={async () => {
              const data = await apiClient.exportData();
              const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `jobpilot-export-${new Date().toISOString().slice(0, 10)}.json`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON Backup
          </Button>
          <Button variant="danger" size="sm" onClick={() => setWipeOpen(true)}>
            <Trash2 className="h-3.5 w-3.5" />
            Wipe All Local Data
          </Button>
        </div>
      </Card>

      <ConfirmDialog
        open={liveConfirmOpen}
        onOpenChange={setLiveConfirmOpen}
        title="Enable Live Application Submissions?"
        description="In Live Mode, approved jobs will submit real ATS applications instead of stopping at dry-run screenshots. You are responsible for reviewing tailored resumes and complying with each site's terms."
        confirmLabel="Enable Live Mode"
        onConfirm={() => {
          if (prefs) {
            savePrefsMutation.mutate({ ...prefs, liveMode: true });
          }
        }}
      />

      <ConfirmDialog
        open={linkedinConfirmOpen}
        onOpenChange={setLinkedinConfirmOpen}
        title="Enable Optional LinkedIn Jobs-Only Module?"
        description="Automated access to LinkedIn may violate LinkedIn's User Agreement and carries account-restriction risk. jobpilot restricts this module to /jobs/* discovery with tight caps and pacing floors. Enable only if you accept this responsibility."
        confirmLabel="Enable at My Own Risk"
        onConfirm={() => linkedinMutation.mutate(true)}
      />

      <ConfirmDialog
        open={naukriConfirmOpen}
        onOpenChange={setNaukriConfirmOpen}
        title="Enable Optional Naukri Jobs Module?"
        description="Automated access to Naukri may violate Naukri's Terms of Service and carries account-restriction risk. jobpilot restricts this module to job search/detail pages with daily caps and polite pacing. Enable only if you accept this responsibility."
        confirmLabel="Enable at My Own Risk"
        onConfirm={() => naukriMutation.mutate(true)}
      />

      <ConfirmDialog
        open={mailSendConfirmOpen}
        onOpenChange={setMailSendConfirmOpen}
        title="Enable Direct Gmail Sending?"
        description="When enabled, emails that you explicitly approve (and whose content has not changed since approval) can be sent from your Gmail account within daily caps and domain cooldowns."
        confirmLabel="Enable Send Mode"
        onConfirm={() => {
          if (prefs) {
            savePrefsMutation.mutate({ ...prefs, mailSendMode: 'send' });
          }
        }}
      />

      <ConfirmDialog
        open={wipeOpen}
        onOpenChange={setWipeOpen}
        title="Wipe all jobpilot data?"
        description="This permanently deletes all jobs, tailored documents, profile facts, audit logs, and provider configs from your local database."
        confirmLabel="Wipe Everything"
        onConfirm={() => wipeMutation.mutate()}
      />
    </div>
  );
}
