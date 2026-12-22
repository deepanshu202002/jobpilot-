import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Lock, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { type AuthLoginInput, authLoginInputSchema } from '@jobpilot/shared';
import { ApiError, apiClient } from '../api/client.js';
import { AmbientBackdrop } from '../components/AmbientBackdrop.js';
import { BrandLogo } from '../components/BrandLogo.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input } from '../components/ui/Input.js';

export function LoginPage() {
  const queryClient = useQueryClient();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<AuthLoginInput>({
    resolver: zodResolver(authLoginInputSchema),
  });

  const loginMutation = useMutation({
    mutationFn: apiClient.login,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['authMe'] });
    },
  });

  const errMsg =
    loginMutation.error instanceof ApiError
      ? loginMutation.error.message
      : loginMutation.error
        ? 'Login failed'
        : null;

  return (
    <AmbientBackdrop>
      {/* MotionSites drop-in slot: docs/design/motionsites/login.md */}
      <div className="mx-auto flex min-h-screen max-w-4xl items-center justify-center p-4 md:p-8">
        <div className="grid w-full grid-cols-1 items-center gap-8 md:grid-cols-2">
          <div className="space-y-4">
            <BrandLogo size={28} />
            <div className="inline-flex items-center gap-2 rounded-pill border border-border bg-surface/80 px-3 py-1 text-xs font-medium text-fg-muted backdrop-blur">
              <Sparkles className="h-3.5 w-3.5 text-accent" />
              <span>Local-first autonomous job agent</span>
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-fg sm:text-4xl">
              Your job search, handled calmly.
            </h1>
            <p className="text-sm leading-relaxed text-fg-muted">
              JobPilot discovers relevant roles, tailors grounded resumes from confirmed facts, and
              acts only when you say so via iMessage or your local dashboard.
            </p>
            <div className="space-y-2 pt-1 text-xs text-fg-muted">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-success" />
                <span>Encrypted vault · keys &amp; passwords never reach the AI</span>
              </div>
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-accent" />
                <span>Runs privately on 127.0.0.1 with your own dedicated browser profile</span>
              </div>
            </div>
          </div>

          <Card className="border-border-strong/60 shadow-lg">
            <div className="mb-4 flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-md bg-accent text-accent-fg">
                <Lock className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-fg">Unlock jobpilot</h2>
                <p className="text-xs text-fg-muted">Enter your local dashboard passcode</p>
              </div>
            </div>
            <form
              onSubmit={handleSubmit((values) => loginMutation.mutate(values))}
              className="space-y-4"
            >
              <Input
                label="Dashboard Passcode"
                type="password"
                autoFocus
                placeholder="Enter passcode from jobpilot init"
                hint="Forgot it? Run: jobpilot reset-passcode"
                error={errors.passcode?.message}
                {...register('passcode')}
              />

              {errMsg && (
                <p role="alert" className="text-xs font-medium text-danger">
                  {errMsg}
                </p>
              )}

              <Button type="submit" className="w-full" loading={loginMutation.isPending}>
                <Lock className="h-4 w-4" />
                Unlock Dashboard
              </Button>
            </form>
          </Card>
        </div>
      </div>
    </AmbientBackdrop>
  );
}
