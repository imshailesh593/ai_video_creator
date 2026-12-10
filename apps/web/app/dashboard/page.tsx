'use client';
import { date } from '@avp/client';
import { Clapperboard, Coins, Gift } from 'lucide-react';
import Link from 'next/link';
import { useLoad } from '@/lib/use-load';

interface Me { name: string; credits: number }
interface Entry { id: string; delta: number; reason: string; createdAt: string }

const reasons: Record<string, string> = {
  PLAN_GRANT: 'Plan credits',
  RENDER_DEBIT: 'Video render',
  RENDER_REFUND: 'Render refunded',
  ADMIN_ADJUSTMENT: 'Adjustment by support',
};

export default function Overview() {
  const me = useLoad<Me>('/me');
  const ledger = useLoad<Entry[]>('/me/credits');
  if (me.error) return <p className="error">{me.error}</p>;
  if (!me.data) return <p>Loading…</p>;

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-extrabold tracking-tight">Welcome, {me.data.name}</h1>
      <div className="grid gap-4 md:grid-cols-3">
        <div className="card bg-gradient-to-br from-ink-900 to-ink-700 text-white">
          <p className="flex items-center gap-2 text-sm font-semibold text-marigold"><Coins className="size-4" aria-hidden /> Credits</p>
          <p className="mt-2 font-display text-5xl font-extrabold">{me.data.credits}</p>
          <Link className="mt-3 inline-block text-sm font-semibold text-stone-300 underline-offset-4 hover:underline" href="/dashboard/billing">Get more credits</Link>
        </div>
        {[
          { href: '/dashboard/videos/new', icon: Clapperboard, title: 'Make a video', text: 'Describe your offer and get a script.' },
          { href: '/dashboard/referrals', icon: Gift, title: 'Refer a business', text: 'Earn when they pay for a plan.' },
        ].map(({ href, icon: Icon, title, text }) => (
          <Link key={href} href={href} className="card group transition hover:-translate-y-0.5 hover:border-brand-300">
            <span className="grid size-11 place-items-center rounded-xl bg-brand-50 text-brand-700"><Icon className="size-5" aria-hidden /></span>
            <p className="mt-4 text-lg font-bold group-hover:text-brand-700">{title}</p>
            <p className="text-sm text-stone-500">{text}</p>
          </Link>
        ))}
      </div>
      <div className="card overflow-x-auto">
        <h2 className="mb-3 text-lg font-bold">Credit history</h2>
        {ledger.data?.length ? (
          <table className="table">
            <thead><tr><th>Date</th><th>Activity</th><th>Credits</th></tr></thead>
            <tbody>
              {ledger.data.map((e) => (
                <tr key={e.id}>
                  <td>{date(e.createdAt)}</td>
                  <td>{reasons[e.reason] ?? e.reason}</td>
                  <td>{e.delta > 0 ? `+${e.delta}` : e.delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-stone-500">No credit activity yet.</p>
        )}
      </div>
    </div>
  );
}
