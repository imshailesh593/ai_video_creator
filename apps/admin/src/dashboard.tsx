import { rupees } from '@avp/client';
import { useCustom } from '@refinedev/core';
import { Page } from './ui';

interface Stats { customers: number; openPayouts: number; unpaidCommissionPaise: number }

export function Dashboard() {
  const { result, query } = useCustom<Stats>({ url: '/admin/stats', method: 'get' });
  const stats = result?.data as Stats | undefined;
  return (
    <Page title="Dashboard" error={query.error?.message}>
      <div className="grid gap-4 md:grid-cols-3">
        {[
          ['Customers', stats?.customers],
          ['Payouts to act on', stats?.openPayouts],
          ['Unpaid commission', stats?.unpaidCommissionPaise === undefined ? undefined : rupees(stats.unpaidCommissionPaise)],
        ].map(([label, value]) => (
          <div key={label} className="card">
            <p className="text-sm text-slate-500">{label}</p>
            <p className="text-2xl font-bold">{value ?? '…'}</p>
          </div>
        ))}
      </div>
    </Page>
  );
}
