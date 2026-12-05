import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { FACT_KINDS, type FactKind } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input, Textarea } from '../components/ui/Input.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { useUiStore } from '../store/ui.js';

export function ProfilePage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const profileQuery = useQuery({ queryKey: ['profile'], queryFn: apiClient.getProfile });
  const prefsQuery = useQuery({ queryKey: ['preferences'], queryFn: apiClient.getPreferences });
  const factsQuery = useQuery({ queryKey: ['facts'], queryFn: () => apiClient.getFacts() });

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [github, setGithub] = useState('');
  const [linkedin, setLinkedin] = useState('');
  const [targetRoles, setTargetRoles] = useState('');
  const [locationsText, setLocationsText] = useState('');
  const [dealBreakers, setDealBreakers] = useState('');
  const [workAuth, setWorkAuth] = useState('');
  const [scoreThreshold, setScoreThreshold] = useState('70');
  const [dailyCap, setDailyCap] = useState('10');

  const [newFactKind, setNewFactKind] = useState<FactKind>('experience');
  const [newFactText, setNewFactText] = useState('');
  const [filterKind, setFilterKind] = useState<FactKind | 'all'>('all');

  useEffect(() => {
    const p = profileQuery.data?.profile;
    if (p) {
      setFullName(p.fullName);
      setEmail(p.email);
      setPhone(p.phone);
      setLocation(p.location);
      setGithub(p.links.github ?? '');
      setLinkedin(p.links.linkedin ?? '');
    }
  }, [profileQuery.data]);

  useEffect(() => {
    const prefs = prefsQuery.data?.preferences;
    if (prefs) {
      setTargetRoles(prefs.targetRoles.join(', '));
      setLocationsText(prefs.locations.join(', '));
      setDealBreakers(prefs.dealBreakers.join(', '));
      setWorkAuth(prefs.workAuthorization);
      setScoreThreshold(String(prefs.scoreThreshold));
      setDailyCap(String(prefs.dailyApplicationCap));
    }
  }, [prefsQuery.data]);

  const saveProfileMutation = useMutation({
    mutationFn: async () => {
      await apiClient.saveProfile({
        fullName: fullName.trim() || 'Jobpilot User',
        email: email.trim(),
        phone: phone.trim(),
        location: location.trim(),
        links: {
          github: github.trim() || undefined,
          linkedin: linkedin.trim() || undefined,
        },
      });
      const existing = prefsQuery.data?.preferences;
      if (existing) {
        await apiClient.savePreferences({
          ...existing,
          targetRoles: targetRoles
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          locations: locationsText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          dealBreakers: dealBreakers
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          workAuthorization: workAuth.trim(),
          scoreThreshold: Number(scoreThreshold) || 70,
          dailyApplicationCap: Number(dailyCap) || 10,
        });
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      void queryClient.invalidateQueries({ queryKey: ['setupStatus'] });
      pushToast({ title: 'Profile & preferences saved', variant: 'success' });
    },
  });

  const addFactMutation = useMutation({
    mutationFn: () =>
      apiClient.createFact({
        kind: newFactKind,
        text: newFactText.trim(),
        structured: {},
      }),
    onSuccess: () => {
      setNewFactText('');
      void queryClient.invalidateQueries({ queryKey: ['facts'] });
      pushToast({ title: 'Verified fact added', variant: 'success' });
    },
  });

  const deleteFactMutation = useMutation({
    mutationFn: apiClient.deleteFact,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['facts'] }),
  });

  if (profileQuery.isLoading || factsQuery.isLoading) return <Skeleton className="h-64" />;
  if (profileQuery.isError) {
    return (
      <ErrorState
        message={profileQuery.error.message}
        onRetry={() => void profileQuery.refetch()}
      />
    );
  }

  const facts = (factsQuery.data?.facts ?? []).filter((f) =>
    filterKind === 'all' ? true : f.kind === filterKind,
  );

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-fg">Profile & Verified Facts</h1>

      <Card title="Candidate Profile & Targeting">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input label="Full Name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
          <Input label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Input label="Location" value={location} onChange={(e) => setLocation(e.target.value)} />
          <Input label="GitHub URL" value={github} onChange={(e) => setGithub(e.target.value)} />
          <Input
            label="LinkedIn URL"
            value={linkedin}
            onChange={(e) => setLinkedin(e.target.value)}
          />
          <Input
            label="Target Roles (comma-separated)"
            value={targetRoles}
            onChange={(e) => setTargetRoles(e.target.value)}
            placeholder="AI Engineer, ML Engineer"
          />
          <Input
            label="Preferred Locations (comma-separated)"
            value={locationsText}
            onChange={(e) => setLocationsText(e.target.value)}
            placeholder="Remote, Bengaluru, San Francisco"
          />
          <Input
            label="Deal-breakers (comma-separated)"
            value={dealBreakers}
            onChange={(e) => setDealBreakers(e.target.value)}
            placeholder="Security clearance required, Unpaid"
          />
          <Input
            label="Work Authorization"
            value={workAuth}
            onChange={(e) => setWorkAuth(e.target.value)}
            placeholder="Authorized to work in US / India"
          />
          <Input
            label="Score Threshold (0-100)"
            type="number"
            value={scoreThreshold}
            onChange={(e) => setScoreThreshold(e.target.value)}
          />
          <Input
            label="Daily Application Cap"
            type="number"
            value={dailyCap}
            onChange={(e) => setDailyCap(e.target.value)}
          />
        </div>
        <div className="mt-4">
          <Button
            loading={saveProfileMutation.isPending}
            onClick={() => saveProfileMutation.mutate()}
          >
            Save Profile & Preferences
          </Button>
        </div>
      </Card>

      <Card
        title="Verified Facts Store (RAG Grounding Source)"
        description="Tailored resumes and cover letters may only cite facts listed here. Editing a fact marks previously generated documents stale."
      >
        <div className="mb-4 flex flex-col gap-3 rounded-sm border border-border bg-surface-muted/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="New fact kind"
              value={newFactKind}
              onChange={(e) => setNewFactKind(e.target.value as FactKind)}
              className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
            >
              {FACT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              disabled={!newFactText.trim()}
              loading={addFactMutation.isPending}
              onClick={() => addFactMutation.mutate()}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Verified Fact
            </Button>
          </div>
          <Textarea
            rows={2}
            placeholder="e.g. Reduced LLM inference p95 latency by 42% using vLLM tensor parallelism at Acme Corp (2024)."
            value={newFactText}
            onChange={(e) => setNewFactText(e.target.value)}
          />
        </div>

        <div className="mb-3 flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant={filterKind === 'all' ? 'primary' : 'secondary'}
            onClick={() => setFilterKind('all')}
          >
            All ({factsQuery.data?.facts.length ?? 0})
          </Button>
          {FACT_KINDS.map((k) => (
            <Button
              key={k}
              size="sm"
              variant={filterKind === k ? 'primary' : 'secondary'}
              onClick={() => setFilterKind(k)}
            >
              {k}
            </Button>
          ))}
        </div>

        {facts.length === 0 ? (
          <EmptyState
            title="No facts in this category"
            description="Upload a resume or add verified experience, project, or skill facts above."
          />
        ) : (
          <div className="space-y-2">
            {facts.map((f) => (
              <div
                key={f.id}
                className="flex items-start justify-between gap-3 rounded-sm border border-border p-3 text-sm"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge variant="info">{f.kind}</Badge>
                    <span className="font-mono text-[11px] text-fg-muted">{f.id.slice(0, 8)}</span>
                  </div>
                  <p className="text-fg">{f.text}</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Delete fact"
                  onClick={() => deleteFactMutation.mutate(f.id)}
                >
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
