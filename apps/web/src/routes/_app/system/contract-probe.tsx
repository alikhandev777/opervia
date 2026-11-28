import { createFileRoute, notFound } from '@tanstack/react-router';
import { ContractProbePage } from '../../../features/system/index.ts';

export const Route = createFileRoute('/_app/system/contract-probe')({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: ContractProbePage,
});
