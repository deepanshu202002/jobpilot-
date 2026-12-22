import { describe, expect, it } from 'vitest';
import { resolveEffectiveTheme, useUiStore } from '../store/ui.js';

describe('Phase 1: Design System Store & Theme Tokens', () => {
  it('resolves light/dark/system themes and toggles cleanly', () => {
    expect(resolveEffectiveTheme('light')).toBe('light');
    expect(resolveEffectiveTheme('dark')).toBe('dark');
    expect(['light', 'dark']).toContain(resolveEffectiveTheme('system'));

    useUiStore.getState().setTheme('dark');
    expect(useUiStore.getState().theme).toBe('dark');

    useUiStore.getState().toggleTheme();
    expect(useUiStore.getState().theme).toBe('light');

    useUiStore.getState().setTheme('system');
    expect(useUiStore.getState().theme).toBe('system');
  });

  it('persists global reduceAnimations flag', () => {
    useUiStore.getState().setReduceAnimations(true);
    expect(useUiStore.getState().reduceAnimations).toBe(true);

    useUiStore.getState().setReduceAnimations(false);
    expect(useUiStore.getState().reduceAnimations).toBe(false);
  });
});
