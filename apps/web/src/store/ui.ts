import { create } from 'zustand';

export type ThemePreference = 'system' | 'light' | 'dark';

export interface LogLine {
  id: string;
  ts: string;
  runId: string | null;
  level: 'info' | 'warn' | 'error';
  stage: string;
  message: string;
}

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  variant: 'info' | 'success' | 'warning' | 'danger';
}

interface UiState {
  theme: ThemePreference;
  reduceAnimations: boolean;
  sidebarCollapsed: boolean;
  commandPaletteOpen: boolean;
  wizardStep: number;
  logs: LogLine[];
  toasts: ToastMessage[];
  setTheme: (theme: ThemePreference) => void;
  toggleTheme: () => void;
  setReduceAnimations: (reduce: boolean) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setWizardStep: (step: number) => void;
  pushLog: (line: Omit<LogLine, 'id'>) => void;
  clearLogs: () => void;
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
}

export function resolveEffectiveTheme(pref: ThemePreference): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyThemeAndMotion(theme: ThemePreference, reduceAnimations: boolean): void {
  if (typeof document === 'undefined') return;
  const resolved = resolveEffectiveTheme(theme);
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.reduceMotion = reduceAnimations ? 'true' : 'false';
}

function readStoredTheme(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  const stored = window.localStorage.getItem('jobpilot_theme');
  if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  return 'system';
}

function readStoredReduceAnimations(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem('jobpilot_reduce_animations') === 'true';
}

export const useUiStore = create<UiState>((set) => ({
  theme: readStoredTheme(),
  reduceAnimations: readStoredReduceAnimations(),
  sidebarCollapsed: false,
  commandPaletteOpen: false,
  wizardStep: 0,
  logs: [],
  toasts: [],
  setTheme: (theme) =>
    set((state) => {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jobpilot_theme', theme);
      }
      applyThemeAndMotion(theme, state.reduceAnimations);
      return { theme };
    }),
  toggleTheme: () =>
    set((state) => {
      const current = resolveEffectiveTheme(state.theme);
      const next: ThemePreference = current === 'light' ? 'dark' : 'light';
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jobpilot_theme', next);
      }
      applyThemeAndMotion(next, state.reduceAnimations);
      return { theme: next };
    }),
  setReduceAnimations: (reduceAnimations) =>
    set((state) => {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jobpilot_reduce_animations', String(reduceAnimations));
      }
      applyThemeAndMotion(state.theme, reduceAnimations);
      return { reduceAnimations };
    }),
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setWizardStep: (wizardStep) => set({ wizardStep }),
  pushLog: (line) =>
    set((state) => ({
      logs: [
        ...state.logs.slice(-199),
        { ...line, id: `${line.ts}-${Math.random().toString(36).slice(2, 8)}` },
      ],
    })),
  clearLogs: () => set({ logs: [] }),
  pushToast: (toast) =>
    set((state) => ({
      toasts: [
        ...state.toasts,
        { ...toast, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` },
      ],
    })),
  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
}));
