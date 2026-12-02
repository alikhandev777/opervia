import { beforeEach, describe, expect, it } from 'vitest';
import { readDraft, writeDraft, type PosDraft } from './draft-storage.ts';

const warehouseId = 'a0b1c2d3-e4f5-4678-9abc-def012345678';
const variantId = 'a0b1c2d3-e4f5-4678-9abc-def012345679';
const key = 'erp:pos:v1:user:org:branch:warehouse';
const draft: PosDraft = {
  cart: [{ variantId, key: 'row', label: 'Cleanser', quantity: '2', catalogPrice: '4890.00' }],
  customerId: '',
  salesperson: '',
  exchangeReturnId: '',
  discount: '0',
  notes: '',
  heldId: null,
  label: '',
  paymentMode: 'CASH',
  pending: null,
};

describe('POS tab draft storage', () => {
  beforeEach(() => sessionStorage.clear());
  it('restores draft inputs without a quote and isolates scopes', () => {
    expect(writeDraft(key, draft)).toBe(true);
    expect(readDraft(key, warehouseId)).toEqual(draft);
    expect(readDraft(`${key}:other-user`, warehouseId)).toBeNull();
    expect(writeDraft(key, null)).toBe(true);
    expect(readDraft(key, warehouseId)).toBeNull();
  });
  it('retains the same checkout command after refresh', () => {
    const pending = {
      warehouseId,
      quoteVersion: 'a'.repeat(64),
      clientCommandId: crypto.randomUUID(),
      lines: [{ variantId, quantity: '2' }],
      tenders: [{ method: 'CASH' as const, amount: '9780.00' }],
    };
    expect(writeDraft(key, { ...draft, pending })).toBe(true);
    expect(readDraft(key, warehouseId)?.pending).toEqual(pending);
    expect(readDraft(key, variantId)).toBeNull();
  });
  it('rejects corrupt storage', () => {
    sessionStorage.setItem(key, '{broken');
    expect(readDraft(key, warehouseId)).toBeNull();
  });
});
