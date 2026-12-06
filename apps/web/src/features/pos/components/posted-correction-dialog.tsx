import { Button, Dialog, DialogContent, FormField, Input } from '@erp/ui';
import { useRef, useState } from 'react';

interface PostedCorrectionDialogProps {
  documentNumber: string;
  cashAmount: string;
  isReturn: boolean;
  replacement: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
  restoreFocus: () => void;
}

export function PostedCorrectionDialog({
  documentNumber,
  cashAmount,
  isReturn,
  replacement,
  onCancel,
  onConfirm,
  restoreFocus,
}: PostedCorrectionDialogProps) {
  const [reason, setReason] = useState('');
  const [cashConfirmed, setCashConfirmed] = useState(false);
  const reasonInput = useRef<HTMLInputElement>(null);
  const documentType = isReturn ? 'return' : 'sale';
  const action = replacement ? 'Update' : 'Delete';

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        title={`${action} ${documentType} ${documentNumber}?`}
        description={
          isReturn
            ? 'Reversing this return removes the returned items from stock and records the cash you recovered.'
            : 'Reversing this sale puts the sold items back in stock and records the cash you refunded.'
        }
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          reasonInput.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        {replacement && (
          <p className="text-sm">
            The original is reversed as soon as you confirm. Edit the replacement draft, then save
            it to post the corrected {documentType}.
          </p>
        )}
        <FormField label="Correction reason" hint="3 to 300 characters">
          {(field) => (
            <Input
              {...field}
              ref={reasonInput}
              maxLength={300}
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </FormField>
        <label className="flex items-start gap-3 rounded-md border bg-muted/40 p-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-primary"
            checked={cashConfirmed}
            onChange={(event) => setCashConfirmed(event.target.checked)}
          />
          <span>
            I have {isReturn ? 'recovered' : 'refunded'} <strong>{cashAmount}</strong> in cash.
          </span>
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!cashConfirmed || reason.trim().length < 3}
            onClick={() => onConfirm(reason.trim())}
          >
            {replacement ? 'Reverse and open draft' : `Reverse ${documentType}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
