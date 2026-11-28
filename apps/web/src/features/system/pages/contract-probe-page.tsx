import type { ContractProbeResult } from '@erp/contracts';
import { Card, CardContent, CardHeader, CardTitle, PageContainer, PageHeader } from '@erp/ui';
import { useState } from 'react';
import { ContractProbeForm } from '../components/contract-probe-form.tsx';

export function ContractProbePage() {
  const [result, setResult] = useState<ContractProbeResult | null>(null);
  return (
    <PageContainer>
      <PageHeader
        title="Contract probe"
        description="Diagnostic for end-to-end contract validation (not available in production)."
      />
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <ContractProbeForm onResult={setResult} />
        <Card aria-live="polite">
          <CardHeader>
            <CardTitle>Server result</CardTitle>
          </CardHeader>
          <CardContent>
            {result ? (
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Line total</dt>
                <dd
                  data-testid="line-total"
                  className="font-mono text-lg font-semibold tabular-nums"
                >
                  {result.currency} {result.lineTotal}
                </dd>
                <dt className="text-muted-foreground">Rounding</dt>
                <dd className="font-mono">
                  {result.rounding} @ {result.scale} dp
                </dd>
                <dt className="text-muted-foreground">Note</dt>
                <dd className="font-mono">
                  {result.note === null ? 'null' : JSON.stringify(result.note)}
                </dd>
                <dt className="text-muted-foreground">Received</dt>
                <dd className="font-mono text-xs">{result.receivedAt}</dd>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">
                Submit the form to see the server-computed result.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
