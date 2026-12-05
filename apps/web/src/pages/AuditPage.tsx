import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Card } from '../components/ui/Card.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';

export function AuditPage() {
  const auditQuery = useQuery({
    queryKey: ['audit'],
    queryFn: () => apiClient.getAudit(100),
  });

  if (auditQuery.isLoading) return <Skeleton className="h-64" />;
  if (auditQuery.isError) {
    return (
      <ErrorState message={auditQuery.error.message} onRetry={() => void auditQuery.refetch()} />
    );
  }

  const entries = auditQuery.data?.entries ?? [];

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-fg">Audit Log</h1>
      <Card description="Every system, agent, and user action recorded with redacted secrets.">
        {entries.length === 0 ? (
          <EmptyState
            title="No audit events yet"
            description="Actions such as logins, runs, approvals, and provider updates appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-fg-muted">
                  <th className="py-2 pr-3">Timestamp</th>
                  <th className="py-2 pr-3">Actor</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Target</th>
                  <th className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border font-mono">
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap py-2 pr-3 text-fg-muted">
                      {new Date(e.ts).toLocaleString()}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge variant="neutral">{e.actor}</Badge>
                    </td>
                    <td className="py-2 pr-3 font-medium text-fg">{e.action}</td>
                    <td className="py-2 pr-3 text-fg-muted">{e.target}</td>
                    <td className="max-w-xs truncate py-2 text-fg-muted">
                      {JSON.stringify(e.payload)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
