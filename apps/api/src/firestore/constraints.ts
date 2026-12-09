/**
 * Rules the Postgres version kept in the database (partial unique indexes and
 * CHECK constraints). Firestore has neither, so the adapter applies them on
 * every write.
 */
type Row = Record<string, any>;

const OPEN_PAYOUT = ['REQUESTED', 'APPROVED', 'PROCESSING'];
const ACTIVE_JOB = ['QUEUED', 'GENERATING', 'STITCHING'];

/** Extra unique keys: a row holds the key only while its condition is true. */
export function partialKeys(model: string, row: Row): string[] {
  switch (model) {
    case 'Payout':
      return OPEN_PAYOUT.includes(row.status) ? [`Payout|one-open-per-user|${row.userId}`] : [];
    case 'CommissionEntry':
      return row.kind === 'COMMISSION' ? [`CommissionEntry|one-commission-per-payment|${row.paymentId}`] : [];
    case 'Invoice':
      return row.kind === 'INVOICE' ? [`Invoice|one-invoice-per-payment|${row.paymentId}`] : [];
    case 'RenderJob':
      return ACTIVE_JOB.includes(row.status) ? [`RenderJob|one-active-per-script|${row.scriptId}|${row.resolution}`] : [];
    default:
      return [];
  }
}

const between = (value: number, low: number, high: number) => value >= low && value <= high;

const rules: Record<string, (row: Row) => string | null> = {
  User: (r) => (r.referredById && r.referredById === r.id ? 'a user cannot refer themselves' : null),
  CreditWallet: (r) => (r.balance < 0 ? 'credit balance cannot be negative' : null),
  ReferralConfig: (r) =>
    r.id === 1 && between(r.commissionBps, 0, 10_000) && between(r.tdsRateBps, 0, 10_000) &&
    r.holdDays >= 0 && r.minPayoutPaise >= 0 && r.tdsThresholdPaise >= 0
      ? null
      : 'referral settings out of range',
  Payment: (r) => (r.amountPaise > 0 && between(r.taxPaise, 0, r.amountPaise) ? null : 'payment amounts are invalid'),
  Refund: (r) => (r.amountPaise > 0 ? null : 'refund must be positive'),
  Payout: (r) =>
    r.grossPaise > 0 && r.tdsPaise >= 0 && r.netPaise === r.grossPaise - r.tdsPaise ? null : 'payout amounts are inconsistent',
  PipelineConfig: (r) =>
    r.id === 1 && r.creditsPerSecond360 >= 0 && r.creditsPerSecond720 >= 0 && r.creditsPerSecond1080 >= 0
      ? null
      : 'pipeline settings out of range',
  Plan: (r) =>
    r.pricePaise >= 100 && between(r.gstRateBps, 0, 10_000) && r.monthlyCredits >= 0 && r.dailyVideoLimit >= 1
      ? null
      : 'plan values out of range',
  InvoiceSettings: (r) => (r.id === 1 ? null : 'there is only one invoice settings row'),
};

/** Throws when a row would break a rule the database used to enforce. */
export function check(model: string, row: Row): void {
  const problem = rules[model]?.(row);
  if (problem) throw new Error(`${model}: ${problem}`);
}
