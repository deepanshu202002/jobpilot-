import { ArrowRight, CheckCircle2, Lock, MessageSquare, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AmbientBackdrop } from '../components/AmbientBackdrop.js';
import { BrandLogo } from '../components/BrandLogo.js';
import { Button } from '../components/ui/Button.js';

/**
 * Public Landing Page (/welcome).
 * MotionSites drop-in slot: docs/design/motionsites/landing.md
 */
export function LandingPage() {
  return (
    <AmbientBackdrop>
      <div className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center gap-12 px-6 py-16">
        <div className="max-w-2xl space-y-5">
          <BrandLogo size={32} />
          <div className="inline-flex items-center gap-2 rounded-pill border border-border bg-surface/80 px-3 py-1 text-xs font-medium text-fg-muted backdrop-blur">
            <Sparkles className="h-3.5 w-3.5 text-accent" />
            <span>Powered by MyPiAgent</span>
          </div>
          <h1 className="text-4xl font-bold tracking-tight text-fg sm:text-5xl">
            One calm assistant for discovery, tailoring, and applications.
          </h1>
          <p className="text-base leading-relaxed text-fg-muted">
            Built local-first to protect your credentials, keep resumes strictly grounded in real
            facts, and let you review or steer everything from iMessage or this dashboard.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link to="/">
              <Button size="lg">
                Open Dashboard
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link to="/setup">
              <Button variant="secondary" size="lg">
                Run Setup Wizard
              </Button>
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {[
            {
              icon: MessageSquare,
              title: 'Natural iMessage flow',
              desc: 'Short structured digests, plain-English replies, and zero spammy confirmation codes.',
            },
            {
              icon: CheckCircle2,
              title: 'Fact-grounded tailoring',
              desc: 'Every resume bullet and cover letter line links back to confirmed facts only.',
            },
            {
              icon: Lock,
              title: 'Private credential vault',
              desc: 'Encrypted on your PC with AES-256-GCM; passwords never reach the AI model.',
            },
          ].map((f) => {
            const Icon = f.icon;
            return (
              <div
                key={f.title}
                className="rounded-lg border border-border bg-surface/85 p-5 shadow-sm backdrop-blur"
              >
                <Icon className="mb-3 h-5 w-5 text-accent" />
                <h2 className="text-sm font-semibold text-fg">{f.title}</h2>
                <p className="mt-1 text-xs leading-relaxed text-fg-muted">{f.desc}</p>
              </div>
            );
          })}
        </div>
      </div>
    </AmbientBackdrop>
  );
}
