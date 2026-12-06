import { useState } from 'react';
import { Button } from '../../primitives/button.tsx';

/** Presentation model only. The owning feature passes immutable posted totals from its API. */
export interface ReceiptData {
  documentNumber: string;
  businessDate: string;
  customerName: string;
  currency: string;
  lines: {
    id: string;
    description: string;
    quantity: string;
    unitCode: string;
    gross: string;
    tax: string;
    unitPrice: string;
  }[];
  totals: { net: string; tax: string; discount: string; gross: string };
  paidTotal: string;
  creditAmount: string;
  changeGiven: string;
  tenders: { id: string; method: string; amount: string }[];
  /** Posted legal header snapshot; when present it wins over the live store name. */
  header?: {
    organizationName: string;
    branchName: string;
    customerName: string;
    customerTaxRegistrationNo: string | null;
    customerAddress: string | null;
    cashierName: string;
  };
  salespersonName?: string | null;
  voided?: boolean;
}
export function SaleReceipt({
  sale,
  store,
  duplicate = false,
}: {
  sale: ReceiptData;
  store: string;
  duplicate?: boolean;
}) {
  const [paper, setPaper] = useState<'58mm' | '80mm' | 'A4'>('80mm');
  function print() {
    window.print();
  }
  return (
    <section aria-label="Posted sale receipt" className="grid gap-2 rounded border p-3">
      <div className="flex flex-wrap gap-2 print:hidden">
        <label>
          Paper{' '}
          <select
            value={paper}
            onChange={(e) => setPaper(e.target.value as typeof paper)}
            className="rounded border p-1"
          >
            <option>58mm</option>
            <option>80mm</option>
            <option>A4</option>
          </select>
        </label>
        <Button onClick={print}>Print {duplicate ? 'duplicate ' : ''}receipt</Button>
      </div>
      <style>{`@media print { body:has(.erp-sale-print) * { visibility:hidden !important; } body:has(.erp-sale-print) .erp-sale-print, body:has(.erp-sale-print) .erp-sale-print * { visibility:visible !important; } .erp-sale-print { position:absolute; top:0; left:0; width:${paper === 'A4' ? '190mm' : paper}; color:#000!important; background:#fff!important; font-size:${paper === '58mm' ? '9pt' : '10pt'}; } @page { margin: 4mm; size: ${paper === 'A4' ? 'A4' : 'auto'}; } }`}</style>
      <div className="erp-sale-print space-y-2 break-words">
        <header className="text-center">
          <strong>{sale.header?.organizationName || store}</strong>
          {sale.header?.branchName && <p>{sale.header.branchName}</p>}
          <p>{duplicate ? 'DUPLICATE / REPRINT' : sale.totals.gross.startsWith('-') ? 'RETURN RECEIPT' : 'SALES RECEIPT'}</p>
          {sale.voided && <p>VOIDED — reversed by a posted void</p>}
          <p>
            {sale.documentNumber} · {sale.businessDate}
          </p>
          <p>{sale.header?.customerName || sale.customerName}</p>
          {sale.header?.customerTaxRegistrationNo && (
            <p>Tax no. {sale.header.customerTaxRegistrationNo}</p>
          )}
          {sale.header?.customerAddress && <p>{sale.header.customerAddress}</p>}
          {sale.header?.cashierName && <p>Cashier: {sale.header.cashierName}</p>}
          {sale.salespersonName && sale.salespersonName !== sale.header?.cashierName && (
            <p>Salesperson: {sale.salespersonName}</p>
          )}
        </header>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b">
              <th className="text-left">Item / qty</th>
              <th className="text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {sale.lines.map((l) => (
              <tr key={l.id} className="border-b">
                <td>
                  {l.description}
                  <br />
                  {l.quantity} {l.unitCode} × {l.unitPrice}
                </td>
                <td className="text-right">{l.gross}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="grid grid-cols-2 gap-1">
          <dt>Net</dt>
          <dd className="text-right">{sale.totals.net}</dd>
          <dt>Discount</dt>
          <dd className="text-right">{sale.totals.discount}</dd>
          <dt>Tax</dt>
          <dd className="text-right">{sale.totals.tax}</dd>
          <dt>Total</dt>
          <dd className="text-right font-bold">
            {sale.currency} {sale.totals.gross}
          </dd>
          {sale.tenders.map((t) => (
            <div key={t.id} className="contents">
              <dt>{t.method}</dt>
              <dd className="text-right">{t.amount}</dd>
            </div>
          ))}
          <dt>Paid</dt>
          <dd className="text-right">{sale.paidTotal}</dd>
          <dt>Credit</dt>
          <dd className="text-right">{sale.creditAmount}</dd>
          <dt>Change</dt>
          <dd className="text-right">{sale.changeGiven}</dd>
        </dl>
      </div>
    </section>
  );
}
