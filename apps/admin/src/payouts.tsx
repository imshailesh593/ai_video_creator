import { date, rupees } from '@avp/client';
import { useTable } from '@refinedev/core';
import { Page, Pager, Status, useAction } from './ui';

interface Payout {
  id: string; status: string; grossPaise: number; tdsPaise: number; netPaise: number; createdAt: string;
  bankReference: string | null; failureReason: string | null; providerStatus: string | null;
  user: { email: string; name: string; payoutProfile: { panLast4: string; accountMasked: string } | null };
}

const statuses = ['REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'FAILED', 'REVERSED'];

export function Payouts() {
  const { result, tableQuery, currentPage, setCurrentPage, pageCount, setFilters } = useTable<Payout>({
    resource: 'payouts',
    syncWithLocation: false,
  });
  const { run, error, busy } = useAction();

  const act = (p: Payout, action: string, question?: string) => {
    if (!question || window.confirm(question)) void run('POST', `/admin/payouts/${p.id}/${action}`);
  };
  const reject = (p: Payout) => {
    const reason = window.prompt('Reason for rejecting (the referrer sees this)')?.trim();
    if (reason) void run('POST', `/admin/payouts/${p.id}/reject`, { reason });
  };
  // Cashfree may not have received it: the server checks again before doing either.
  const unsent = (p: Payout) => /^(NOT_FOUND|UNCONFIRMED)/.test(p.providerStatus ?? '');

  return (
    <Page
      title="Payouts"
      error={error || tableQuery.error?.message}
      actions={
        <select
          className="field max-w-48" aria-label="Filter by status"
          onChange={(e) => {
            setFilters([{ field: 'status', operator: 'eq', value: e.target.value }]);
            setCurrentPage(1);
          }}
        >
          <option value="">All statuses</option>
          {statuses.map((s) => <option key={s}>{s}</option>)}
        </select>
      }
    >
      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>Requested</th><th>Referrer</th><th>Gross</th><th>TDS</th><th>Net</th><th>Status</th><th /></tr></thead>
          <tbody>
            {result.data.map((p) => (
              <tr key={p.id}>
                <td>{date(p.createdAt)}</td>
                <td>
                  {p.user.name}
                  <span className="block text-xs text-stone-500">{p.user.email}</span>
                  <span className="block text-xs text-stone-500">PAN …{p.user.payoutProfile?.panLast4} · {p.user.payoutProfile?.accountMasked}</span>
                </td>
                <td>{rupees(p.grossPaise)}</td>
                <td>{p.status === 'REQUESTED' ? 'at approval' : rupees(p.tdsPaise)}</td>
                <td>{p.status === 'REQUESTED' ? '—' : rupees(p.netPaise)}</td>
                <td>
                  <Status value={p.status} />
                  <span className="block text-xs text-stone-500">{p.failureReason ?? p.bankReference}</span>
                  {p.providerStatus && <span className="block max-w-56 text-xs text-stone-400">Cashfree: {p.providerStatus}</span>}
                </td>
                <td className="space-x-2 whitespace-nowrap">
                  {p.status === 'REQUESTED' && (
                    <button className="btn" disabled={busy} onClick={() => act(p, 'approve', `Pay ${rupees(p.grossPaise)} (less any TDS) to ${p.user.email} now? This sends real money and cannot be undone.`)}>
                      Approve &amp; pay
                    </button>
                  )}
                  {p.status === 'APPROVED' && (
                    <button className="btn" disabled={busy} onClick={() => act(p, 'send', `Send ${rupees(p.netPaise)} to ${p.user.email}?`)}>Send now</button>
                  )}
                  {(p.status === 'REQUESTED' || p.status === 'APPROVED') && (
                    <button className="btn-quiet" disabled={busy} onClick={() => reject(p)}>Reject</button>
                  )}
                  {p.status === 'PROCESSING' && (
                    <>
                      <button className="btn-quiet" disabled={busy} onClick={() => act(p, 'check')}>Check status</button>
                      {unsent(p) && (
                        <>
                          <button className="btn" disabled={busy} onClick={() => act(p, 'send', 'Send this transfer again?')}>Send again</button>
                          <button className="btn-quiet" disabled={busy} onClick={() => act(p, 'abandon', 'Give up and return the amount to the referrer’s balance?')}>Cancel</button>
                        </>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!result.data.length && !tableQuery.isLoading && <p className="p-3 text-sm text-stone-500">No payouts.</p>}
        <Pager page={currentPage} pages={pageCount} go={setCurrentPage} />
      </div>
    </Page>
  );
}
