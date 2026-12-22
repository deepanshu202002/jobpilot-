import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, ShieldCheck, Sparkles, Square, Trash2 } from 'lucide-react';
import type { PermissionCapability, TrustProfile } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input } from '../components/ui/Input.js';
import { Skeleton } from '../components/ui/States.js';
import { StatusChip } from '../components/ui/StatusChip.js';
import { Timeline } from '../components/ui/Timeline.js';
import { useUiStore } from '../store/ui.js';

const CAPABILITY_LABELS: Record<PermissionCapability, string> = {
  discovery: 'Job Discovery & Scoring',
  tailor: 'Resume & Cover Letter Tailoring',
  apply_verified_ats: 'Auto-Apply on Verified ATS Portals',
  send_application_inbox: 'Send Application Emails',
  answer_screening: 'Answer Screening Questions from Confirmed Facts',
};

export function PermissionsPage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const permQuery = useQuery({
    queryKey: ['permissions'],
    queryFn: apiClient.getPermissions,
  });

  const [mode, setMode] = useState<TrustProfile>('guarded');
  const [caps, setCaps] = useState<PermissionCapability[]>(['discovery', 'tailor']);
  const [sitesInput, setSitesInput] = useState('');
  const [dailyCap, setDailyCap] = useState('20');
  const [expiresHours, setExpiresHours] = useState('');

  useEffect(() => {
    const g = permQuery.data?.grant;
    if (!g) return;
    setMode(g.mode);
    setCaps(g.allowedCapabilities);
    setSitesInput(g.allowedSites.join(', '));
    setDailyCap(String(g.dailyApplicationCap));
  }, [permQuery.data]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['permissions'] });
    void queryClient.invalidateQueries({ queryKey: ['preferences'] });
    void queryClient.invalidateQueries({ queryKey: ['audit'] });
  };

  const downgradeMutation = useMutation({
    mutationFn: (paused: boolean) => apiClient.downgradePermissions({ paused }),
    onSuccess: (res) => {
      invalidateAll();
      pushToast({ title: 'Assistant mode updated', description: res.modeLabel, variant: 'info' });
    },
  });

  const updateMutation = useMutation({
    mutationFn: () => {
      const hoursNum = expiresHours.trim() ? Number(expiresHours) : null;
      const expiresAt =
        hoursNum && Number.isFinite(hoursNum) && hoursNum > 0
          ? new Date(Date.now() + hoursNum * 3_600_000).toISOString()
          : null;
      return apiClient.updatePermissions({
        mode,
        allowedCapabilities: caps.length > 0 ? caps : ['discovery', 'tailor'],
        allowedSites: sitesInput
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
        dailyApplicationCap: Math.max(1, Math.min(50, Number(dailyCap) || 20)),
        expiresAt,
        paused: false,
      });
    },
    onSuccess: (res) => {
      invalidateAll();
      setExpiresHours('');
      pushToast({ title: 'Permissions saved', description: res.modeLabel, variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Unable to update permissions',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'danger',
      });
    },
  });

  const ruleDecisionMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'accepted' | 'rejected' | 'snoozed' }) =>
      apiClient.decideAutomationRule(id, status),
    onSuccess: () => {
      invalidateAll();
      pushToast({ title: 'Automation rule updated', variant: 'success' });
    },
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (id: string) => apiClient.deleteAutomationRule(id),
    onSuccess: () => {
      invalidateAll();
      pushToast({ title: 'Rule removed', variant: 'info' });
    },
  });

  const revokeStandingMutation = useMutation({
    mutationFn: (id: string) => apiClient.revokeStandingInstruction(id),
    onSuccess: () => {
      invalidateAll();
      pushToast({ title: 'Standing instruction turned off', variant: 'info' });
    },
  });

  const editStandingMutation = useMutation({
    mutationFn: ({ id, minScore, dailyCap }: { id: string; minScore: number; dailyCap: number }) =>
      apiClient.editStandingInstruction(id, { minScore, dailyCap }),
    onSuccess: () => {
      invalidateAll();
      pushToast({ title: 'Standing instruction updated (bounded by hard caps)', variant: 'success' });
    },
  });

  if (permQuery.isLoading) {
    return <Skeleton className="h-48 w-full" />;
  }

  const data = permQuery.data;
  const effective = data?.effectiveGrant;
  const proposedRules = (data?.rules ?? []).filter((r) => r.status === 'proposed');
  const activeRules = (data?.rules ?? []).filter((r) => r.status !== 'proposed');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-fg">Assistant Permissions & Learned Rules</h1>
          <p className="text-xs text-fg-muted">
            Control what MyPiAgent can run automatically vs what always waits for confirmation.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={downgradeMutation.isPending}
            onClick={() => downgradeMutation.mutate(false)}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Ask Before Every Apply
          </Button>
          <Button
            variant="danger"
            size="sm"
            loading={downgradeMutation.isPending}
            onClick={() => downgradeMutation.mutate(true)}
          >
            <Square className="h-3.5 w-3.5" />
            Stop Everything
          </Button>
        </div>
      </div>

      <Card title="Current Active Mode">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Badge
                variant={
                  effective?.paused
                    ? 'danger'
                    : effective?.mode === 'guarded'
                      ? 'info'
                      : effective?.mode === 'balanced'
                        ? 'warning'
                        : 'success'
                }
              >
                {effective?.paused ? 'PAUSED' : effective?.mode ?? 'guarded'}
              </Badge>
              <span className="text-sm font-medium text-fg">{data?.modeLabel}</span>
            </div>
            <p className="text-xs text-fg-muted">
              Escalating automation or turning on a standing rule over iMessage always reads back
              the exact scope, limits, cap, and duration first and waits for your yes in a second,
              separate message. Switching down or saying &ldquo;stop doing that&rdquo; is instant.
            </p>
          </div>
          <div className="text-right text-xs text-fg-muted">
            <div>Daily Cap: {effective?.dailyApplicationCap ?? 20}/day</div>
            <div>
              Expiry:{' '}
              {effective?.expiresAt
                ? new Date(effective.expiresAt).toLocaleString()
                : 'No expiry'}
            </div>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {(
          [
            {
              key: 'apply_verified_ats' as PermissionCapability,
              title: 'Job Applications',
              desc: 'Verified ATS portals within daily cap.',
            },
            {
              key: 'send_application_inbox' as PermissionCapability,
              title: 'Recruiter & Follow-up Email',
              desc: 'Drafts & sends grounded emails via Gmail.',
            },
            {
              key: 'answer_screening' as PermissionCapability,
              title: 'Screening Answers',
              desc: 'Fills factual questions strictly from confirmed facts.',
            },
          ] as const
        ).map((item) => {
          const allowed = !effective?.paused && (effective?.allowedCapabilities ?? []).includes(item.key);
          const cap = effective?.dailyApplicationCap ?? 20;
          const decisionPct = Math.min(
            100,
            Math.round(((data?.decisionsCount ?? 0) / Math.max(1, data?.decisionThreshold ?? 25)) * 100),
          );
          return (
            <Card key={item.key} title={item.title} description={item.desc}>
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <StatusChip
                    status={effective?.paused ? 'needs_attention' : allowed ? 'connected' : 'pending'}
                    label={effective?.paused ? 'Paused' : allowed ? 'Allowed in mode' : 'Asking first'}
                  />
                  <span className="tabular-nums text-fg-muted">Cap {cap}/day</span>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-fg-muted">
                    <span>Track record progress</span>
                    <span className="tabular-nums">
                      {data?.decisionsCount ?? 0} / {data?.decisionThreshold ?? 25}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-pill bg-surface-muted">
                    <div
                      className="h-full rounded-pill bg-accent"
                      style={{ width: `${decisionPct}%` }}
                    />
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      <Card
        title="Configure Scopes Manually"
        description="Restrict which portals, capabilities, daily caps, and expiry apply."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-fg-muted">Trust Mode</label>
            <select
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg"
              value={mode}
              onChange={(e) => setMode(e.target.value as TrustProfile)}
            >
              <option value="guarded">Guarded (ask before applying or emailing)</option>
              <option value="balanced">Balanced (auto-apply above score threshold on verified ATS)</option>
              <option value="full_auto_test">Full Auto (within scopes & daily caps)</option>
            </select>
          </div>
          <Input
            label="Allowed Portals (comma separated, blank = all)"
            value={sitesInput}
            onChange={(e) => setSitesInput(e.target.value)}
            placeholder="naukri, greenhouse"
          />
          <Input
            label="Daily Application Cap (1-50)"
            type="number"
            min={1}
            max={50}
            value={dailyCap}
            onChange={(e) => setDailyCap(e.target.value)}
          />
          <Input
            label="Auto-Revert After (hours, blank = keep current)"
            type="number"
            min={1}
            max={72}
            value={expiresHours}
            onChange={(e) => setExpiresHours(e.target.value)}
            placeholder="e.g. 3"
          />
        </div>

        <div className="mt-4 space-y-2 border-t border-border pt-3">
          <div className="text-xs font-medium text-fg-muted">Allowed Capabilities</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(Object.keys(CAPABILITY_LABELS) as PermissionCapability[]).map((cap) => {
              const checked = caps.includes(cap);
              return (
                <label key={cap} className="flex items-center gap-2 text-xs text-fg">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setCaps((prev) =>
                        e.target.checked ? Array.from(new Set([...prev, cap])) : prev.filter((c) => c !== cap),
                      )
                    }
                  />
                  <span>{CAPABILITY_LABELS[cap]}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-border pt-3">
          <span className="flex items-center gap-1 text-xs text-fg-muted">
            <ShieldAlert className="h-3.5 w-3.5 text-warning" />
            CAPTCHA, 2FA/OTP logins, unknown portals, profile facts & deletions ALWAYS require your check.
          </span>
          <Button size="sm" loading={updateMutation.isPending} onClick={() => updateMutation.mutate()}>
            Save Permission Scopes
          </Button>
        </div>
      </Card>

      <Card
        title="Standing Instructions"
        description={`Rules created via chat require two separate verified messages and stay bounded by hard caps (min score ${data?.hardCaps?.minAutoApplyScore ?? 70} for auto-apply, max ${data?.hardCaps?.maxDailyCap ?? 20}/day, max ${data?.hardCaps?.maxDurationDays ?? 30} days).`}
      >
        {(data?.standingInstructions ?? []).length === 0 ? (
          <p className="text-xs text-fg-muted">
            No standing instructions yet. You can say &ldquo;from now on apply to AI Engineer roles
            scoring 85+&rdquo; in iMessage — the assistant will read it back and wait for your yes
            in a second message before activating it.
          </p>
        ) : (
          <div className="space-y-2">
            {(data?.standingInstructions ?? []).map((si) => (
              <div
                key={si.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-bg p-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-fg">{si.label}</span>
                    <Badge
                      variant={
                        si.status === 'active'
                          ? 'success'
                          : si.status === 'pending_confirmation'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {si.status}
                    </Badge>
                    <span className="text-fg-muted">
                      {si.actionScope} · {si.minScore}+ · max {si.dailyCap}/day
                    </span>
                  </div>
                  <div className="text-fg-muted">{si.readBackText}</div>
                  <div className="text-[11px] text-fg-muted">
                    Evidence: msg1={si.proposalMessageId ? si.proposalMessageId.slice(0, 12) : '—'}{' '}
                    / msg2={si.confirmMessageId ? si.confirmMessageId.slice(0, 12) : 'pending'}
                    {si.expiresAt ? ` · expires ${new Date(si.expiresAt).toLocaleDateString()}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {si.status === 'active' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={editStandingMutation.isPending}
                      onClick={() => {
                        const nextScore = Math.min(100, si.minScore + 5);
                        editStandingMutation.mutate({
                          id: si.id,
                          minScore: nextScore,
                          dailyCap: si.dailyCap,
                        });
                      }}
                    >
                      Raise min score +5
                    </Button>
                  )}
                  {(si.status === 'active' || si.status === 'pending_confirmation') && (
                    <Button
                      size="sm"
                      variant="danger"
                      loading={revokeStandingMutation.isPending}
                      onClick={() => revokeStandingMutation.mutate(si.id)}
                    >
                      <Trash2 className="h-3 w-3" />
                      Remove
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title={`Learned Automation Rules (${data?.decisionsCount ?? 0} / ${data?.decisionThreshold ?? 25} decisions logged)`}
        description="Proposed rules require your explicit Accept before activating and always respect your active mode and daily caps."
      >
        {proposedRules.length > 0 && (
          <div className="mb-4 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-accent">
              <Sparkles className="h-3.5 w-3.5" />
              Proposed Rules Awaiting Review
            </div>
            {proposedRules.map((rule) => (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/40 bg-accent/10 p-3 text-xs"
              >
                <div>
                  <div className="font-semibold text-fg">{rule.name}</div>
                  <div className="text-fg-muted">{rule.description}</div>
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    onClick={() => ruleDecisionMutation.mutate({ id: rule.id, status: 'accepted' })}
                  >
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => ruleDecisionMutation.mutate({ id: rule.id, status: 'snoozed' })}
                  >
                    Snooze
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => ruleDecisionMutation.mutate({ id: rule.id, status: 'rejected' })}
                  >
                    Reject
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {activeRules.length === 0 && proposedRules.length === 0 ? (
          <p className="text-xs text-fg-muted">
            No automation rules proposed yet. Keep approving or skipping jobs in Approvals or iMessage — proposals appear once {data?.decisionThreshold ?? 25} decisions are recorded.
          </p>
        ) : (
          <div className="space-y-2">
            {activeRules.map((rule) => (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-bg p-2.5 text-xs"
              >
                <div>
                  <span className="font-medium text-fg">{rule.name}</span>{' '}
                  <Badge variant={rule.status === 'accepted' ? 'success' : 'neutral'}>
                    {rule.status}
                  </Badge>
                  <p className="text-fg-muted">{rule.description}</p>
                </div>
                <div className="flex gap-1.5">
                  {rule.status !== 'accepted' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => ruleDecisionMutation.mutate({ id: rule.id, status: 'accepted' })}
                    >
                      Enable
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => deleteRuleMutation.mutate(rule.id)}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title="Permission & Standing Rule Audit History"
        description="Recent mode changes, standing instruction confirmations, and revocations."
      >
        {(data?.recentAudit ?? []).length === 0 ? (
          <p className="text-xs text-fg-muted">No permission changes recorded yet.</p>
        ) : (
          <Timeline
            items={(data?.recentAudit ?? []).slice(0, 12).map((entry) => ({
              id: entry.id,
              title: entry.action,
              description: `Actor: ${entry.actor} · Target: ${entry.target}`,
              timestamp: new Date(entry.ts).toLocaleString(),
              status: entry.action.includes('paused') || entry.action.includes('revoked')
                ? 'error'
                : 'completed',
            }))}
          />
        )}
      </Card>
    </div>
  );
}
