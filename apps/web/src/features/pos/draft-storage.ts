import type { PosCheckoutRequest, SaleLineInput, TenderInput } from '@erp/contracts';
import { FinalizePosCheckoutBody } from '@erp/contracts/zod';

export type CartLine = SaleLineInput & { label: string; key: string; catalogPrice?: string | null };
export type DraftPaymentMode = TenderInput['method'] | 'CREDIT' | 'SPLIT';
export type PosDraft = {
  returnMode?: boolean;
  returnInvoiceId?: string;
  returnInvoiceNumber?: string;
  cart: CartLine[];
  customerId: string;
  salesperson: string;
  exchangeReturnId: string;
  discount: string;
  notes: string;
  heldId: string | null;
  heldRevision?: string | null;
  label: string;
  paymentMode: DraftPaymentMode;
  pending: PosCheckoutRequest | null;
};

// Same-tab storage survives refresh but is not an invoice, a reservation or a payment authority.
// Only identifiers, draft inputs and an in-flight command (including confirmed payment references)
// are stored. Never store authentication tokens or card numbers. The server revalidates all input.
export function readDraft(key: string, warehouseId: string): PosDraft | null {
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as PosDraft;
    if (
      !d ||
      (d.returnMode !== undefined && typeof d.returnMode !== 'boolean') ||
      (d.returnInvoiceId !== undefined && typeof d.returnInvoiceId !== 'string') ||
      (d.returnInvoiceNumber !== undefined && typeof d.returnInvoiceNumber !== 'string') ||
      !Array.isArray(d.cart) ||
      d.cart.length > 300 ||
      !d.cart.every(
        (line) =>
          line &&
          typeof line.variantId === 'string' &&
          typeof line.key === 'string' &&
          typeof line.label === 'string' &&
          typeof line.quantity === 'string' &&
          [line.unitId, line.unitPrice, line.discount, line.catalogPrice].every(
            (v) => v == null || typeof v === 'string',
          ),
      )
    )
      return null;
    if (
      ![d.customerId, d.salesperson, d.exchangeReturnId, d.discount, d.notes, d.label].every(
        (v) => typeof v === 'string',
      ) ||
      !(d.heldId === null || typeof d.heldId === 'string') ||
      !(d.heldRevision == null || /^[a-f0-9]{64}$/.test(d.heldRevision)) ||
      !['CASH', 'CARD', 'BANK', 'WALLET', 'CREDIT', 'SPLIT'].includes(d.paymentMode)
    )
      return null;
    if (d.pending !== null) {
      const parsed = FinalizePosCheckoutBody.safeParse(d.pending);
      if (!parsed.success || parsed.data.warehouseId !== warehouseId || parsed.data.shiftId)
        return null;
    }
    return d;
  } catch {
    return null;
  }
}

export function writeDraft(key: string, draft: PosDraft | null): boolean {
  if (!key) return false;
  try {
    if (draft?.pending && !FinalizePosCheckoutBody.safeParse(draft.pending).success) return false;
    if (!draft || (!draft.cart.length && !draft.pending && !(draft.returnMode && draft.returnInvoiceId))) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}
