import { useTheme } from '../theme.tsx';
import { useListTransactionNotifications } from '@erp/api-client';
import { useState } from 'react';
import { Text } from 'react-native';
import { presetRange, todayIn, validRange } from '../lib/format.ts';
import { useSession } from '../lib/session.tsx';
import { Card, Pagination, QueryState, RangePicker } from '../ui.tsx';

export function NotificationsScreen() {
  const { s } = useTheme();
  const session = useSession();
  const today = todayIn(session.activeOrganization?.timezone);
  const [range, setRange] = useState(() => presetRange(today, 'daily'));
  const [page, setPage] = useState(1);
  const query = useListTransactionNotifications(
    { ...range, page, pageSize: 25 },
    { query: { enabled: validRange(range), refetchInterval: 2000 } },
  );
  return (
    <>
      <Text style={s.title}>Notifications</Text>
      <RangePicker
        today={today}
        value={range}
        onChange={(value) => {
          setRange(value);
          setPage(1);
        }}
      />
      {validRange(range) && (
        <QueryState query={query}>
          {query.data?.items.map((item) => (
            <Card key={item.id}>
              <Text style={s.muted}>{item.category}</Text>
              <Text style={s.heading}>{item.title}</Text>
              <Text style={s.muted}>
                {new Intl.DateTimeFormat(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: session.activeOrganization?.timezone,
                }).format(new Date(item.occurredAt))}
              </Text>
            </Card>
          ))}
          {!query.data?.items.length && (
            <Text style={s.muted}>No notifications in this period.</Text>
          )}
          <Pagination page={page} total={query.data?.total ?? 0} onChange={setPage} />
        </QueryState>
      )}
    </>
  );
}
