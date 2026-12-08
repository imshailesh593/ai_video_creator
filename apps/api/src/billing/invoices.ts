import PDFDocument from 'pdfkit';
import type { Tx } from '../db.js';
import { invoiceIssued } from '../email/messages.js';
import { queueEmail } from '../email/outbox.js';
import { taxYear } from '../payouts/tds.js';

export const STATE_NAMES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

export const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;

export interface Tax {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
}

/** Prices include GST. Same state: CGST + SGST in equal halves; otherwise IGST. */
export function splitTax(grossPaise: number, rateBps: number, sameState: boolean): Tax {
  const exact = (grossPaise * rateBps) / (10_000 + rateBps);
  const half = sameState ? Math.round(exact / 2) : 0;
  const igstPaise = sameState ? 0 : Math.round(exact);
  const taxPaise = sameState ? half * 2 : igstPaise;
  return { taxablePaise: grossPaise - taxPaise, cgstPaise: half, sgstPaise: half, igstPaise, taxPaise };
}

export interface InvoiceData {
  seller: { legalName: string; address: string; gstin: string; stateCode: string };
  buyer: { name: string; email: string; stateCode: string; gstin: string };
  description: string;
  sac: string;
  rateBps: number;
  grossPaise: number;
  tax: Tax;
  againstNumber?: string; // for credit notes
}

/**
 * Takes the next number in the series inside the caller's transaction, so a
 * rolled-back invoice leaves no gap. GST limits numbers to 16 characters.
 */
export async function issueInvoice(
  tx: Tx,
  input: { kind: 'INVOICE' | 'CREDIT_NOTE'; paymentId: string; refundId?: string; prefix: string; data: InvoiceData; at: Date },
) {
  const year = taxYear(input.at);
  const series = `${input.kind}:${year}`;
  const { last } = await tx.invoiceCounter.upsert({
    where: { series },
    create: { series, last: 1 },
    update: { last: { increment: 1 } },
  });
  const letter = input.kind === 'CREDIT_NOTE' ? 'C' : '';
  const number = `${input.prefix}${letter}/${year.slice(2)}/${String(last).padStart(6, '0')}`;
  const invoice = await tx.invoice.create({
    data: {
      kind: input.kind,
      number,
      paymentId: input.paymentId,
      refundId: input.refundId,
      data: input.data as object,
      issuedAt: input.at,
    },
  });
  const { userId } = await tx.payment.findUniqueOrThrow({ where: { id: input.paymentId } });
  const { grossPaise, description } = input.data;
  await queueEmail(tx, userId, `invoice:${invoice.id}`, invoiceIssued(input.kind, number, grossPaise, description));
  return invoice;
}

const money = (paise: number) =>
  `INR ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function renderInvoicePdf(invoice: { number: string; kind: string; issuedAt: Date; data: unknown }): Promise<Buffer> {
  const data = invoice.data as InvoiceData;
  const registered = data.seller.gstin !== '';
  const title = invoice.kind === 'CREDIT_NOTE' ? 'Credit Note' : registered ? 'Tax Invoice' : 'Invoice';

  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const line = (text: string) => doc.font('Helvetica').fontSize(10).text(text);
  const heading = (text: string) => doc.moveDown().font('Helvetica-Bold').fontSize(11).text(text);
  const state = (code: string) => `${STATE_NAMES[code] ?? ''} (${code})`;

  doc.font('Helvetica-Bold').fontSize(18).text(title);
  doc.moveDown(0.5);
  line(`Number: ${invoice.number}`);
  line(`Date: ${invoice.issuedAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })}`);
  if (data.againstNumber) line(`Against invoice: ${data.againstNumber}`);

  heading(data.seller.legalName);
  line(data.seller.address);
  if (registered) line(`GSTIN: ${data.seller.gstin}`);

  heading('Billed to');
  line(data.buyer.name);
  line(data.buyer.email);
  line(`Place of supply: ${state(data.buyer.stateCode)}`);
  if (data.buyer.gstin) line(`GSTIN: ${data.buyer.gstin}`);

  heading(data.description);
  if (registered) {
    line(`SAC: ${data.sac}`);
    line('Reverse charge: No');
  }
  doc.moveDown(0.5);

  const rows: [string, number][] = [['Taxable value', data.tax.taxablePaise]];
  const rate = data.rateBps / 100;
  if (registered && data.tax.igstPaise) rows.push([`IGST @ ${rate}%`, data.tax.igstPaise]);
  if (registered && data.tax.cgstPaise) {
    rows.push([`CGST @ ${rate / 2}%`, data.tax.cgstPaise], [`SGST @ ${rate / 2}%`, data.tax.sgstPaise]);
  }
  rows.push(['Total', data.grossPaise]);
  for (const [label, value] of rows) {
    const y = doc.y;
    doc.font(label === 'Total' ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
    doc.text(label, 50, y);
    doc.text(money(value), 300, y, { width: 245, align: 'right' });
  }
  doc.moveDown(2);
  doc.font('Helvetica-Oblique').fontSize(9).text('This is a computer-generated document.', 50);
  doc.end();
  return done;
}
