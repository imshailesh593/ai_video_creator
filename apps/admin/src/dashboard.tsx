import { rupees } from '@avp/client';
import { useCustom } from '@refinedev/core';
import { Link } from 'react-router';
import { Page } from './ui';

interface Stats { customers: number; openPayouts: number; unpaidCommissionPaise: number }

const state = { ok: 'Working', warn: 'Needs a look', fail: 'Problem' } as const;

export function Dashboard() {
  const { result, query } = useCustom<Stats>({ url: '/admin/stats', method: 'get' });
  const stats = result?.data as Stats | undefined;
  const accounts = useCustom<{ recurring: { mrrPaise: number } }>({ url: '/admin/accounting', method: 'get' }).result?.data as
    | { recurring: { mrrPaise: number } } | undefined;
  const health = useCustom<{ level: keyof typeof state }>({ url: '/admin/health', method: 'get' }).result?.data as
    | { level: keyof typeof state } | undefined;
  return (
    <Page title="Dashboard" error={query.error?.message}>
      <div className="grid gap-4 md:grid-cols-3">
        {[
          ['Customers', stats?.customers],
          ['Monthly recurring revenue', accounts?.recurring && rupees(accounts.recurring.mrrPaise)],
          ['Payouts to act on', stats?.openPayouts],
          ['Unpaid commission', stats?.unpaidCommissionPaise === undefined ? undefined : rupees(stats.unpaidCommissionPaise)],
        ].map(([label, value]) => (
          <div key={label} className="card">
            <p className="text-sm text-slate-500">{label}</p>
            <p className="text-2xl font-bold">{value ?? '…'}</p>
          </div>
        ))}
        <Link to="/health" className="card block">
          <p className="text-sm text-slate-500">System health</p>
          <p className={`text-2xl font-bold ${health?.level === 'fail' ? 'text-red-700' : health?.level === 'warn' ? 'text-amber-700' : ''}`}>
            {health?.level ? state[health.level] : '…'}
          </p>
        </Link>
      </div>
    </Page>
  );
}
