'use client';
import { date, rupees } from '@avp/client';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

type Mode = 'fake' | 'sandbox' | 'production';
interface Plan { id: string; name: string; pricePaise: number; monthlyCredits: number; dailyVideoLimit: number; maxResolution: string }
interface Billing {
  mode: Mode;
  profile: null | { name: string; phone: string; stateCode: string; gstin: string };
  states: Record<string, string>;
  access: null | { planName: string; until: string };
  subscription: null | { id: string; planId: string; planName: string; status: string; pricePaise: number };
  invoices: { id: string; number: string; kind: 'INVOICE' | 'CREDIT_NOTE'; issuedAt: string; totalPaise: number }[];
}

/** Hands the customer to Cashfree's checkout page; they come back to this screen. */
async function openCheckout(sessionId: string, mode: 'sandbox' | 'production') {
  const sdk = () => (window as any).Cashfree;
  if (!sdk()) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        reject(new Error('Could not open the payment page. Check your connection.'));
      };
      document.head.append(script);
    });
  }
  const result = await sdk()({ mode }).subscriptionsCheckout({ subsSessionId: sessionId, redirectTarget: '_self' });
  if (result?.error) throw new Error(result.error.message ?? 'Could not open the payment page');
}

export default function BillingPage() {
  const billing = useLoad<Billing>('/billing');
  const plans = useLoad<Plan[]>('/plans');
  const me = useLoad<{ credits: number }>('/me');
  const [message, setMessage] = useState({ text: '', ok: true });
  const [busy, setBusy] = useState(false);

  const reload = () => Promise.all([billing.reload(), me.reload()]);

  async function run(action: () => Promise<unknown>, done = '') {
    setBusy(true);
    setMessage({ text: '', ok: true });
    try {
      await action();
      setMessage({ text: done, ok: true });
    } catch (e) {
      setMessage({ text: (e as Error).message, ok: false });
    }
    await reload();
    setBusy(false);
  }

  // Back from checkout: ask the server to check now rather than wait for the webhook.
  const reloadBilling = billing.reload;
  const reloadMe = me.reload;
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('returned')) return;
    api.request('POST', '/billing/sync', {})
      .then(() => Promise.all([reloadBilling(), reloadMe()]))
      .catch(() => {});
  }, [reloadBilling, reloadMe]);

  if (billing.error) return <p className="error">{billing.error}</p>;
  if (!billing.data) return <p>Loading…</p>;
  const { mode, profile, states, access, subscription, invoices } = billing.data;
  const paying = subscription && subscription.status !== 'PENDING';

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    void run(() => api.request('PUT', '/billing/profile', body), 'Billing details saved');
  }

  const choose = (plan: Plan) =>
    run(async () => {
      const checkout = await api.request<{ sessionId: string; mode: Mode }>('POST', '/billing/subscribe', { planId: plan.id });
      if (checkout.mode !== 'fake') await openCheckout(checkout.sessionId, checkout.mode);
    });

  return (
    <div className="space-y-6">
      <div className="flex items-baseline">
        <h1 className="mr-auto text-3xl font-extrabold tracking-tight">Plan &amp; billing</h1>
        <span className="text-sm text-stone-500">{me.data?.credits ?? '…'} credits</span>
      </div>
      {message.text && <p className={message.ok ? 'notice' : 'error'} role="alert">{message.text}</p>}

      {(access || subscription) && (
        <div className="card space-y-2">
          <h2 className="text-lg font-bold">Your plan: {access?.planName ?? subscription!.planName}</h2>
          {!access && subscription?.status === 'PENDING' && (
            <>
              <p className="text-sm text-stone-600">Waiting for the payment to be confirmed.</p>
              <button className="btn-quiet" disabled={busy} onClick={() => run(() => api.request('POST', '/billing/sync', {}))}>Check again</button>
              {mode === 'fake' && (
                <button className="btn ml-2" disabled={busy} onClick={() => run(() => api.request('POST', '/billing/dev/pay', {}), 'Test payment recorded')}>
                  Simulate payment (development only)
                </button>
              )}
            </>
          )}
          {subscription?.status === 'PAST_DUE' && (
            <p className="error">The last renewal did not go through. Check your UPI app or card.</p>
          )}
          {access && (
            <p className="text-sm text-stone-600">
              {subscription?.status === 'ACTIVE' ? `Renews around ${date(access.until)}.` : `Available until ${date(access.until)}.`}
            </p>
          )}
          {paying && (
            <button
              className="btn-quiet" disabled={busy}
              onClick={() => window.confirm('Stop future payments? You keep the plan until the paid month ends.') &&
                run(() => api.request('POST', '/billing/cancel', {}), 'Your plan will not renew')}
            >
              Cancel plan
            </button>
          )}
        </div>
      )}

      <form onSubmit={saveProfile} className="card grid gap-3 md:grid-cols-2">
        <h2 className="text-lg font-bold md:col-span-2">Billing details (printed on your invoice)</h2>
        <label><span className="label">Name or business name</span>
          <input className="field" name="name" defaultValue={profile?.name} required maxLength={100} /></label>
        <label><span className="label">Mobile number</span>
          <input className="field" name="phone" defaultValue={profile?.phone} required inputMode="numeric" pattern="[6-9][0-9]{9}" /></label>
        <label><span className="label">State</span>
          <select className="field" name="stateCode" defaultValue={profile?.stateCode ?? ''} required>
            <option value="" disabled>Choose…</option>
            {Object.entries(states).sort((a, b) => a[1].localeCompare(b[1])).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select></label>
        <label><span className="label">GSTIN (optional)</span>
          <input className="field" name="gstin" defaultValue={profile?.gstin} maxLength={15} /></label>
        <div className="md:col-span-2"><button className="btn-quiet" disabled={busy}>Save details</button></div>
      </form>

      {!paying && (
        <div>
          <h2 className="mb-2 text-lg font-bold">Choose a plan</h2>
          {!profile && <p className="mb-2 text-sm text-stone-600">Save your billing details first.</p>}
          {access && (
            <p className="mb-2 text-sm text-stone-600">
              You still have time on your current plan. Subscribing now charges a new month today and starts it at once.
            </p>
          )}
          {plans.data?.length === 0 && <p className="text-sm text-stone-500">Plans are coming soon.</p>}
          <div className="grid gap-4 md:grid-cols-3">
            {plans.data?.map((p) => (
              <div key={p.id} className="card space-y-2">
                <p className="font-semibold">{p.name}</p>
                <p className="text-2xl font-bold">{rupees(p.pricePaise)}<span className="text-sm font-normal text-stone-500"> / month</span></p>
                <p className="text-sm text-stone-600">{p.monthlyCredits} credits · {p.dailyVideoLimit} videos a day · up to {p.maxResolution}</p>
                <button className="btn" disabled={busy || !profile} onClick={() => choose(p)}>Subscribe</button>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-stone-500">
            Prices include GST. You approve a monthly auto-payment by UPI or card; the first month is charged then.
          </p>
        </div>
      )}

      <div className="card overflow-x-auto">
        <h2 className="mb-2 text-lg font-bold">Invoices</h2>
        {!invoices.length ? <p className="text-sm text-stone-500">No payments yet.</p> : (
          <table className="table">
            <thead><tr><th className="max-sm:hidden">Date</th><th>Number</th><th className="max-sm:hidden">Type</th><th>Amount</th><th /></tr></thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td className="max-sm:hidden">{date(i.issuedAt)}</td>
                  <td>
                    {i.number}
                    <span className="block text-xs text-stone-500 sm:hidden">{date(i.issuedAt)} · {i.kind === 'INVOICE' ? 'Payment' : 'Refund'}</span>
                  </td>
                  <td className="max-sm:hidden">{i.kind === 'INVOICE' ? 'Payment' : 'Refund'}</td>
                  <td>{rupees(i.totalPaise)}</td>
                  <td>
                    <button className="btn-quiet" onClick={() => run(() => api.download(`/billing/invoices/${i.id}/pdf`, `${i.number.replaceAll('/', '-')}.pdf`))}>
                      Download
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
