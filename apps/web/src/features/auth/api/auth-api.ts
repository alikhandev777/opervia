import { useLogin, useLogout, useSwitchSessionContext } from '@erp/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { resetClientState } from '../../../shared/api-client.ts';
import { sessionQueryKey } from '../../../shared/session.tsx';

/** Login: the session (and therefore the CSRF binding) changes, so all client state resets. */
export function useLoginCommand() {
  const queryClient = useQueryClient();
  return useLogin({
    mutation: {
      onSuccess: (session) => {
        resetClientState(queryClient);
        queryClient.setQueryData(sessionQueryKey, session);
      },
    },
  });
}

export function useLogoutCommand() {
  const queryClient = useQueryClient();
  return useLogout({ mutation: { onSuccess: () => resetClientState(queryClient) } });
}

/** Scope switch: private data of the previous organization/branch must never be shown again. */
export function useSwitchContextCommand() {
  const queryClient = useQueryClient();
  return useSwitchSessionContext({
    mutation: {
      onSuccess: (session) => {
        queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== sessionQueryKey[0] });
        queryClient.getMutationCache().clear();
        queryClient.setQueryData(sessionQueryKey, session);
      },
    },
  });
}
