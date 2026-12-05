import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Lock, Sparkles } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { type AuthLoginInput, authLoginInputSchema } from '@jobpilot/shared';
import { ApiError, apiClient } from '../api/client.js';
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
    <div className="flex min-h-screen items-center justify-center bg-bg p-4">
      <div className="w-full max-w-sm space-y-4">
        <div className="flex flex-col items-center text-center">
          <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-md bg-accent text-accent-fg">
            <Sparkles className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold text-fg">jobpilot</h1>
          <p className="mt-1 text-xs text-fg-muted">Local-first autonomous job-application agent</p>
        </div>

        <Card>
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
  );
}
