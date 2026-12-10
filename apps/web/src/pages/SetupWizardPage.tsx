import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, RefreshCw } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { FileDropzone } from '../components/ui/FileDropzone.js';
import { Input } from '../components/ui/Input.js';
import { Stepper } from '../components/ui/Stepper.js';
import { Switch } from '../components/ui/Switch.js';
import { TagInput } from '../components/ui/TagInput.js';
import { useUiStore } from '../store/ui.js';

const WIZARD_ROLE_SUGGESTIONS = [
  'Full Stack Developer',
  'Software Engineer',
  'AI/ML Engineer',
  'DevOps Engineer',
  'Cloud Engineer',
  'Associate Product Manager',
] as const;

const WIZARD_CITY_SUGGESTIONS = [
  'Remote',
  'Bengaluru',
  'Hyderabad',
  'Pune',
  'Mumbai',
  'Delhi NCR',
  'San Francisco',
  'New York',
] as const;

const STEPS = [
  { id: 'provider', title: '1. AI Provider' },
  { id: 'resumes', title: '2. Upload Resumes' },
  { id: 'profile', title: '3. Profile & Preferences' },
  { id: 'safety', title: '4. Safety & Launch' },
] as const;

export function SetupWizardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const wizardStep = useUiStore((s) => s.wizardStep);
  const setWizardStep = useUiStore((s) => s.setWizardStep);
  const pushToast = useUiStore((s) => s.pushToast);

  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [roleTag, setRoleTag] = useState('AI Engineer');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [yearsOfExperience, setYearsOfExperience] = useState('');
  const [targetRoles, setTargetRoles] = useState<string[]>([
    'Full Stack Developer',
    'Software Engineer',
    'AI/ML Engineer',
  ]);
  const [locations, setLocations] = useState<string[]>(['Remote']);

  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: apiClient.getProviders });
  const resumesQuery = useQuery({ queryKey: ['resumes'], queryFn: apiClient.getResumes });
  const profileQuery = useQuery({ queryKey: ['profile'], queryFn: apiClient.getProfile });
  const prefsQuery = useQuery({ queryKey: ['preferences'], queryFn: apiClient.getPreferences });

  useEffect(() => {
    const p = profileQuery.data?.profile;
    if (p) {
      if (p.fullName) setFullName(p.fullName);
      if (p.email) setEmail(p.email);
    }
  }, [profileQuery.data]);

  useEffect(() => {
    const pref = prefsQuery.data?.preferences;
    if (pref) {
      if (pref.yearsOfExperience !== null && pref.yearsOfExperience !== undefined) {
        setYearsOfExperience(String(pref.yearsOfExperience));
      }
      if (pref.targetRoles.length > 0) setTargetRoles(pref.targetRoles);
      if (pref.locations.length > 0) setLocations(pref.locations);
    }
  }, [prefsQuery.data]);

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
        variant: res.ok ? 'success' : 'warning',
      });
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!resumeFile) throw new Error('Choose a PDF or DOCX file');
      const fd = new FormData();
      fd.append('file', resumeFile);
      fd.append('roleTag', roleTag);
      return apiClient.uploadResume(fd);
    },
    onSuccess: (res) => {
      setResumeFile(null);
      void queryClient.invalidateQueries({ queryKey: ['resumes'] });
      void queryClient.invalidateQueries({ queryKey: ['facts'] });
      pushToast({
        title: 'Resume uploaded',
        description: res.usedFallbackParser
          ? `Extracted ${res.factsExtracted} facts via heuristic fallback${res.parserError ? ` (${res.parserError})` : ''}.`
          : `Extracted ${res.factsExtracted} verified facts with AI.`,
        variant: res.usedFallbackParser ? 'warning' : 'success',
      });
    },
  });

  const reparseMutation = useMutation({
    mutationFn: apiClient.reparseResume,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['resumes'] });
      void queryClient.invalidateQueries({ queryKey: ['facts'] });
      pushToast({
        title: res.usedFallbackParser ? 'Reparsed with fallback' : 'Reparsed with AI',
        description: `Extracted ${res.factsExtracted} facts.${res.parserError ? ` (${res.parserError})` : ''}`,
        variant: res.usedFallbackParser ? 'warning' : 'success',
      });
    },
  });

  const saveProfileAndPrefs = useMutation({
    mutationFn: async () => {
      await apiClient.saveProfile({
        fullName: fullName.trim() || 'Jobpilot User',
        email: email.trim(),
        phone: '',
        location: locations[0] ?? 'Remote',
        links: {},
      });
      const parsedExp =
        yearsOfExperience.trim() === ''
          ? null
          : Math.max(0, Math.min(50, Number(yearsOfExperience)));
      const existing = prefsQuery.data?.preferences;
      if (existing) {
        await apiClient.savePreferences({
          ...existing,
          yearsOfExperience:
            parsedExp !== null && Number.isNaN(parsedExp) ? existing.yearsOfExperience : parsedExp,
          targetRoles,
          locations,
        });
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      setWizardStep(3);
    },
  });

  const completeMutation = useMutation({
    mutationFn: apiClient.completeSetup,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['setupStatus'] });
      pushToast({ title: 'Setup complete! Dry-run safety is active.', variant: 'success' });
      navigate('/');
    },
  });

  const providers = providersQuery.data?.providers ?? [];
  const resumes = resumesQuery.data?.resumes ?? [];
  const prefs = prefsQuery.data?.preferences;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-fg">Setup Wizard</h1>
        <p className="text-xs text-fg-muted">
          Configure your local AI provider, upload base resumes, and verify safety defaults.
        </p>
      </div>

      <Stepper steps={STEPS} currentIndex={wizardStep} onSelect={setWizardStep} />

      {wizardStep === 0 && (
        <Card
          title="Step 1: Test AI Provider"
          description="Ollama runs locally for free. You can also add cloud free-tier keys in Settings."
        >
          <div className="space-y-3">
            {providers.map((p) => {
              const diag = testResults[p.id];
              const h = providersQuery.data?.health?.[p.id];
              return (
                <div key={p.id} className="space-y-2 rounded-sm border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold">{p.name}</span>
                        <Badge variant={p.localOnly ? 'success' : 'info'}>{p.model}</Badge>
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
                            {h.lastErrorCategory ? ` (${h.lastErrorCategory})` : ''}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-fg-muted">{p.baseUrl}</p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={testProviderMutation.isPending}
                      onClick={() => testProviderMutation.mutate(p.id)}
                    >
                      Test Connection
                    </Button>
                  </div>
                  {diag && (
                    <div
                      className={`rounded-sm border px-2.5 py-2 text-xs ${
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
                </div>
              );
            })}
          </div>
          <div className="mt-4 flex justify-end">
            <Button onClick={() => setWizardStep(1)}>
              Next: Resumes
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </Card>
      )}

      {wizardStep === 1 && (
        <Card title="Step 2: Upload Role-Specific Resumes">
          <div className="space-y-4">
            <FileDropzone selectedFile={resumeFile} onFileSelected={setResumeFile} />
            <Input label="Role Tag" value={roleTag} onChange={(e) => setRoleTag(e.target.value)} />
            <div className="flex flex-wrap justify-between gap-2">
              <Button
                variant="secondary"
                disabled={!resumeFile}
                loading={uploadMutation.isPending}
                onClick={() => uploadMutation.mutate()}
              >
                Upload Resume ({resumes.length} stored)
              </Button>
              <Button onClick={() => setWizardStep(2)}>
                Next: Profile
                <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
            {resumes.length > 0 && (
              <div className="space-y-2 border-t border-border pt-3">
                {resumes.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border px-3 py-2 text-xs"
                  >
                    <span>
                      <strong>{r.filename}</strong> · {r.roleTag} · Skills:{' '}
                      {r.parsed?.skills.length ?? 0} · Exp: {r.parsed?.experiences.length ?? 0}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={reparseMutation.isPending}
                      onClick={() => reparseMutation.mutate(r.id)}
                    >
                      <RefreshCw className="h-3 w-3" />
                      Reparse with AI
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      {wizardStep === 2 && (
        <Card title="Step 3: Profile, Experience & Target Locations">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Full Name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ada Lovelace"
            />
            <Input
              label="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ada@example.com"
            />
            <Input
              label="Years of Experience"
              type="number"
              step="0.5"
              min="0"
              max="50"
              value={yearsOfExperience}
              onChange={(e) => setYearsOfExperience(e.target.value)}
              placeholder="e.g. 0 for Fresher, 1.5, 3"
            />
            <div className="sm:col-span-2">
              <TagInput
                id="wizard-target-roles"
                label="Target Roles"
                values={targetRoles}
                onChange={setTargetRoles}
                placeholder="Type a role and press Enter"
                suggestions={WIZARD_ROLE_SUGGESTIONS}
              />
            </div>
            <div className="sm:col-span-2">
              <TagInput
                id="wizard-locations"
                label="Preferred Cities / Locations"
                values={locations}
                onChange={setLocations}
                placeholder="Type a city (e.g. Bengaluru, Remote) and press Enter"
                suggestions={WIZARD_CITY_SUGGESTIONS}
              />
            </div>
          </div>
          <div className="mt-4 flex justify-end">
            <Button
              loading={saveProfileAndPrefs.isPending}
              onClick={() => saveProfileAndPrefs.mutate()}
            >
              Save & Continue
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </Card>
      )}

      {wizardStep === 3 && (
        <Card
          title="Step 4: Safety Defaults & Launch"
          description="Dry-run mode is enabled by default so jobpilot never submits an application without your explicit confirmation."
        >
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between rounded-sm border border-border p-3">
              <div>
                <p className="font-medium">Dry-Run Mode (Default Safe Mode)</p>
                <p className="text-xs text-fg-muted">
                  Fills forms and captures screenshots without clicking Submit.
                </p>
              </div>
              <Badge variant="info">{prefs?.liveMode ? 'Live' : 'Dry-Run Active'}</Badge>
            </div>
            {prefs && (
              <div className="flex items-center justify-between rounded-sm border border-border p-3">
                <div>
                  <p className="font-medium">Local-Only AI Mode</p>
                  <p className="text-xs text-fg-muted">
                    Restrict AI requests to local Ollama only.
                  </p>
                </div>
                <Switch
                  checked={prefs.localOnlyMode}
                  onCheckedChange={async (localOnlyMode) => {
                    await apiClient.savePreferences({ ...prefs, localOnlyMode });
                    void queryClient.invalidateQueries({ queryKey: ['preferences'] });
                  }}
                />
              </div>
            )}
          </div>
          <div className="mt-5 flex justify-end">
            <Button loading={completeMutation.isPending} onClick={() => completeMutation.mutate()}>
              <CheckCircle2 className="h-4 w-4" />
              Complete Setup
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
