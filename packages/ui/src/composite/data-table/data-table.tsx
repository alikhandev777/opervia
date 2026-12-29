import { createColumnHelper, type RowData, tableFeatures, useTable } from '@tanstack/react-table';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { cn } from '../../lib/cn.ts';
import { Button } from '../../primitives/button.tsx';
import { Skeleton } from '../../primitives/primitives.tsx';

export interface DataTableColumn<T extends RowData> {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right' | 'center';
  className?: string;
}

export interface DataTablePagination {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
}

export interface DataTableProps<T extends RowData> {
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  getRowId: (row: T) => string;
  /** Accessible table name. */
  label: string;
  loading?: boolean;
  emptyMessage?: ReactNode;
  pagination?: DataTablePagination;
  onRowClick?: (row: T) => void;
  footer?: ReactNode;
  /** Draw vertical dividers between columns. */
  columnBorders?: boolean;
}

const features = tableFeatures({});
const alignClass = { left: 'text-left', right: 'text-right', center: 'text-center' } as const;

/**
 * Presentational table on TanStack Table v9 with server-side pagination controls. Rows and page
 * state come from props (no data fetching here). Clickable rows are keyboard accessible.
 */
export function DataTable<T extends RowData>({
  columns,
  rows,
  getRowId,
  label,
  loading = false,
  emptyMessage = 'No records.',
  pagination,
  onRowClick,
  footer,
  columnBorders = false,
}: DataTableProps<T>) {
  const divider = columnBorders ? 'border-l first:border-l-0' : undefined;
  const helper = useMemo(() => createColumnHelper<typeof features, T>(), []);
  const columnDefs = useMemo(
    () =>
      helper.columns(
        columns.map((c) =>
          helper.display({
            id: c.id,
            header: () => c.header,
            cell: ({ row }) => c.cell(row.original),
          }),
        ),
      ),
    [columns, helper],
  );
  const data = useMemo(() => [...rows], [rows]);
  const table = useTable({ features, columns: columnDefs, data, getRowId: (row) => getRowId(row) });
  const byId = new Map(columns.map((c) => [c.id, c]));
  const pageCount = pagination ? Math.max(1, Math.ceil(pagination.total / pagination.pageSize)) : 1;

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="overflow-x-auto">
        <table
          className="w-full border-collapse text-sm"
          aria-label={label}
          aria-busy={loading || undefined}
        >
          <thead className="bg-muted/60 text-xs uppercase tracking-wide text-muted-foreground">
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header) => {
                  const col = byId.get(header.column.id);
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      className={cn(
                        'px-3 py-2 font-medium',
                        divider,
                        alignClass[col?.align ?? 'left'],
                        col?.className,
                      )}
                    >
                      {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 3 }, (_, i) => (
                <tr key={`loading-${i}`} className="border-t">
                  <td colSpan={columns.length} className="px-3 py-2">
                    <Skeleton className="h-5 w-full" />
                  </td>
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr className="border-t">
                <td
                  colSpan={columns.length}
                  className="px-3 py-8 text-center text-muted-foreground"
                >
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  className={cn(
                    'border-t',
                    onRowClick && 'cursor-pointer hover:bg-muted/50 focus-visible:bg-muted/50',
                  )}
                  {...(onRowClick
                    ? {
                        tabIndex: 0,
                        onClick: () => onRowClick(row.original),
                        onKeyDown: (e: React.KeyboardEvent) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onRowClick(row.original);
                          }
                        },
                      }
                    : {})}
                >
                  {row.getAllCells().map((cell) => {
                    const col = byId.get(cell.column.id);
                    return (
                      <td
                        key={cell.id}
                        className={cn(
                          'px-3 py-(--table-cell-padding) align-middle',
                          divider,
                          alignClass[col?.align ?? 'left'],
                          col?.className,
                        )}
                      >
                        <table.FlexRender cell={cell} />
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
          {footer ? <tfoot className="border-t-2 bg-muted/40 font-medium">{footer}</tfoot> : null}
        </table>
      </div>
      {pagination && pagination.total > pagination.pageSize ? (
        <nav
          aria-label={`${label} pagination`}
          className="flex items-center justify-between border-t px-3 py-2 text-sm"
        >
          <span className="text-muted-foreground">
            Page {pagination.page} of {pageCount} · {pagination.total} records
          </span>
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              disabled={pagination.page <= 1}
              onClick={() => pagination.onPageChange(pagination.page - 1)}
              aria-label="Previous page"
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={pagination.page >= pageCount}
              onClick={() => pagination.onPageChange(pagination.page + 1)}
              aria-label="Next page"
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </nav>
      ) : null}
    </div>
  );
}
