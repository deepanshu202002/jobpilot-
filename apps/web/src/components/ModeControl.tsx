import { PauseCircle, Shield, ShieldAlert, ShieldCheck, Zap } from 'lucide-react';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PermissionCapability, TrustProfile } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { useUiStore } from '../store/ui.js';
import { Button } from './ui/Button.js';
import { Dialog } from './ui/Dialog.js';
import { Popover } from './ui/Popover.js';

const MODE_RANK: Record<TrustProfile, number> = {
  guarded: 0,
  balanced: 1,
  full_auto_test: 2,
};

const MODE_META: Record<
  TrustProfile,
  { label: string; short: string; desc: string; tone: string; icon: typeof Shield }
> = {
  guarded: {
    label: 'Asking first',
    short: 'Asking first',
    desc: 'Asks you before submitting applications or sending emails.',
    tone: 'border-info/30 bg-info/10 text-info',
    icon: ShieldCheck,
  },
  balanced: {
    label: 'Balanced',
    short: 'Balanced',
    desc: 'Auto-applies on verified ATS roles above threshold; asks for everything else.',
    tone: 'border-warning/30 bg-warning/10 text-warning',
    icon: Shield,
  },
  full_auto_test: {
    label: 'Full auto',
    short: 'Full auto',
    desc: 'Runs autonomously within your configured sites, capabilities, and daily cap.',
    tone: 'border-success/30 bg-success/10 text-success',
    icon: Zap,
  },
};

export function ModeControl({
  liveMode,
  appliedCount,
}: {
  liveMode: boolean;
  appliedCount: number;
}) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [confirmMode, setConfirmMode] = useState<TrustProfile | null>(null);

  const permQuery = useQuery({
    queryKey: ['permissions'],
    queryFn: apiClient.getPermissions,
  });

  const grant = permQuery.data?.effectiveGrant;
  const currentMode: TrustProfile = grant?.mode ?? 'guarded';
  const paused = Boolean(grant?.paused);
  const dailyCap = grant?.dailyApplicationCap ?? 20;
  const meta = paused
    ? {
        label: 'Paused',
        short: 'Paused',
        desc: 'All autonomous actions are halted until you resume.',
        tone: 'border-danger/30 bg-danger/10 text-danger',
        icon: PauseCircle,
      }
    : MODE_META[currentMode];
  const Icon = meta.icon;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['permissions'] });
    void queryClient.invalidateQueries({ queryKey: ['preferences'] });
    void queryClient.invalidateQueries({ queryKey: ['metrics'] });
  };

  const pauseMutation = useMutation({
    mutationFn: (pauseAll: boolean) => apiClient.downgradePermissions({ paused: pauseAll }),
    onSuccess: (res, pauseAll) => {
      invalidate();
      pushToast({
        title: pauseAll ? 'Everything paused' : 'Switched to Asking first',
        description: res.modeLabel,
        variant: pauseAll ? 'warning' : 'info',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not update mode',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'danger',
      });
    },
  });

  const updateModeMutation = useMutation({
    mutationFn: (targetMode: TrustProfile) => {
      const defaultCaps: PermissionCapability[] =
        targetMode === 'full_auto_test'
          ? ['discovery', 'tailor', 'apply_verified_ats', 'send_application_inbox']
          : targetMode === 'balanced'
            ? ['discovery', 'tailor', 'apply_verified_ats']
            : ['discovery', 'tailor'];
      return apiClient.updatePermissions({
        mode: targetMode,
        allowedCapabilities: defaultCaps,
        allowedSites: grant?.allowedSites ?? [],
        dailyApplicationCap: dailyCap,
        expiresAt: grant?.expiresAt ?? null,
        paused: false,
      });
    },
    onSuccess: (res) => {
      invalidate();
      setConfirmMode(null);
      pushToast({
        title: 'Assistant mode updated',
        description: res.modeLabel,
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not switch mode',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'danger',
      });
    },
  });

  const requestModeChange = (target: TrustProfile) => {
    if (target === currentMode && !paused) return;
    if (target === 'guarded') {
      pauseMutation.mutate(false);
      return;
    }
    if (MODE_RANK[target] > MODE_RANK[currentMode] || paused) {
      setConfirmMode(target);
      return;
    }
    updateModeMutation.mutate(target);
  };

  return (
    <>
      <Popover
        align="start"
        trigger={
          <button
            type="button"
            className={`inline-flex h-8 items-center gap-2 rounded-pill border px-3 text-xs font-medium transition-colors duration-fast ease-standard hover:opacity-90 ${meta.tone}`}
            aria-label={`Assistant mode: ${meta.label}, ${appliedCount} of ${dailyCap} daily cap`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{meta.short}</span>
            <span className="hidden text-fg-muted sm:inline">·</span>
            <span className="hidden tabular-nums text-fg-muted sm:inline">
              {appliedCount}/{dailyCap}
            </span>
            {!liveMode && (
              <span className="hidden rounded-pill bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-fg-muted md:inline">
                Dry-run
              </span>
            )}
          </button>
        }
      >
        <div className="w-64 space-y-3 text-xs">
          <div>
            <div className="font-semibold text-fg">Mode: {meta.label}</div>
            <p className="mt-0.5 text-fg-muted">{meta.desc}</p>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-fg-muted">
              <span>Live submit: {liveMode ? 'On' : 'Off (dry-run)'}</span>
              <span className="tabular-nums">
                Used: {appliedCount} / {dailyCap} cap
              </span>
            </div>
          </div>

          <div className="space-y-1 border-t border-border pt-2">
            {(['guarded', 'balanced', 'full_auto_test'] as TrustProfile[]).map((m) => {
              const info = MODE_META[m];
              const active = !paused && currentMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  disabled={updateModeMutation.isPending || pauseMutation.isPending}
                  onClick={() => requestModeChange(m)}
                  className={`flex w-full flex-col rounded-sm px-2.5 py-1.5 text-left transition-colors ${
                    active ? 'bg-accent/12 text-accent' : 'hover:bg-surface-muted text-fg'
                  }`}
                >
                  <span className="font-medium">{info.label}</span>
                  <span className="text-[11px] text-fg-muted">{info.desc}</span>
                </button>
              );
            })}
          </div>

          <div className="border-t border-border pt-2">
            <Button
              variant="danger"
              size="sm"
              className="w-full"
              loading={pauseMutation.isPending}
              onClick={() => pauseMutation.mutate(true)}
            >
              <PauseCircle className="h-3.5 w-3.5" />
              Pause everything
            </Button>
          </div>
        </div>
      </Popover>

      <Dialog
        open={confirmMode !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmMode(null);
        }}
        title={confirmMode ? `Switch to ${MODE_META[confirmMode].label}?` : 'Switch mode'}
        description="Raising autonomy changes what JobPilot can execute without waiting for a separate reply."
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmMode(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={updateModeMutation.isPending}
              onClick={() => {
                if (confirmMode) updateModeMutation.mutate(confirmMode);
              }}
            >
              Confirm {confirmMode ? MODE_META[confirmMode].label : ''}
            </Button>
          </>
        }
      >
        {confirmMode && (
          <div className="space-y-3 text-xs text-fg-muted">
            <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-fg">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <div>
                <div className="font-semibold">{MODE_META[confirmMode].label}</div>
                <p className="mt-0.5 text-fg-muted">{MODE_META[confirmMode].desc}</p>
              </div>
            </div>
            <ul className="list-disc space-y-1 pl-4">
              <li>Daily application cap stays enforced at {dailyCap}/day.</li>
              <li>CAPTCHA, 2FA/OTP logins, unknown portals, facts & deletions still stop for you.</li>
              <li>
                The backend enforces all authorization checks (and standing rules over chat require
                your confirmation in a second, separate message).
              </li>
            </ul>
          </div>
        )}
      </Dialog>
    </>
  );
}
