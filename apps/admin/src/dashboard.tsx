import { rupees } from '@avp/client';
import { useCustom } from '@refinedev/core';
import { Activity, ChartColumn, Clapperboard, Coins, Package, Send, Users, type LucideIcon } from 'lucide-react';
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
  const cards: [string, string | number | undefined, LucideIcon, string][] = [
    ['Customers', stats?.customers, Users, '/users'],
    ['Monthly recurring revenue', accounts?.recurring && rupees(accounts.recurring.mrrPaise), ChartColumn, '/accounting'],
    ['Payouts to act on', stats?.openPayouts, Send, '/payouts'],
    ['Unpaid commission', stats?.unpaidCommissionPaise === undefined ? undefined : rupees(stats.unpaidCommissionPaise), Coins, '/payouts'],
  ];
  return (
    <Page title="Dashboard" error={query.error?.message}>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, value, Icon, to]) => (
          <Link key={label} to={to} className="card block transition hover:border-brand-300">
            <span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-700"><Icon className="size-5" aria-hidden /></span>
            <p className="mt-4 text-sm font-medium text-stone-500">{label}</p>
            <p className="mt-1 text-2xl font-bold tracking-tight">{value ?? '…'}</p>
          </Link>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
        <Link to="/health" className="card block transition hover:border-brand-300">
          <p className="flex items-center gap-2 text-sm font-medium text-stone-500"><Activity className="size-4" aria-hidden />System health</p>
          <p className={`mt-3 text-2xl font-bold ${health?.level === 'fail' ? 'text-red-700' : health?.level === 'warn' ? 'text-amber-700' : 'text-emerald-700'}`}>
            {health?.level ? state[health.level] : '…'}
          </p>
          <p className="mt-1 text-sm text-stone-500">Open for details</p>
        </Link>
        <div className="card">
          <p className="text-sm font-medium text-stone-500">Common tasks</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link className="btn-quiet" to="/plans"><Package className="size-4" aria-hidden />Manage plans</Link>
            <Link className="btn-quiet" to="/renders"><Clapperboard className="size-4" aria-hidden />Check videos</Link>
            <Link className="btn-quiet" to="/payouts"><Send className="size-4" aria-hidden />Review payouts</Link>
          </div>
        </div>
      </div>
    </Page>
  );
}
