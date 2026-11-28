import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DataTable, type DataTableColumn } from './data-table.tsx';

interface Row {
  id: string;
  code: string;
  amount: string;
}
const columns: DataTableColumn<Row>[] = [
  { id: 'code', header: 'Code', cell: (r) => r.code },
  { id: 'amount', header: 'Amount', cell: (r) => r.amount, align: 'right' },
];
const rows: Row[] = [
  { id: 'a', code: '1000', amount: '10.00' },
  { id: 'b', code: '2000', amount: '20.00' },
];

describe('DataTable', () => {
  it('renders a labelled table with headers and cells', () => {
    render(<DataTable label="Accounts" columns={columns} rows={rows} getRowId={(r) => r.id} />);
    const table = screen.getByRole('table', { name: 'Accounts' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Code', 'Amount']);
    expect(within(table).getByText('20.00').className).toContain('text-right');
  });

  it('shows the empty message', () => {
    render(
      <DataTable
        label="Accounts"
        columns={columns}
        rows={[]}
        getRowId={(r) => r.id}
        emptyMessage="Nothing here"
      />,
    );
    expect(screen.getByText('Nothing here')).toBeTruthy();
  });

  it('activates rows with the keyboard', async () => {
    const onRowClick = vi.fn();
    render(
      <DataTable
        label="Accounts"
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        onRowClick={onRowClick}
      />,
    );
    const row = screen.getByText('2000').closest('tr') as HTMLElement;
    row.focus();
    await userEvent.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenCalledWith(rows[1]);
  });

  it('pages through server-side results', async () => {
    const onPageChange = vi.fn();
    render(
      <DataTable
        label="Accounts"
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        pagination={{ page: 1, pageSize: 2, total: 5, onPageChange }}
      />,
    );
    expect(screen.getByText(/Page 1 of 3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous page' }).hasAttribute('disabled')).toBe(
      true,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});
