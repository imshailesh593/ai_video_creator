import { date, rupees } from '@avp/client';
import { useTable } from '@refinedev/core';
import { api } from './providers';
import { Page, Pager, useAction } from './ui';

interface Payment {
  id: string; email: string; plan: string; amountPaise: number; taxPaise: number; refundedPaise: number;
  pendingRefundPaise: number; paidAt: string; invoices: { id: string; number: string }[];
}

export function Payments() {
  const { result, tableQuery, currentPage, setCurrentPage, pageCount } = useTable<Payment>({ resource: 'payments', syncWithLocation: false });
  const { run, error, busy } = useAction();

  function refund(p: Payment) {
    const left = p.amountPaise - p.refundedPaise - p.pendingRefundPaise;
    const answer = window.prompt(`Refund how many rupees to ${p.email}? Up to ${left / 100}.`);
    const amountPaise = Math.round(Number(answer) * 100);
    if (!answer || !(amountPaise > 0)) return;
    if (!window.confirm(`Send ${rupees(amountPaise)} back to ${p.email}? This cannot be undone.`)) return;
    void run('POST', `/admin/payments/${p.id}/refund`, { amountPaise });
  }

  return (
    <Page title="Payments" error={error || tableQuery.error?.message}>
      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>Paid</th><th>Customer</th><th>Plan</th><th>Amount</th><th>GST</th><th>Refunded</th><th>Documents</th><th /></tr></thead>
          <tbody>
            {result.data.map((p) => (
              <tr key={p.id}>
                <td>{date(p.paidAt)}</td>
                <td>{p.email}</td>
                <td>{p.plan}</td>
                <td>{rupees(p.amountPaise)}</td>
                <td>{rupees(p.taxPaise)}</td>
                <td>
                  {rupees(p.refundedPaise)}
                  {p.pendingRefundPaise > 0 && <span className="block text-xs text-slate-500">{rupees(p.pendingRefundPaise)} processing</span>}
                </td>
                <td>
                  {p.invoices.map((i) => (
                    <button key={i.id} className="block text-sm text-indigo-600 underline" onClick={() => api.download(`/admin/invoices/${i.id}/pdf`, `${i.number.replaceAll('/', '-')}.pdf`)}>
                      {i.number}
                    </button>
                  ))}
                </td>
                <td>
                  {p.amountPaise > p.refundedPaise + p.pendingRefundPaise && (
                    <button className="btn-quiet" disabled={busy} onClick={() => refund(p)}>Refund</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!result.data.length && !tableQuery.isLoading && <p className="p-3 text-sm text-slate-500">No payments yet.</p>}
        <Pager page={currentPage} pages={pageCount} go={setCurrentPage} />
      </div>
    </Page>
  );
}
