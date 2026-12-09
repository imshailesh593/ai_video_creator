import type { Db } from '../db.js';
import type { InvoiceData } from '../billing/invoices.js';

const IST_MS = 330 * 60_000;
export const istMonth = (date: Date) => new Date(date.getTime() + IST_MS).toISOString().slice(0, 7);

/** The first moment of a month (YYYY-MM) in India, as a UTC instant. */
const monthStart = (month: string) => new Date(Date.parse(`${month}-01T00:00:00Z`) - IST_MS);
const nextMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** Recurring revenue right now, from the subscriptions that are active. Prices include GST, so GST is taken out. */
export async function recurringRevenue(db: Db) {
  const active = await db.subscription.findMany({
    where: { status: 'ACTIVE' },
    select: { pricePaise: true, gstRateBps: true, plan: { select: { name: true } } },
  });
  const net = (s: { pricePaise: number; gstRateBps: number }) => Math.round((s.pricePaise * 10_000) / (10_000 + s.gstRateBps));
  const byPlan = new Map<string, { subscribers: number; mrrPaise: number }>();
  let mrrPaise = 0;
  for (const s of active) {
    mrrPaise += net(s);
    const row = byPlan.get(s.plan.name) ?? { subscribers: 0, mrrPaise: 0 };
    byPlan.set(s.plan.name, { subscribers: row.subscribers + 1, mrrPaise: row.mrrPaise + net(s) });
  }
  return {
    activeSubscribers: active.length,
    mrrPaise,
    arrPaise: mrrPaise * 12,
    arpuPaise: active.length ? Math.round(mrrPaise / active.length) : 0,
    byPlan: [...byPlan].map(([plan, row]) => ({ plan, ...row })).sort((a, b) => b.mrrPaise - a.mrrPaise),
  };
}

export interface MonthRow {
  month: string;
  invoicedPaise: number; // gross, including GST
  creditNotesPaise: number; // refunds
  taxPaise: number; // GST on invoices less GST on credit notes
  netRevenuePaise: number; // invoiced less refunds, without GST
  newSubscribers: number;
  commissionPaise: number; // earned by referrers, less reversals
  payoutsPaidPaise: number; // gross, before TDS
  tdsPaise: number;
}

/** One row per month, newest first, for the last `count` months in India time. */
export async function monthlyAccounts(db: Db, count = 12, now = new Date()): Promise<MonthRow[]> {
  const months: string[] = [];
  let month = istMonth(now);
  for (let i = 0; i < count; i++) {
    months.push(month);
    const [y, m] = month.split('-').map(Number) as [number, number];
    month = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }
  const from = monthStart(months.at(-1)!);
  const rows = new Map<string, MonthRow>(
    months.map((m) => [m, { month: m, invoicedPaise: 0, creditNotesPaise: 0, taxPaise: 0, netRevenuePaise: 0, newSubscribers: 0, commissionPaise: 0, payoutsPaidPaise: 0, tdsPaise: 0 }]),
  );

  const [invoices, subscribers, commissions, payouts] = await Promise.all([
    db.invoice.findMany({ where: { issuedAt: { gte: from } }, select: { kind: true, data: true, issuedAt: true } }),
    db.subscription.findMany({ where: { createdAt: { gte: from }, status: { in: ['ACTIVE', 'CANCELLED', 'EXPIRED', 'PAST_DUE'] } }, select: { createdAt: true } }),
    db.commissionEntry.findMany({ where: { createdAt: { gte: from } }, select: { amountPaise: true, createdAt: true } }),
    db.payout.findMany({ where: { status: 'PAID', paidAt: { gte: from } }, select: { grossPaise: true, tdsPaise: true, paidAt: true } }),
  ]);

  for (const invoice of invoices) {
    const row = rows.get(istMonth(invoice.issuedAt));
    if (!row) continue;
    const data = invoice.data as unknown as InvoiceData;
    const sign = invoice.kind === 'CREDIT_NOTE' ? -1 : 1;
    if (sign === 1) row.invoicedPaise += data.grossPaise;
    else row.creditNotesPaise += data.grossPaise;
    row.taxPaise += sign * data.tax.taxPaise;
    row.netRevenuePaise += sign * data.tax.taxablePaise;
  }
  for (const s of subscribers) {
    const row = rows.get(istMonth(s.createdAt));
    if (row) row.newSubscribers++;
  }
  for (const c of commissions) {
    const row = rows.get(istMonth(c.createdAt));
    if (row) row.commissionPaise += c.amountPaise;
  }
  for (const p of payouts) {
    const row = rows.get(istMonth(p.paidAt!));
    if (row) {
      row.payoutsPaidPaise += p.grossPaise;
      row.tdsPaise += p.tdsPaise;
    }
  }
  return months.map((m) => rows.get(m)!);
}

/** Cells that start with = + - @ would run as formulas in a spreadsheet. */
const cell = (value: string | number) => {
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) && typeof value === 'string' ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const rupees = (paise: number) => (paise / 100).toFixed(2);

/** Every invoice and credit note of one month, for the accountant. Credit notes are negative. */
export async function invoiceExport(db: Db, month: string) {
  const invoices = await db.invoice.findMany({
    where: { issuedAt: { gte: monthStart(month), lt: monthStart(nextMonth(month)) } },
    orderBy: { issuedAt: 'asc' },
  });
  const lines = [['Number', 'Type', 'Date', 'Customer', 'Customer GSTIN', 'Description', 'SAC', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'].join(',')];
  for (const invoice of invoices) {
    const d = invoice.data as unknown as InvoiceData;
    const sign = invoice.kind === 'CREDIT_NOTE' ? -1 : 1;
    lines.push(
      [
        ...[
          invoice.number, invoice.kind === 'CREDIT_NOTE' ? 'Credit note' : 'Invoice',
          new Date(invoice.issuedAt.getTime() + IST_MS).toISOString().slice(0, 10),
          d.buyer.name, d.buyer.gstin, d.description, d.sac,
        ].map(cell),
        // Amounts are numbers, so a minus sign on a credit note is fine.
        ...[d.tax.taxablePaise, d.tax.cgstPaise, d.tax.sgstPaise, d.tax.igstPaise, d.grossPaise].map((p) => rupees(sign * p)),
      ].join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
