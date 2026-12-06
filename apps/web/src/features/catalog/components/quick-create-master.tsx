import { useCreateBrand, useCreateCategory, useCreateVendor } from '@erp/api-client';
import { Button, Dialog, DialogContent, FormField, Input } from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths } from '../../../shared/session.tsx';

export type QuickMasterKind = 'category' | 'brand' | 'vendor';

const LABEL: Record<QuickMasterKind, string> = { category: 'category', brand: 'brand', vendor: 'vendor' };
const LIST_PATH: Record<QuickMasterKind, string> = { category: '/categories', brand: '/brands', vendor: '/vendors' };
const CODE_PATTERN: Record<QuickMasterKind, RegExp> = {
  category: /^[A-Z0-9][A-Z0-9_.-]{0,31}$/,
  brand: /^[A-Z0-9][A-Z0-9_.-]{0,31}$/,
  vendor: /^[A-Z0-9][A-Z0-9_-]{0,31}$/,
};

/** "Dove Care & Co." → "DOVE-CARE-CO": a valid master code suggested from the name. */
export function codeFromName(name: string) {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
}

/**
 * A "+" button placed beside a master drop-down. It opens a short form (name and code) and,
 * once the record is created, selects it in the drop-down through `onCreated`.
 */
export function QuickCreateButton({ kind, disabled, onCreated }: {
  kind: QuickMasterKind;
  disabled?: boolean;
  onCreated: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="outline" size="icon" disabled={disabled} aria-label={`New ${LABEL[kind]}`}
        title={`New ${LABEL[kind]}`} onClick={() => setOpen(true)}>
        <Plus aria-hidden="true" />
      </Button>
      <DialogContent title={`New ${LABEL[kind]}`} className="max-w-md">
        {open && (
          <QuickCreateForm kind={kind} onCancel={() => setOpen(false)}
            onCreated={(id) => { setOpen(false); onCreated(id); }} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function QuickCreateForm({ kind, onCancel, onCreated }: {
  kind: QuickMasterKind;
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const category = useCreateCategory();
  const brand = useCreateBrand();
  const vendor = useCreateVendor();
  const [name, setName] = useState('');
  /** Null while the code still follows the name; set once the user types their own. */
  const [ownCode, setOwnCode] = useState<string | null>(null);
  const [error, setError] = useState('');
  const pending = category.isPending || brand.isPending || vendor.isPending;
  const code = ownCode ?? codeFromName(name);
  const codeValid = code === '' ? kind === 'vendor' : CODE_PATTERN[kind].test(code);

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed || !codeValid || pending) return;
    setError('');
    try {
      const created =
        kind === 'category'
          ? await category.mutateAsync({ data: { code, name: trimmed, parentId: null } })
          : kind === 'brand'
            ? await brand.mutateAsync({ data: { code, name: trimmed } })
            : await vendor.mutateAsync({ data: { name: trimmed, ...(code ? { code } : {}) } });
      await invalidatePaths(queryClient, [LIST_PATH[kind]]);
      onCreated(created.id);
    } catch (e) {
      setError(problemMessage(e));
    }
  }

  return (
    // A separate form: the dialog renders in a portal, so Enter here never submits the product form.
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void submit(); }}>
      <FormField label="Name">
        {(c) => <Input {...c} autoFocus required maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}
      </FormField>
      <FormField label="Code" hint={kind === 'vendor' ? 'Leave blank to number it automatically' : 'Letters, digits, - _ . (filled from the name)'}
        {...(!codeValid && code ? { error: 'Use capital letters, digits and - _ only, starting with a letter or digit' } : {})}>
        {(c) => (
          <Input {...c} className="font-mono" maxLength={32} autoComplete="off" value={code}
            onChange={(e) => setOwnCode(e.target.value.toUpperCase())} />
        )}
      </FormField>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={!name.trim() || !codeValid || pending}>{pending ? 'Creating…' : `Create ${LABEL[kind]}`}</Button>
      </div>
    </form>
  );
}
