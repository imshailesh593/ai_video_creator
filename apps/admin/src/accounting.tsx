import { rupees } from '@avp/client';
import { useEffect, useState } from 'react';
import { api } from './providers';
import { Page } from './ui';

interface Recurring { activeSubscribers: number; mrrPaise: number; arrPaise: number; arpuPaise: number; byPlan: { plan: string; subscribers: number; mrrPaise: number }[] }
interface Month {
  month: string; invoicedPaise: number; creditNotesPaise: number; taxPaise: number; netRevenuePaise: number;
  newSubscribers: number; commissionPaise: number; payoutsPaidPaise: number; tdsPaise: number;
}

export function Accounting() {
  const [data, setData] = useState<{ recurring: Recurring; months: Month[] }>();
  const [error, setError] = useState('');
  useEffect(() => {
    api.request<{ recurring: Recurring; months: Month[] }>('GET', '/admin/accounting').then(setData, (e) => setError(e.message));
  }, []);

  async function download(month: string) {
    setError('');
    try {
      const { filename, csv } = await api.request<{ filename: string; csv: string }>('GET', `/admin/accounting/export?month=${month}`);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      link.download = filename;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const r = data?.recurring;
  return (
    <Page title="Accounting" error={error}>
      <div className="grid gap-4 md:grid-cols-4">
        {[
          ['Monthly recurring revenue', r && rupees(r.mrrPaise)],
          ['Yearly run rate', r && rupees(r.arrPaise)],
          ['Active subscribers', r?.activeSubscribers],
          ['Average per subscriber', r && rupees(r.arpuPaise)],
        ].map(([label, value]) => (
          <div key={String(label)} className="card">
            <p className="text-sm text-stone-500">{label}</p>
            <p className="text-2xl font-bold">{value ?? '…'}</p>
          </div>
        ))}
      </div>
      <p className="text-sm text-stone-500">Recurring revenue is shown without GST. Months are in India time.</p>
      {r && r.byPlan.length > 0 && (
        <div className="card max-w-xl overflow-x-auto">
          <table className="table">
            <thead><tr><th>Plan</th><th>Subscribers</th><th>Monthly revenue</th></tr></thead>
            <tbody>{r.byPlan.map((p) => <tr key={p.plan}><td>{p.plan}</td><td>{p.subscribers}</td><td>{rupees(p.mrrPaise)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <div className="card overflow-x-auto sm:px-2">
        <table className="table [&_td]:px-2! [&_td]:text-[13px] [&_th]:px-2! [&_th]:tracking-normal">
          <thead>
            <tr><th>Month</th><th>Invoiced</th><th>Refunds</th><th>GST</th><th>Revenue without GST</th><th>New subscribers</th><th>Commission earned</th><th>Payouts paid</th><th>TDS kept</th><th /></tr>
          </thead>
          <tbody>
            {data?.months.map((m) => (
              <tr key={m.month}>
                <td className="whitespace-nowrap">{m.month}</td><td>{rupees(m.invoicedPaise)}</td><td>{rupees(m.creditNotesPaise)}</td>
                <td>{rupees(m.taxPaise)}</td><td className="font-semibold">{rupees(m.netRevenuePaise)}</td><td>{m.newSubscribers}</td>
                <td>{rupees(m.commissionPaise)}</td><td>{rupees(m.payoutsPaidPaise)}</td><td>{rupees(m.tdsPaise)}</td>
                <td><button className="btn-quiet px-2 py-1 text-xs whitespace-nowrap" onClick={() => void download(m.month)}>Invoices (CSV)</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}
