import { Card } from '../components/ui/Card.js';
import { EmptyState } from '../components/ui/States.js';

export function ModulePendingPage({ title, description }: { title: string; description: string }) {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-fg">{title}</h1>
      <Card>
        <EmptyState title={`${title} Ready for Upcoming Phase`} description={description} />
      </Card>
    </div>
  );
}
