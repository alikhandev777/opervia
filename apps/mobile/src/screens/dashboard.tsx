import { useTheme } from '../theme.tsx';
import { useGetDashboard } from '@erp/api-client';
import { Pressable, Modal, Text, View } from 'react-native';
import { useState } from 'react';
import { ArrowUpRight, RefreshCw, TrendingUp } from 'lucide-react-native';
import { amount } from '../lib/format.ts';
import { useSession } from '../lib/session.tsx';
import { Button, Card, QueryState } from '../ui.tsx';

export function DashboardScreen({
  navigate,
}: {
  navigate: (screen: string, report?: string) => void;
}) {
  const { s, colors } = useTheme();
  const [selected, setSelected] = useState<{ label: string; value: string; key: string } | null>(
    null,
  );
  const session = useSession();
  const query = useGetDashboard();
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View>
          <Text style={s.title}>Dashboard</Text>
          <Text style={s.muted}>{query.data?.asOf ?? 'Overview'}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh dashboard"
          disabled={query.isFetching}
          onPress={() => void query.refetch()}
          style={{ padding: 12, borderRadius: 12, backgroundColor: colors.tint }}
        >
          <RefreshCw size={20} color={colors.accent} />
        </Pressable>
      </View>
      <Modal
        visible={!!selected}
        transparent
        animationType="fade"
        onRequestClose={() => setSelected(null)}
      >
        <View style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 24 }}>
          <Card>
            <Text style={s.heading}>{selected?.label}</Text>
            <Text style={[s.title, { color: colors.accent }]}>{selected?.value}</Text>
            <Text style={s.muted}>
              {session.activeBranch?.name ?? 'All branches'} ?{' '}
              {session.activeOrganization?.baseCurrency}
            </Text>
            {selected &&
              ['profitMonth', 'marginMonth', 'cash', 'salesMonth'].includes(selected.key) && (
                <Button
                  title="Open report"
                  onPress={() => {
                    const report =
                      selected.key === 'cash'
                        ? 'cashbook'
                        : selected.key === 'salesMonth'
                          ? 'sales-by-period'
                          : 'profit';
                    setSelected(null);
                    navigate('Reports', report);
                  }}
                />
              )}
            <Button title="Close" onPress={() => setSelected(null)} secondary />
          </Card>
        </View>
      </Modal>
      <QueryState query={query}>
        {query.data && (
          <>
            <View style={[s.row, { alignItems: 'stretch' }]}>
              {query.data.metrics.map((metric) => (
                <View key={metric.key} style={{ width: '47%', flexGrow: 1 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={metric.label}
                    onPress={() => {
                      if (
                        ['salesToday', 'invoicesToday'].includes(metric.key) &&
                        session.permissions.includes('sales.read')
                      )
                        navigate('Sales');
                      else if (
                        metric.key === 'lowStock' &&
                        session.permissions.includes('inventory.read')
                      )
                        navigate('Stock');
                      else
                        setSelected({
                          label: metric.label,
                          value:
                            metric.type === 'percent'
                              ? (metric.value ?? '?') + '%'
                              : amount(metric.value),
                          key: metric.key,
                        });
                    }}
                    style={({ pressed }) => [
                      s.card,
                      { minHeight: 145, height: '100%', opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <TrendingUp size={18} color={colors.accent} />
                      <ArrowUpRight size={16} color={colors.muted} />
                    </View>
                    <Text style={s.muted}>{metric.label}</Text>
                    <Text style={[s.heading, { fontSize: 23 }]}>
                      {metric.type === 'percent' ? `${metric.value ?? '—'}%` : amount(metric.value)}
                    </Text>
                  </Pressable>
                </View>
              ))}
            </View>
            <View style={s.row}>
              {[
                ['Stock', 'inventory.read'],
                ['Sales', 'sales.read'],
                ['Reports', 'reports.operational.read'],
                ['Prices', 'catalog.price.manage'],
                ['Promotions', 'catalog.price.manage'],
              ]
                .filter(([, permission]) => session.permissions.includes(permission!))
                .map(([name]) => (
                  <Button key={name} title={name!} onPress={() => navigate(name!)} secondary />
                ))}
            </View>
            {query.data.salesTrend.length > 0 && (
              <Card>
                <Text style={s.heading}>Recent sales</Text>
                {query.data.salesTrend.map((day) => (
                  <Text key={day.date} style={s.text}>
                    {day.date} · {amount(day.net)} · {day.invoices} invoices
                  </Text>
                ))}
              </Card>
            )}
            <Text style={s.heading}>Needs attention</Text>
            {query.data.alerts.length ? (
              query.data.alerts.map((alert) => (
                <Card key={alert.key}>
                  <Text style={s.muted}>{alert.severity.toUpperCase()}</Text>
                  <Text style={s.text}>{alert.message}</Text>
                </Card>
              ))
            ) : (
              <Text style={s.muted}>No alerts for this workspace.</Text>
            )}
          </>
        )}
      </QueryState>
    </>
  );
}
