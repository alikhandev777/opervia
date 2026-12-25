import { useTheme } from '../theme.tsx';
import { useListSalesInvoices, useListSalesReturns } from '@erp/api-client';
import { useState } from 'react';
import { Text } from 'react-native';
import { label, amount, presetRange, todayIn, validRange } from '../lib/format.ts';
import { useSession } from '../lib/session.tsx';
import { Card, Field, Pagination, QueryState, RangePicker, Select } from '../ui.tsx';

export function SalesScreen() {
  const { s } = useTheme();
  const session = useSession();
  const today = todayIn(session.activeOrganization?.timezone);
  const [range, setRange] = useState(() => presetRange(today, 'daily'));
  const [view, setView] = useState('sales');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const params = { ...range, q: search.trim() || undefined, page, pageSize: 25 };
  const sales = useListSalesInvoices(params, {
    query: { enabled: view === 'sales' && validRange(range) },
  });
  const returns = useListSalesReturns(params, {
    query: { enabled: view === 'returns' && validRange(range) },
  });
  return (
    <>
      <Text style={s.title}>Sales and returns</Text>
      <Select
        label="View"
        value={view}
        onChange={(v) => {
          setView(v);
          setPage(1);
        }}
        options={[
          { value: 'sales', label: 'Sales invoices' },
          { value: 'returns', label: 'Sales returns' },
        ]}
      />
      <RangePicker
        today={today}
        value={range}
        onChange={(v) => {
          setRange(v);
          setPage(1);
        }}
      />
      <Field
        label="Search documents"
        value={search}
        onChangeText={(v) => {
          setSearch(v);
          setPage(1);
        }}
        maxLength={100}
      />
      {validRange(range) &&
        (view === 'sales' ? (
          <QueryState query={sales}>
            {sales.data?.items.map((invoice) => (
              <Card key={invoice.id}>
                <Text style={s.heading}>{invoice.documentNumber}</Text>
                <Text style={s.muted}>
                  {invoice.businessDate} · {label(invoice.channel)}
                </Text>
                <Text style={s.text}>{invoice.customerName}</Text>
                <Text style={s.heading}>Total {amount(invoice.grossTotal)}</Text>
                <Text style={s.text}>
                  Paid {amount(invoice.paidTotal)} · Credit {amount(invoice.creditAmount)}
                </Text>
                <Text style={s.muted}>Returns: {label(invoice.returnStatus)}</Text>
              </Card>
            ))}
            {!sales.data?.items.length && <Text style={s.muted}>No sales in this date range.</Text>}
            <Pagination page={page} total={sales.data?.total ?? 0} onChange={setPage} />
          </QueryState>
        ) : (
          <QueryState query={returns}>
            {returns.data?.items.map((item) => (
              <Card key={item.id}>
                <Text style={s.heading}>{item.documentNumber}</Text>
                <Text style={s.muted}>
                  {item.businessDate} · {label(item.kind)}
                </Text>
                <Text style={s.text}>{item.customerName}</Text>
                <Text style={s.text}>
                  Original invoice: {item.invoiceNumber ?? 'Standalone return'}
                </Text>
                <Text style={s.heading}>Return {amount(item.grossTotal)}</Text>
                <Text style={s.text}>Refund {amount(item.refundTotal)}</Text>
              </Card>
            ))}
            {!returns.data?.items.length && (
              <Text style={s.muted}>No returns in this date range.</Text>
            )}
            <Pagination page={page} total={returns.data?.total ?? 0} onChange={setPage} />
          </QueryState>
        ))}
    </>
  );
}
