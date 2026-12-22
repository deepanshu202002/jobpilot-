import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import type { AuditLogEntry } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { DataTable, type DataTableColumn } from '../components/ui/DataTable.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';

export function AuditPage() {
  const [actorFilter, setActorFilter] = useState<string>('all');

  const auditQuery = useQuery({
    queryKey: ['audit'],
    queryFn: () => apiClient.getAudit(200),
  });

  const entries = useMemo(() => auditQuery.data?.entries ?? [], [auditQuery.data]);
  const actors = useMemo(
    () => Array.from(new Set(entries.map((e) => e.actor))).sort(),
    [entries],
  );
  const filteredEntries = useMemo(
    () => (actorFilter === 'all' ? entries : entries.filter((e) => e.actor === actorFilter)),
    [entries, actorFilter],
  );

  if (auditQuery.isLoading) return <Skeleton className="h-64" />;
  if (auditQuery.isError) {
    return (
      <ErrorState message={auditQuery.error.message} onRetry={() => void auditQuery.refetch()} />
    );
  }

  const exportCsv = () => {
    const header = 'timestamp,actor,action,target,payload\n';
    const rows = filteredEntries
      .map((e) =>
        [e.ts, e.actor, e.action, e.target, JSON.stringify(e.payload)]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(','),
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'jobpilot-audit-log.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns: DataTableColumn<AuditLogEntry>[] = [
    {
      id: 'ts',
      header: 'Timestamp',
      sortValue: (e) => e.ts,
      render: (e) => (
        <span className="whitespace-nowrap font-mono text-xs text-fg-muted">
          {new Date(e.ts).toLocaleString()}
        </span>
      ),
    },
    {
      id: 'actor',
      header: 'Actor',
      sortValue: (e) => e.actor,
      render: (e) => <Badge variant="neutral">{e.actor}</Badge>,
    },
    {
      id: 'action',
      header: 'Action',
      sortValue: (e) => e.action,
      render: (e) => <span className="font-mono text-xs font-medium text-fg">{e.action}</span>,
    },
    {
      id: 'target',
      header: 'Target',
      sortValue: (e) => e.target,
      render: (e) => <span className="font-mono text-xs text-fg-muted">{e.target}</span>,
    },
    {
      id: 'details',
      header: 'Details',
      render: (e) => (
        <span className="block max-w-xs truncate font-mono text-xs text-fg-muted">
          {JSON.stringify(e.payload)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-fg">Audit Log</h1>
          <p className="text-xs text-fg-muted">
            Every system, agent, and user action recorded with redacted secrets.
          </p>
        </div>
        {filteredEntries.length > 0 && (
          <Button variant="secondary" size="sm" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
        )}
      </div>

      <Card>
        {entries.length === 0 ? (
          <EmptyState
            title="No audit events yet"
            description="Actions such as logins, runs, approvals, and provider updates appear here."
          />
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {['all', ...actors].map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => setActorFilter(a)}
                  className={`rounded-pill border px-2.5 py-0.5 text-xs font-medium capitalize transition-colors ${
                    actorFilter === a
                      ? 'border-accent bg-accent/12 text-accent'
                      : 'border-border bg-surface text-fg-muted hover:text-fg'
                  }`}
                >
                  {a}
                </button>
              ))}
            </div>
            <DataTable
              rows={filteredEntries}
              columns={columns}
              pageSize={15}
              searchPlaceholder="Search action, target, or payload..."
              searchText={(e) => `${e.actor} ${e.action} ${e.target} ${JSON.stringify(e.payload)}`}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
