import { useEffect, useState, type ReactNode } from 'react';
import { useUiStore } from '../store/ui.js';

/**
 * Lightweight Aurora-inspired ambient backdrop strictly for Login, Onboarding, and Landing.
 * Pauses automatically when the tab is hidden or reduced motion is enabled.
 * Drop-in slot for React Bits Aurora/DarkVeil or MotionSites prompts (docs/design/motionsites/*.md).
 */
export function AmbientBackdrop({ children }: { children: ReactNode }) {
  const reduceAnimations = useUiStore((s) => s.reduceAnimations);
  const [hidden, setHidden] = useState(
    typeof document !== 'undefined' ? document.hidden : false,
  );

  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const paused = reduceAnimations || hidden;

  return (
    <div className="relative min-h-screen overflow-hidden bg-bg text-fg">
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-slow ${
          paused ? 'opacity-40' : 'opacity-80'
        }`}
      >
        <div
          className={`absolute -left-24 -top-24 h-96 w-96 rounded-full bg-accent/15 blur-3xl ${
            paused ? '' : 'animate-pulse [animation-duration:8s]'
          }`}
        />
        <div
          className={`absolute -bottom-24 -right-24 h-[28rem] w-[28rem] rounded-full bg-info/15 blur-3xl ${
            paused ? '' : 'animate-pulse [animation-duration:10s]'
          }`}
        />
      </div>
      <div className="relative z-10">{children}</div>
    </div>
  );
}
