import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, Trash2 } from 'lucide-react';
import { PROVIDER_PRESETS, type ProviderConfigInput } from '@jobpilot/shared';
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
  const defaultPreset = PROVIDER_PRESETS.find((p) => p.id === 'groq') ?? PROVIDER_PRESETS[0]!;
  const [selectedPresetId, setSelectedPresetId] = useState(defaultPreset.id);
  const [modelInput, setModelInput] = useState(defaultPreset.defaultModel);
  const [priorityInput, setPriorityInput] = useState(defaultPreset.isLocal ? '1' : '0');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [editModel, setEditModel] = useState('');
  const [editPriority, setEditPriority] = useState('0');
  const [editApiKey, setEditApiKey] = useState('');
  const [editModelsList, setEditModelsList] = useState<string[]>([]);
  const [rpmLimit, setRpmLimit] = useState(String(defaultPreset.suggestedRpmLimit));
  const [dailyLimit, setDailyLimit] = useState(String(defaultPreset.suggestedDailyLimit));
  const [tgToken, setTgToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [gmailUser, setGmailUser] = useState('');
  const [gmailAppPassword, setGmailAppPassword] = useState('');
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
      pushToast({
        title: res.ok ? `Connected (${res.latencyMs}ms)` : 'Connection failed',
        description: res.fixHint ?? res.message,
        variant: res.ok ? 'success' : 'danger',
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
  const usageList = usageQuery.data?.usage ?? [];
  const prefs = prefsQuery.data?.preferences;
  const preset = PROVIDER_PRESETS.find((p) => p.id === selectedPresetId) ?? PROVIDER_PRESETS[0]!;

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
            return (
              <div key={p.id} className="space-y-3 rounded-sm border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{p.name}</span>
                      <Badge variant={p.localOnly ? 'success' : 'info'}>
                        {p.localOnly ? 'Local' : 'Cloud'}
                      </Badge>
                      <Badge variant={p.enabled ? 'success' : 'neutral'}>
                        {p.enabled ? `Priority ${p.priority}` : 'Disabled'}
                      </Badge>
                    </div>
                    <p className="font-mono text-xs text-fg-muted">
                      {p.model} · {p.baseUrl}
                    </p>
                    <p className="text-xs text-fg-muted">
                      Today: {todayUsage?.requests ?? 0}/{p.dailyLimit} reqs ·{' '}
                      {todayUsage?.tokens ?? 0} tokens · {todayUsage?.errors ?? 0} errors
                    </p>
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
                            baseUrl: p.baseUrl,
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
      </Card>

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
          </div>
        </Card>
      )}

      <Card
        title="Telegram Approval Channel"
        description="Webhook-free long polling via grammy. Create a bot with @BotFather, paste its token, then send /start to the bot."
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
        title="Gmail Integration (Job Alerts, Reply Tracking & Drafts)"
        description="Uses IMAP with a Google App Password (encrypted at rest). Drafts are never auto-sent."
      >
        <div className="mb-3 flex items-center gap-2 text-xs">
          <Badge variant={connectionsQuery.data?.gmail.configured ? 'success' : 'neutral'}>
            {connectionsQuery.data?.gmail.configured
              ? `Connected (${connectionsQuery.data.gmail.user})`
              : 'Not connected'}
          </Badge>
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
          <div className="sm:col-span-2">
            <Button type="submit" size="sm" loading={gmailMutation.isPending}>
              Test & Save Gmail Connection
            </Button>
          </div>
        </form>
      </Card>

      <Card
        title="Persistent Browser Profile (Manual One-Time Logins)"
        description="Log in once in jobpilot's dedicated Chromium profile (~/.jobpilot/browser-profile). Passwords are never stored or shared with the LLM."
      >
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
              <p className="text-sm font-medium">Inkbox Channel Plugin</p>
              <p className="text-xs text-fg-muted">
                Optional email / iMessage notifications via @inkbox/sdk (set INKBOX_API_KEY in
                .env).
              </p>
            </div>
            <Switch
              checked={connectionsQuery.data?.inkbox.enabled ?? false}
              onCheckedChange={(enabled) => pluginMutation.mutate({ plugin: 'inkbox', enabled })}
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
        description="Automated access to LinkedIn may violate LinkedIn's User Agreement and carries account-restriction risk. jobpilot restricts this module to /jobs/* first-page discovery with tight caps. Enable only if you accept this responsibility."
        confirmLabel="Enable at My Own Risk"
        onConfirm={() => linkedinMutation.mutate(true)}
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
