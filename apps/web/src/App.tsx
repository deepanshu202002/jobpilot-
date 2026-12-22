import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { apiClient } from './api/client.js';
import { AppShell } from './components/AppShell.js';
import { Skeleton } from './components/ui/States.js';
import { useSSE } from './hooks/useSSE.js';
import { applyThemeAndMotion, useUiStore } from './store/ui.js';

const AnswersPage = lazy(() =>
  import('./pages/AnswersPage.js').then((m) => ({ default: m.AnswersPage })),
);
const ApplicationsPage = lazy(() =>
  import('./pages/ApplicationsPage.js').then((m) => ({ default: m.ApplicationsPage })),
);
const ApprovalsPage = lazy(() =>
  import('./pages/ApprovalsPage.js').then((m) => ({ default: m.ApprovalsPage })),
);
const AssistantPage = lazy(() =>
  import('./pages/AssistantPage.js').then((m) => ({ default: m.AssistantPage })),
);
const AuditPage = lazy(() =>
  import('./pages/AuditPage.js').then((m) => ({ default: m.AuditPage })),
);
const JobDetailPage = lazy(() =>
  import('./pages/JobDetailPage.js').then((m) => ({ default: m.JobDetailPage })),
);
const JobsPage = lazy(() =>
  import('./pages/JobsPage.js').then((m) => ({ default: m.JobsPage })),
);
const LandingPage = lazy(() =>
  import('./pages/LandingPage.js').then((m) => ({ default: m.LandingPage })),
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage.js').then((m) => ({ default: m.LoginPage })),
);
const OutreachPage = lazy(() =>
  import('./pages/OutreachPage.js').then((m) => ({ default: m.OutreachPage })),
);
const OverviewPage = lazy(() =>
  import('./pages/OverviewPage.js').then((m) => ({ default: m.OverviewPage })),
);
const PermissionsPage = lazy(() =>
  import('./pages/PermissionsPage.js').then((m) => ({ default: m.PermissionsPage })),
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage.js').then((m) => ({ default: m.ProfilePage })),
);
const ResumesPage = lazy(() =>
  import('./pages/ResumesPage.js').then((m) => ({ default: m.ResumesPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.js').then((m) => ({ default: m.SettingsPage })),
);
const SetupWizardPage = lazy(() =>
  import('./pages/SetupWizardPage.js').then((m) => ({ default: m.SetupWizardPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function AuthenticatedRoutes() {
  const authQuery = useQuery({
    queryKey: ['authMe'],
    queryFn: apiClient.me,
    retry: false,
  });

  const isAuthenticated = Boolean(authQuery.data?.authenticated);
  useSSE(isAuthenticated);

  if (authQuery.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg p-6">
        <Skeleton className="h-32 w-80" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-bg p-6">
            <Skeleton className="h-48 w-80" />
          </div>
        }
      >
        <LoginPage />
      </Suspense>
    );
  }

  return (
    <AppShell>
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/welcome" element={<LandingPage />} />
          <Route path="/assistant" element={<AssistantPage />} />
          <Route path="/setup" element={<SetupWizardPage />} />
          <Route path="/jobs" element={<JobsPage />} />
          <Route path="/jobs/:id" element={<JobDetailPage />} />
          <Route path="/approvals" element={<ApprovalsPage />} />
          <Route path="/applications" element={<ApplicationsPage />} />
          <Route path="/resumes" element={<ResumesPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/answers" element={<AnswersPage />} />
          <Route path="/outreach" element={<OutreachPage />} />
          <Route path="/permissions" element={<PermissionsPage />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}

export function App() {
  const theme = useUiStore((s) => s.theme);
  const reduceAnimations = useUiStore((s) => s.reduceAnimations);

  useEffect(() => {
    applyThemeAndMotion(theme, reduceAnimations);
    if (theme !== 'system' || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyThemeAndMotion('system', reduceAnimations);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme, reduceAnimations]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthenticatedRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
