import { create } from 'zustand';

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
  theme: 'light' | 'dark';
  sidebarCollapsed: boolean;
  wizardStep: number;
  logs: LogLine[];
  toasts: ToastMessage[];
  toggleTheme: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setWizardStep: (step: number) => void;
  pushLog: (line: Omit<LogLine, 'id'>) => void;
  clearLogs: () => void;
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
}

const initialTheme =
  typeof window !== 'undefined' && window.localStorage.getItem('jobpilot_theme') === 'dark'
    ? 'dark'
    : 'light';

export const useUiStore = create<UiState>((set) => ({
  theme: initialTheme,
  sidebarCollapsed: false,
  wizardStep: 0,
  logs: [],
  toasts: [],
  toggleTheme: () =>
    set((state) => {
      const next = state.theme === 'light' ? 'dark' : 'light';
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jobpilot_theme', next);
        document.documentElement.classList.toggle('dark', next === 'dark');
      }
      return { theme: next };
    }),
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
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
