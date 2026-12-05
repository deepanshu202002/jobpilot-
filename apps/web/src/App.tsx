import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { apiClient } from './api/client.js';
import { AppShell } from './components/AppShell.js';
import { Skeleton } from './components/ui/States.js';
import { useSSE } from './hooks/useSSE.js';
import { AuditPage } from './pages/AuditPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { ModulePendingPage } from './pages/ModulePendingPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { ProfilePage } from './pages/ProfilePage.js';
import { ResumesPage } from './pages/ResumesPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { SetupWizardPage } from './pages/SetupWizardPage.js';
import { useUiStore } from './store/ui.js';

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
    return <LoginPage />;
  }

  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/setup" element={<SetupWizardPage />} />
        <Route
          path="/jobs"
          element={
            <ModulePendingPage
              title="Jobs"
              description="Job discovery, scoring, and tailored resume diffs are implemented in Phases 3 & 4."
            />
          }
        />
        <Route
          path="/approvals"
          element={
            <ModulePendingPage
              title="Approvals Queue"
              description="Telegram and dashboard approval queue is implemented in Phase 5."
            />
          }
        />
        <Route
          path="/applications"
          element={
            <ModulePendingPage
              title="Applications"
              description="ATS dry-run & live applications with screenshots are implemented in Phase 6."
            />
          }
        />
        <Route path="/resumes" element={<ResumesPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route
          path="/answers"
          element={
            <ModulePendingPage
              title="Answer Bank"
              description="Form-question Answer Bank is implemented in Phase 6."
            />
          }
        />
        <Route
          path="/outreach"
          element={
            <ModulePendingPage
              title="Outreach & Mail"
              description="Gmail alerts, reply classification, and outreach drafts are implemented in Phase 7."
            />
          }
        />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}

export function App() {
  const theme = useUiStore((s) => s.theme);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthenticatedRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
