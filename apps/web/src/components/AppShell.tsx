import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  Activity,
  Briefcase,
  CheckSquare,
  FileText,
  HelpCircle,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Maximize2,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PauseCircle,
  Play,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Square,
  Sun,
  User,
  X,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client.js';
import { useUiStore, type ThemePreference } from '../store/ui.js';
import { AssistantChatPanel } from './AssistantChatPanel.js';
import { BrandLogo } from './BrandLogo.js';
import { ModeControl } from './ModeControl.js';
import { Badge } from './ui/Badge.js';
import { Button } from './ui/Button.js';
import { CommandPalette, type CommandItem } from './ui/CommandPalette.js';
import { IconButton } from './ui/IconButton.js';
import { Popover } from './ui/Popover.js';
import { ToastViewport } from './ui/Toast.js';
import { Tooltip, TooltipProvider } from './ui/Tooltip.js';

interface NavEntry {
  to: string;
  label: string;
  shortLabel?: string;
  icon: typeof LayoutDashboard;
  group: 'Workspace' | 'Candidate' | 'Channels & Trust';
  showPendingBadge?: boolean;
}

const NAV_ITEMS: readonly NavEntry[] = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, group: 'Workspace' },
  { to: '/jobs', label: 'Jobs', icon: Briefcase, group: 'Workspace' },
  {
    to: '/approvals',
    label: 'Approvals',
    icon: CheckSquare,
    group: 'Workspace',
    showPendingBadge: true,
  },
  { to: '/applications', label: 'Applications', shortLabel: 'Apps', icon: Send, group: 'Workspace' },

  { to: '/resumes', label: 'Resumes', icon: FileText, group: 'Candidate' },
  { to: '/profile', label: "Profile & Learned", shortLabel: 'Profile', icon: User, group: 'Candidate' },
  { to: '/answers', label: 'Answer Bank', icon: HelpCircle, group: 'Candidate' },

  { to: '/outreach', label: 'Outreach & Mail', icon: Mail, group: 'Channels & Trust' },
  {
    to: '/settings#connections',
    label: 'Connections & Vault',
    icon: KeyRound,
    group: 'Channels & Trust',
  },
  { to: '/permissions', label: 'Permissions', icon: ShieldCheck, group: 'Channels & Trust' },
  { to: '/audit', label: 'Audit Log', icon: Activity, group: 'Channels & Trust' },
  { to: '/settings', label: 'Settings', icon: Settings, group: 'Channels & Trust' },
];

const NAV_GROUPS: readonly NavEntry['group'][] = ['Workspace', 'Candidate', 'Channels & Trust'];

const THEME_OPTIONS: readonly { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
];

export function AppShell({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const commandOpen = useUiStore((s) => s.commandPaletteOpen);
  const setCommandOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const pushToast = useUiStore((s) => s.pushToast);
  const queryClient = useQueryClient();
  const [chatOpen, setChatOpen] = useState(false);

  // Global Ctrl/Cmd+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(!commandOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandOpen, setCommandOpen]);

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
    refetchInterval: (q) => (q.state.data?.runActive ? 2000 : 15000),
  });

  const runPipelineMutation = useMutation({
    mutationFn: () => apiClient.triggerRun(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({ title: 'Pipeline started', variant: 'info' });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not start pipeline',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'danger',
      });
    },
  });

  const stopPipelineMutation = useMutation({
    mutationFn: apiClient.stopRun,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
  });

  const pauseAllMutation = useMutation({
    mutationFn: () => apiClient.downgradePermissions({ paused: true }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['permissions'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      void queryClient.invalidateQueries({ queryKey: ['metrics'] });
      pushToast({ title: 'Everything paused', variant: 'warning' });
    },
  });

  const askFirstMutation = useMutation({
    mutationFn: () => apiClient.downgradePermissions({ paused: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['permissions'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      pushToast({ title: 'Switched to Asking first', variant: 'info' });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: apiClient.logout,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['authMe'] });
    },
  });

  const liveMode = prefsQuery.data?.preferences.liveMode ?? false;
  const pendingApprovals = metricsQuery.data?.pendingApprovals ?? 0;
  const appliedCount = metricsQuery.data?.jobsByStatus?.applied ?? 0;
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;

  const commandItems = useMemo<CommandItem[]>(() => {
    const navCommands: CommandItem[] = NAV_ITEMS.map((item) => {
      const Icon = item.icon;
      return {
        id: `nav-${item.to}`,
        label: `Go to ${item.label}`,
        group: 'Navigation',
        icon: <Icon className="h-4 w-4 text-fg-muted" />,
        onSelect: () => navigate(item.to),
      };
    });

    const actionCommands: CommandItem[] = [
      {
        id: 'act-run-pipeline',
        label: 'Run pipeline now',
        group: 'Actions',
        hint: 'Discovery + Match',
        icon: <Play className="h-4 w-4 text-accent" />,
        onSelect: () => runPipelineMutation.mutate(),
      },
      ...(metricsQuery.data?.runActive
        ? [
            {
              id: 'act-stop-pipeline',
              label: 'Stop running pipeline',
              group: 'Actions',
              icon: <Square className="h-4 w-4 text-danger" />,
              onSelect: () => stopPipelineMutation.mutate(),
            },
          ]
        : []),
      {
        id: 'act-pause-all',
        label: 'Pause everything',
        group: 'Actions',
        hint: 'Kill switch',
        icon: <PauseCircle className="h-4 w-4 text-danger" />,
        onSelect: () => pauseAllMutation.mutate(),
      },
      {
        id: 'act-mode-guarded',
        label: 'Switch mode: Asking first',
        group: 'Actions',
        icon: <ShieldCheck className="h-4 w-4 text-info" />,
        onSelect: () => askFirstMutation.mutate(),
      },
      {
        id: 'act-open-chat',
        label: 'Toggle AI Assistant drawer',
        group: 'Actions',
        icon: <MessageSquare className="h-4 w-4 text-accent" />,
        onSelect: () => setChatOpen((v) => !v),
      },
    ];

    const themeCommands: CommandItem[] = THEME_OPTIONS.map((t) => {
      const Icon = t.icon;
      return {
        id: `theme-${t.value}`,
        label: `Theme: ${t.label}`,
        group: 'Appearance',
        icon: <Icon className="h-4 w-4 text-fg-muted" />,
        onSelect: () => setTheme(t.value),
      };
    });

    return [...actionCommands, ...navCommands, ...themeCommands];
  }, [
    navigate,
    metricsQuery.data?.runActive,
    runPipelineMutation,
    stopPipelineMutation,
    pauseAllMutation,
    askFirstMutation,
    setTheme,
  ]);

  const mobileItems = [
    NAV_ITEMS[0]!,
    NAV_ITEMS[1]!,
    NAV_ITEMS[2]!,
    NAV_ITEMS[3]!,
    NAV_ITEMS[11]!,
  ];

  return (
    <TooltipProvider>
      <div className="flex min-h-screen bg-bg text-fg">
        {/* Desktop / Tablet Collapsible Sidebar */}
        <aside
          className={`hidden border-r border-border bg-surface transition-[width] duration-base ease-standard md:flex md:flex-col ${
            sidebarCollapsed ? 'md:w-16' : 'md:w-16 lg:w-60'
          }`}
        >
          <div className="flex h-14 items-center justify-between gap-2 border-b border-border px-3">
            <div className="flex min-w-0 items-center">
              <BrandLogo collapsed={sidebarCollapsed} size={26} className="[&>span]:hidden lg:[&>span]:inline" />
            </div>
            <IconButton
              label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              size="sm"
              className="hidden lg:inline-flex"
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </IconButton>
          </div>

          <nav aria-label="Primary navigation" className="flex-1 space-y-4 overflow-y-auto p-2">
            {NAV_GROUPS.map((group) => (
              <div key={group} className="space-y-0.5">
                {!sidebarCollapsed && (
                  <div className="hidden px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-fg-muted lg:block">
                    {group}
                  </div>
                )}
                {NAV_ITEMS.filter((i) => i.group === group).map((item) => {
                  const Icon = item.icon;
                  const link = (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/'}
                      className={({ isActive }) =>
                        `relative flex items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm font-medium transition-colors duration-fast ease-standard ${
                          isActive
                            ? 'bg-accent/10 text-accent'
                            : 'text-fg-muted hover:bg-surface-muted hover:text-fg'
                        }`
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {!sidebarCollapsed && (
                        <span className="hidden flex-1 truncate lg:inline">{item.label}</span>
                      )}
                      {item.showPendingBadge && pendingApprovals > 0 && (
                        <span
                          aria-label={`${pendingApprovals} pending approvals`}
                          className={`rounded-pill bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-fg tabular-nums ${
                            sidebarCollapsed ? 'absolute right-1 top-1' : 'lg:ml-auto'
                          }`}
                        >
                          {pendingApprovals > 99 ? '99+' : pendingApprovals}
                        </span>
                      )}
                    </NavLink>
                  );
                  return sidebarCollapsed ? (
                    <Tooltip key={item.to} content={item.label} side="right">
                      {link}
                    </Tooltip>
                  ) : (
                    link
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="border-t border-border p-3 text-xs text-fg-muted">
            {!sidebarCollapsed && (
              <div className="hidden items-center gap-1.5 lg:flex">
                <span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />
                <span>Local-first · 127.0.0.1</span>
              </div>
            )}
          </div>
        </aside>

        {/* Main content area */}
        <div className="flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-border bg-surface/95 px-3 backdrop-blur md:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <ModeControl liveMode={liveMode} appliedCount={appliedCount} />
              {setupQuery.data && !setupQuery.data.completed && (
                <NavLink to="/setup" className="hidden sm:inline-flex">
                  <Badge variant="warning">Finish Setup</Badge>
                </NavLink>
              )}
            </div>

            <div className="flex items-center gap-1.5 md:gap-2">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                className="inline-flex h-8 items-center gap-2 rounded-sm border border-border bg-surface-muted/50 px-2.5 text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
                aria-label="Open global search and command palette"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden md:inline">Search or jump...</span>
                <kbd className="hidden rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px] md:inline">
                  Ctrl+K
                </kbd>
              </button>

              {metricsQuery.data?.runActive && (
                <Button
                  variant="danger"
                  size="sm"
                  loading={stopPipelineMutation.isPending}
                  disabled={metricsQuery.data.cancelling}
                  onClick={() => stopPipelineMutation.mutate()}
                >
                  <Square className="h-3 w-3" />
                  <span className="hidden sm:inline">
                    {metricsQuery.data.cancelling ? 'Stopping...' : 'Stop'}
                  </span>
                </Button>
              )}

              <Button variant="secondary" size="sm" onClick={() => setChatOpen((v) => !v)}>
                <MessageSquare className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Assistant</span>
              </Button>

              <Popover
                align="end"
                trigger={
                  <IconButton label={`Theme: ${theme}`} variant="ghost" size="sm">
                    <ThemeIcon className="h-4 w-4" />
                  </IconButton>
                }
              >
                <div className="w-36 space-y-1">
                  <div className="px-2 py-1 text-[11px] font-semibold text-fg-muted">Theme</div>
                  {THEME_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = theme === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setTheme(opt.value)}
                        className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-xs ${
                          active ? 'bg-accent/12 font-medium text-accent' : 'text-fg hover:bg-surface-muted'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </Popover>

              <Button
                variant="ghost"
                size="sm"
                loading={logoutMutation.isPending}
                onClick={() => logoutMutation.mutate()}
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">Lock</span>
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
          {mobileItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `relative flex flex-col items-center gap-0.5 px-2 py-1 text-[11px] ${
                    isActive ? 'text-accent' : 'text-fg-muted'
                  }`
                }
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{item.shortLabel ?? item.label.split(' ')[0]}</span>
                {item.showPendingBadge && pendingApprovals > 0 && (
                  <span className="absolute right-1 top-0 h-2 w-2 rounded-full bg-accent" />
                )}
              </NavLink>
            );
          })}
        </nav>

        <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} items={commandItems} />
        <ToastViewport />

        {chatOpen && (
          <aside
            aria-label="AI Job Assistant"
            className="fixed bottom-16 right-4 top-16 z-50 flex w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-md border border-border bg-surface-elevated shadow-lg md:bottom-4"
          >
            <AssistantChatPanel
              thread="dashboard"
              className="h-full"
              headerActions={
                <>
                  <IconButton
                    label="Open full-page assistant"
                    size="sm"
                    onClick={() => {
                      setChatOpen(false);
                      navigate('/assistant');
                    }}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </IconButton>
                  <IconButton label="Close AI Assistant" size="sm" onClick={() => setChatOpen(false)}>
                    <X className="h-4 w-4" />
                  </IconButton>
                </>
              }
            />
          </aside>
        )}
      </div>
    </TooltipProvider>
  );
}
