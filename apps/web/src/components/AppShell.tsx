import { useState, type ReactNode } from 'react';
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
  MessageSquare,
  Moon,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Sun,
  Trash2,
  User,
  X,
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
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');

  const chatQuery = useQuery({
    queryKey: ['chatHistory', 'dashboard'],
    queryFn: () => apiClient.getChatHistory('dashboard'),
    enabled: chatOpen,
  });

  const chatSendMutation = useMutation({
    mutationFn: (msg: string) => apiClient.sendChatMessage(msg, 'dashboard'),
    onSuccess: () => {
      setChatInput('');
      void queryClient.invalidateQueries({ queryKey: ['chatHistory', 'dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
    },
  });

  const chatClearMutation = useMutation({
    mutationFn: () => apiClient.clearChatHistory('dashboard'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['chatHistory', 'dashboard'] });
    },
  });

  const prefsQuery = useQuery({
    queryKey: ['preferences'],
    queryFn: apiClient.getPreferences,
  });

  const setupQuery = useQuery({
    queryKey: ['setupStatus'],
    queryFn: apiClient.getSetupStatus,
  });

  const metricsQuery = useQuery({
    queryKey: ['metrics'],
    queryFn: apiClient.getMetrics,
    refetchInterval: (q) => (q.state.data?.runActive ? 2000 : false),
  });

  const stopPipelineMutation = useMutation({
    mutationFn: apiClient.stopRun,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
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
            {metricsQuery.data?.runActive && (
              <Button
                variant="danger"
                size="sm"
                loading={stopPipelineMutation.isPending}
                disabled={metricsQuery.data.cancelling}
                onClick={() => stopPipelineMutation.mutate()}
              >
                <Square className="h-3 w-3" />
                <span>{metricsQuery.data.cancelling ? 'Stopping...' : 'Stop Pipeline'}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => setChatOpen((v) => !v)}>
              <MessageSquare className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">AI Assistant</span>
            </Button>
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

      {chatOpen && (
        <aside
          aria-label="AI Job Assistant"
          className="fixed bottom-16 right-4 top-16 z-50 flex w-[min(420px,calc(100vw-2rem))] flex-col rounded-md border border-border bg-surface shadow-xl md:bottom-4"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-accent" />
              <span className="text-sm font-semibold">AI Job Assistant</span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                aria-label="Clear chat history"
                onClick={() => chatClearMutation.mutate()}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Close AI Assistant"
                onClick={() => setChatOpen(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
            {(chatQuery.data?.history ?? []).length === 0 ? (
              <div className="space-y-2 rounded-sm border border-border bg-bg p-3 text-fg-muted">
                <p className="font-medium text-fg">Ask in natural language:</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>&ldquo;Apply to all jobs with a match score above 85%&rdquo;</li>
                  <li>&ldquo;Only show jobs suitable for freshers&rdquo;</li>
                  <li>&ldquo;Find more remote React developer positions&rdquo;</li>
                  <li>&ldquo;Prepare a customised email for this company&rdquo;</li>
                  <li>&ldquo;Don&apos;t apply to this company again&rdquo;</li>
                  <li>&ldquo;Show me jobs similar to the previous one&rdquo;</li>
                </ul>
              </div>
            ) : (
              (chatQuery.data?.history ?? []).map((turn, idx) => (
                <div
                  key={`${turn.ts}-${idx}`}
                  className={`whitespace-pre-wrap rounded-sm px-3 py-2 ${
                    turn.role === 'user'
                      ? 'ml-8 bg-accent text-accent-fg'
                      : 'mr-8 border border-border bg-bg text-fg'
                  }`}
                >
                  {turn.content}
                </div>
              ))
            )}
          </div>

          <form
            className="flex items-center gap-2 border-t border-border p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!chatInput.trim() || chatSendMutation.isPending) return;
              chatSendMutation.mutate(chatInput.trim());
            }}
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask or instruct jobpilot naturally..."
              className="h-9 flex-1 rounded-sm border border-border bg-bg px-3 text-xs text-fg placeholder:text-fg-muted"
            />
            <Button type="submit" size="sm" loading={chatSendMutation.isPending}>
              Send
            </Button>
          </form>
        </aside>
      )}
    </div>
  );
}
