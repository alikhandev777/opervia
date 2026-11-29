import { PageContainer, PageHeader } from '@erp/ui';
import { useState } from 'react';
import { useCan } from '../../../shared/session.tsx';
import { GrniMatching } from './grni-matching.tsx';
import { PurchasingPage } from './purchasing-page.tsx';
import { VendorPayables } from './vendor-payables.tsx';

type View = 'documents' | 'grni' | 'payables';

/** Purchasing workspace: documents, unmatched GRNI and vendor payables. */
export function PurchasingHome() {
  const [view, setView] = useState<View>('documents');
  const canPayables = useCan('accounting.open_item.read');
  const tabs: { id: View; label: string }[] = [
    { id: 'documents', label: 'Documents' },
    { id: 'grni', label: 'Uninvoiced receipts' },
    ...(canPayables ? [{ id: 'payables' as const, label: 'Vendor payables' }] : []),
  ];
  const nav = (
    <div role="tablist" aria-label="Purchasing views" className="mb-4 flex gap-1 border-b">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={view === t.id}
          className={`-mb-px border-b-2 px-3 py-2 text-sm ${view === t.id ? 'border-primary font-medium' : 'border-transparent text-muted-foreground'}`}
          onClick={() => setView(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
  if (view === 'documents') return <PurchasingPage nav={nav} />;
  return (
    <PageContainer>
      {nav}
      <PageHeader
        title={view === 'grni' ? 'Uninvoiced receipts' : 'Vendor payables'}
        description={
          view === 'grni'
            ? 'Goods received but not yet invoiced. Match one supplier invoice across several receipts.'
            : 'Supplier invoices and vendor credits from the AP subledger. Payments arrive with treasury.'
        }
      />
      {view === 'grni' ? <GrniMatching /> : <VendorPayables />}
    </PageContainer>
  );
}
