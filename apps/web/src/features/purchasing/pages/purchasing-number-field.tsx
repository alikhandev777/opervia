import { useGetNextPurchasingNumber } from '@erp/api-client';
import type { GetNextPurchasingNumberDocumentType } from '@erp/contracts';
import { FormField, Input } from '@erp/ui';

type Props = {
  documentType: GetNextPurchasingNumberDocumentType;
  businessDate: string;
  /** Undefined for new forms, null for an older draft awaiting allocation. */
  savedNumber?: string | null;
};

export function PurchasingNumberField({ documentType, businessDate, savedNumber }: Props) {
  const isNew = savedNumber === undefined;
  const preview = useGetNextPurchasingNumber(
    { documentType, businessDate },
    { query: { enabled: isNew && !!businessDate, staleTime: 0 } },
  );
  const value = isNew ? preview.data?.documentNumber : savedNumber;
  return (
    <>
      <FormField label={documentType === 'GOODS_RECEIPT' ? 'GRN no.' : 'PO no.'}>
        {(control) => (
          <Input
            {...control}
            readOnly
            tabIndex={-1}
            className="bg-muted font-mono"
            value={value ?? ''}
            placeholder={isNew && preview.isFetching ? 'Loading…' : 'Awaiting number'}
            title={isNew ? 'Preview. The number is assigned on first save.' : undefined}
          />
        )}
      </FormField>
      {isNew && preview.isError && (
        <p role="status" className="text-sm text-muted-foreground">
          Number preview unavailable. Saving will assign the number.
        </p>
      )}
    </>
  );
}
