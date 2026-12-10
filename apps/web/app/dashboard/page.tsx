'use client';
import { date } from '@avp/client';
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
      <h1 className="text-2xl font-semibold">Welcome, {me.data.name}</h1>
      <div className="card">
        <p className="text-sm text-slate-500">Credits</p>
        <p className="text-3xl font-bold">{me.data.credits}</p>
      </div>
      <div className="card overflow-x-auto">
        <h2 className="mb-3 font-semibold">Credit history</h2>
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
          <p className="text-sm text-slate-500">No credit activity yet.</p>
        )}
      </div>
    </div>
  );
}
