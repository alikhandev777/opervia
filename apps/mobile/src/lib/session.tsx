import { createContext, useContext } from 'react';
import type { SessionInfo } from '@erp/contracts';

export const SessionContext = createContext<SessionInfo | null>(null);
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error('Session required');
  return session;
}
export function useCan(permission: string) {
  return useSession().permissions.includes(permission);
}
