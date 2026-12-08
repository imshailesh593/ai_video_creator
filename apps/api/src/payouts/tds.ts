/** Indian tax year (1 April – 31 March, IST), e.g. "2026-27". */
export function taxYear(date: Date): string {
  const ist = new Date(date.getTime() + 330 * 60_000);
  const start = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * TDS on commission. Nothing is deducted until the year's total passes the
 * threshold; then tax is due on the whole total, including earlier payouts.
 */
export function computeTds(input: {
  grossPaise: number;
  priorGrossPaise: number;
  priorTdsPaise: number;
  rateBps: number;
  thresholdPaise: number;
}): number {
  const total = input.priorGrossPaise + input.grossPaise;
  if (total <= input.thresholdPaise) return 0;
  const due = Math.round((total * input.rateBps) / 10_000) - input.priorTdsPaise;
  return Math.min(Math.max(due, 0), input.grossPaise);
}
