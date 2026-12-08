'use client';
import { rupees } from '@avp/client';
import Link from 'next/link';
import { useLoad } from '@/lib/use-load';

interface Plan { id: string; name: string; pricePaise: number; monthlyCredits: number; dailyVideoLimit: number; maxResolution: string }

export default function Pricing() {
  const plans = useLoad<Plan[]>('/plans');
  return (
    <main className="mx-auto max-w-5xl px-6 py-16">
      <h1 className="text-center text-3xl font-bold tracking-tight">Monthly plans</h1>
      <p className="mt-2 text-center text-slate-600">Prices include GST. Cancel any time.</p>
      {plans.error && <p className="error mt-6">{plans.error}</p>}
      {plans.data?.length === 0 && <p className="mt-10 text-center text-slate-500">Plans are coming soon.</p>}
      <div className="mt-10 grid gap-4 md:grid-cols-3">
        {plans.data?.map((p) => (
          <div key={p.id} className="card space-y-3">
            <h2 className="text-lg font-semibold">{p.name}</h2>
            <p className="text-3xl font-bold">{rupees(p.pricePaise)}<span className="text-sm font-normal text-slate-500"> / month</span></p>
            <ul className="space-y-1 text-sm text-slate-600">
              <li>{p.monthlyCredits} credits every month</li>
              <li>Up to {p.dailyVideoLimit} videos a day, previews included</li>
              <li>Quality up to {p.maxResolution}</li>
            </ul>
            <Link className="btn" href="/dashboard/billing">Choose {p.name}</Link>
          </div>
        ))}
      </div>
      <p className="mt-10 text-center text-sm"><Link href="/">Back to home</Link></p>
    </main>
  );
}
