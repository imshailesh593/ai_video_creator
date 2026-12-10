'use client';
import { date, rupees } from '@avp/client';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

interface Referrals {
  code: string;
  referredCount: number;
  summary: { onHoldPaise: number; availablePaise: number; inPayoutPaise: number; paidPaise: number };
  program: { enabled: boolean; commissionBps: number; holdDays: number; minPayoutPaise: number };
  payoutProfile: { legalName: string; panLast4: string; accountMasked: string; verified: boolean } | null;
}
interface Payout {
  id: string; status: string; grossPaise: number; tdsPaise: number; netPaise: number;
  bankReference: string | null; failureReason: string | null; createdAt: string;
}

const statusText: Record<string, string> = {
  REQUESTED: 'Waiting for approval', APPROVED: 'Approved', PROCESSING: 'Sent to bank', PAID: 'Paid',
  REJECTED: 'Rejected', FAILED: 'Failed', REVERSED: 'Returned by bank',
};

export default function ReferralsPage() {
  const info = useLoad<Referrals>('/referrals');
  const payouts = useLoad<Payout[]>('/payouts');
  const [message, setMessage] = useState({ text: '', ok: true });

  async function run(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      setMessage({ text: success, ok: true });
    } catch (e) {
      setMessage({ text: (e as Error).message, ok: false });
    }
    await Promise.all([info.reload(), payouts.reload()]);
  }

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    void run(() => api.request('PUT', '/referrals/payout-profile', body), 'Saved. We will verify your details.');
  }

  if (info.error) return <p className="error">{info.error}</p>;
  if (!info.data) return <p>Loading…</p>;
  const { code, referredCount, summary, program, payoutProfile } = info.data;
  const link = `${window.location.origin}/register?ref=${code}`;
  const open = payouts.data?.some((p) => ['REQUESTED', 'APPROVED', 'PROCESSING'].includes(p.status));
  const canWithdraw =
    !open && payoutProfile?.verified && summary.availablePaise >= program.minPayoutPaise && summary.availablePaise > 0;

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-extrabold tracking-tight">Refer &amp; earn</h1>
      {message.text && <p className={message.ok ? 'notice' : 'error'} role="status">{message.text}</p>}

      <div className="card space-y-2">
        <p className="text-sm text-stone-600">
          {program.enabled
            ? `Earn ${program.commissionBps / 100}% (before GST) when someone you refer pays for a plan. ${program.holdDays ? `Earnings can be withdrawn ${program.holdDays} days after their payment.` : 'Earnings can be withdrawn as soon as they pay.'}`
            : 'The referral programme is not open yet. You can already share your link.'}
        </p>
        <div className="flex gap-2">
          <input className="field" readOnly value={link} aria-label="Your referral link" />
          <button
            className="btn"
            onClick={() => run(() => navigator.clipboard.writeText(link), 'Link copied')}
          >
            Copy
          </button>
        </div>
        <p className="text-sm text-stone-500">Code {code} · {referredCount} signed up</p>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          ['On hold', summary.onHoldPaise], ['Available', summary.availablePaise],
          ['Being paid', summary.inPayoutPaise], ['Paid', summary.paidPaise],
        ].map(([label, value]) => (
          <div key={label} className="card">
            <p className="text-sm text-stone-500">{label}</p>
            <p className="text-xl font-bold">{rupees(value as number)}</p>
          </div>
        ))}
      </div>

      {summary.availablePaise < 0 && (
        <p className="text-sm text-stone-600">
          A payment you earned from was refunded after you had been paid. {rupees(-summary.availablePaise)} will be taken from your next earnings.
        </p>
      )}

      <div className="card space-y-3">
        <h2 className="text-lg font-bold">Payout details</h2>
        {payoutProfile && (
          <p className="text-sm">
            {payoutProfile.legalName} · PAN ending {payoutProfile.panLast4} · {payoutProfile.accountMasked} ·{' '}
            <strong>{payoutProfile.verified ? 'Verified' : 'Awaiting verification'}</strong>
          </p>
        )}
        <form onSubmit={saveProfile} className="grid gap-3 md:grid-cols-4">
          <input className="field" name="legalName" placeholder="Name as on PAN" required pattern="[A-Za-z][A-Za-z .']+" title="English letters, as on your PAN" />
          <input className="field uppercase" name="pan" placeholder="PAN" required maxLength={10} />
          <input className="field" name="upiId" placeholder="UPI ID" required />
          <button className="btn-quiet">{payoutProfile ? 'Update' : 'Save'}</button>
        </form>
        <button
          className="btn"
          disabled={!canWithdraw}
          onClick={() => run(() => api.request('POST', '/payouts', {}), 'Withdrawal requested')}
        >
          Withdraw {rupees(Math.max(summary.availablePaise, 0))}
        </button>
        <p className="text-xs text-stone-500">
          Minimum withdrawal {rupees(program.minPayoutPaise)}. TDS is deducted where the law requires it.
        </p>
      </div>

      <div className="card overflow-x-auto">
        <h2 className="mb-3 text-lg font-bold">Payout history</h2>
        {payouts.data?.length ? (
          <table className="table">
            <thead><tr><th>Date</th><th className="max-sm:hidden">Amount</th><th className="max-sm:hidden">TDS</th><th>You receive</th><th>Status</th></tr></thead>
            <tbody>
              {payouts.data.map((p) => (
                <tr key={p.id}>
                  <td>{date(p.createdAt)}</td>
                  <td className="max-sm:hidden">{rupees(p.grossPaise)}</td>
                  <td className="max-sm:hidden">{rupees(p.tdsPaise)}</td>
                  <td>
                    {rupees(p.netPaise)}
                    {p.tdsPaise > 0 && <span className="block text-xs text-stone-500 sm:hidden">after {rupees(p.tdsPaise)} TDS</span>}
                  </td>
                  <td>
                    {statusText[p.status] ?? p.status}
                    {(p.bankReference || p.failureReason) && (
                      <span className="block text-xs break-all text-stone-500">{p.failureReason ?? `Ref ${p.bankReference}`}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-stone-500">No payouts yet.</p>
        )}
      </div>
    </div>
  );
}
