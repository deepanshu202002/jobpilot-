import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Columns, Search } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from './Button.js';
import { Checkbox } from './Checkbox.js';
import { Popover } from './Popover.js';

export interface DataTableColumn<T> {
  id: string;
  header: string;
  render: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number;
  defaultHidden?: boolean;
  className?: string;
}

export function DataTable<T extends { id: string }>({
  rows,
  columns,
  pageSize = 10,
  searchPlaceholder = 'Filter rows...',
  searchText,
  selectable = false,
  selectedIds,
  onSelectedIdsChange,
  emptyState,
  toolbarExtras,
  className = '',
}: {
  rows: readonly T[];
  columns: readonly DataTableColumn<T>[];
  pageSize?: number;
  searchPlaceholder?: string;
  searchText?: (row: T) => string;
  selectable?: boolean;
  selectedIds?: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  emptyState?: ReactNode;
  toolbarExtras?: ReactNode;
  className?: string;
}) {
  const [query, setQuery] = useState('');
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(0);
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(
    () => new Set(columns.filter((c) => c.defaultHidden).map((c) => c.id)),
  );

  const visibleColumns = columns.filter((c) => !hiddenCols.has(c.id));

  const processed = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = q && searchText ? rows.filter((r) => searchText(r).toLowerCase().includes(q)) : [...rows];
    if (sortCol) {
      const col = columns.find((c) => c.id === sortCol);
      if (col?.sortValue) {
        list = [...list].sort((a, b) => {
          const av = col.sortValue!(a);
          const bv = col.sortValue!(b);
          const cmp =
            typeof av === 'number' && typeof bv === 'number'
              ? av - bv
              : String(av).localeCompare(String(bv));
          return sortDir === 'asc' ? cmp : -cmp;
        });
      }
    }
    return list;
  }, [rows, query, searchText, sortCol, sortDir, columns]);

  const totalPages = Math.max(1, Math.ceil(processed.length / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = processed.slice(safePage * pageSize, safePage * pageSize + pageSize);

  const selectedSet = new Set(selectedIds ?? []);
  const allOnPageSelected =
    pageRows.length > 0 && pageRows.every((r) => selectedSet.has(r.id));

  const toggleAllOnPage = () => {
    if (!onSelectedIdsChange) return;
    if (allOnPageSelected) {
      const next = (selectedIds ?? []).filter((id) => !pageRows.some((r) => r.id === id));
      onSelectedIdsChange(next);
    } else {
      const next = Array.from(new Set([...(selectedIds ?? []), ...pageRows.map((r) => r.id)]));
      onSelectedIdsChange(next);
    }
  };

  const toggleRow = (id: string) => {
    if (!onSelectedIdsChange) return;
    onSelectedIdsChange(
      selectedSet.has(id) ? (selectedIds ?? []).filter((x) => x !== id) : [...(selectedIds ?? []), id],
    );
  };

  const toggleSort = (colId: string) => {
    if (sortCol === colId) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(colId);
      setSortDir('asc');
    }
  };

  const toggleColumn = (colId: string) => {
    setHiddenCols((prev) => {
      const next = new Set(prev);
      if (next.has(colId)) next.delete(colId);
      else next.add(colId);
      return next;
    });
  };

  return (
    <div className={`space-y-3 ${className}`}>
      {(searchText || toolbarExtras || columns.length > 2) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {searchText ? (
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-muted" />
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
                placeholder={searchPlaceholder}
                className="h-9 w-full rounded-sm border border-border bg-surface pl-8 pr-3 text-sm text-fg placeholder:text-fg-muted focus:border-border-strong focus:outline-none"
              />
            </div>
          ) : (
            <div />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {toolbarExtras}
            <Popover
              trigger={
                <Button variant="secondary" size="sm" type="button">
                  <Columns className="h-3.5 w-3.5" />
                  Columns
                </Button>
              }
            >
              <div className="space-y-2">
                <div className="text-xs font-semibold text-fg">Toggle columns</div>
                {columns.map((col) => (
                  <Checkbox
                    key={col.id}
                    label={col.header}
                    checked={!hiddenCols.has(col.id)}
                    onChange={() => toggleColumn(col.id)}
                  />
                ))}
              </div>
            </Popover>
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="bg-surface-muted text-xs font-semibold text-fg-muted">
            <tr>
              {selectable && (
                <th className="w-10 px-3 py-2.5">
                  <Checkbox
                    aria-label="Select all visible rows"
                    checked={allOnPageSelected}
                    onChange={toggleAllOnPage}
                  />
                </th>
              )}
              {visibleColumns.map((col) => (
                <th key={col.id} className={`whitespace-nowrap px-3 py-2.5 ${col.className ?? ''}`}>
                  {col.sortValue ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(col.id)}
                      className="inline-flex items-center gap-1 hover:text-fg"
                    >
                      <span>{col.header}</span>
                      {sortCol === col.id &&
                        (sortDir === 'asc' ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : (
                          <ArrowDown className="h-3 w-3" />
                        ))}
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {pageRows.length === 0 ? (
              <tr>
                <td
                  colSpan={visibleColumns.length + (selectable ? 1 : 0)}
                  className="px-4 py-8 text-center text-xs text-fg-muted"
                >
                  {emptyState ?? 'No matching rows.'}
                </td>
              </tr>
            ) : (
              pageRows.map((row) => (
                <tr key={row.id} className="hover:bg-surface-muted/40">
                  {selectable && (
                    <td className="px-3 py-2.5">
                      <Checkbox
                        aria-label={`Select row ${row.id}`}
                        checked={selectedSet.has(row.id)}
                        onChange={() => toggleRow(row.id)}
                      />
                    </td>
                  )}
                  {visibleColumns.map((col) => (
                    <td key={col.id} className={`px-3 py-2.5 align-middle ${col.className ?? ''}`}>
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {processed.length > pageSize && (
        <div className="flex items-center justify-between text-xs text-fg-muted">
          <span className="tabular-nums">
            Showing {safePage * pageSize + 1}–{Math.min(processed.length, (safePage + 1) * pageSize)}{' '}
            of {processed.length}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
