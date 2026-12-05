import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import {
  Activity,
  Briefcase,
  CheckSquare,
  FileText,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Mail,
  Moon,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  Sun,
  User,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client.js';
import { useUiStore } from '../store/ui.js';
import { Badge } from './ui/Badge.js';
import { Button } from './ui/Button.js';
import { ToastViewport } from './ui/Toast.js';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/approvals', label: 'Approvals', icon: CheckSquare },
  { to: '/applications', label: 'Applications', icon: Send },
  { to: '/resumes', label: 'Resumes', icon: FileText },
  { to: '/profile', label: 'Profile & Facts', icon: User },
  { to: '/answers', label: 'Answer Bank', icon: HelpCircle },
  { to: '/outreach', label: 'Outreach & Mail', icon: Mail },
  { to: '/audit', label: 'Audit Log', icon: Activity },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const queryClient = useQueryClient();

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const setupQuery = useQuery({
    queryKey: ['setupStatus'],
    queryFn: apiClient.getSetupStatus,
  });

  const logoutMutation = useMutation({
    mutationFn: apiClient.logout,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['authMe'] });
    },
  });

  const liveMode = prefsQuery.data?.preferences.liveMode ?? false;

  return (
    <div className="flex min-h-screen bg-bg text-fg">
      {/* Desktop / Tablet Sidebar */}
      <aside className="hidden border-r border-border bg-surface md:flex md:w-16 md:flex-col lg:w-60">
        <div className="flex h-14 items-center gap-2 border-b border-border px-4">
          <Sparkles className="h-5 w-5 shrink-0 text-accent" />
          <span className="hidden text-base font-bold tracking-tight lg:inline">jobpilot</span>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 space-y-1 p-2">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-sm px-3 py-2 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-accent/10 text-accent'
                      : 'text-fg-muted hover:bg-surface-muted hover:text-fg'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="hidden lg:inline">{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-border p-3 text-xs text-fg-muted">
          <div className="hidden lg:block">Local-first · 127.0.0.1</div>
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
        <header className="flex h-14 items-center justify-between gap-3 border-b border-border bg-surface px-4">
          <div className="flex items-center gap-2">
            <Badge variant={liveMode ? 'danger' : 'info'}>
              {liveMode ? 'LIVE SUBMIT MODE' : 'DRY-RUN MODE (SAFE)'}
            </Badge>
            {setupQuery.data && !setupQuery.data.completed && (
              <NavLink to="/setup">
                <Badge variant="warning">Finish Setup Wizard</Badge>
              </NavLink>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" aria-label="Toggle color theme" onClick={toggleTheme}>
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={logoutMutation.isPending}
              onClick={() => logoutMutation.mutate()}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Lock</span>
            </Button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-6">{children}</main>
      </div>

      {/* Mobile bottom nav */}
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 left-0 right-0 z-40 flex items-center justify-around border-t border-border bg-surface py-1.5 md:hidden"
      >
        {[NAV_ITEMS[0]!, NAV_ITEMS[1]!, NAV_ITEMS[2]!, NAV_ITEMS[3]!, NAV_ITEMS[9]!].map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `flex flex-col items-center gap-0.5 px-2 py-1 text-[11px] ${
                  isActive ? 'text-accent' : 'text-fg-muted'
                }`
              }
            >
              <Icon className="h-4 w-4" />
              <span>{item.label.split(' ')[0]}</span>
            </NavLink>
          );
        })}
      </nav>

      <ToastViewport />
      <ShieldAlert className="hidden" aria-hidden="true" />
    </div>
  );
}
