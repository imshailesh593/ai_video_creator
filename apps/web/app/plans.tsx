'use client';
import { rupees } from '@avp/client';
import { Check } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Plan { id: string; name: string; pricePaise: number; monthlyCredits: number; dailyVideoLimit: number; maxResolution: string }

/** The plans on sale, as the admin has set them up. */
export function PlanCards() {
  const [plans, setPlans] = useState<Plan[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    api.request<Plan[]>('GET', '/plans').then(setPlans, (e: Error) => setError(e.message));
  }, []);

  if (error) return <p className="error mx-auto max-w-md">{error}</p>;
  if (plans?.length === 0) return <p className="text-center text-stone-500">Plans are coming soon.</p>;
  return (
    <div className="flex flex-wrap justify-center gap-5">
      {plans?.map((p) => (
        <div key={p.id} className="card flex w-full max-w-xs flex-col gap-5">
          <div>
            <h3 className="text-lg font-bold">{p.name}</h3>
            <p className="mt-2 font-display text-4xl font-extrabold tracking-tight">
              {rupees(p.pricePaise)}
              <span className="font-sans text-sm font-medium text-stone-500"> / month</span>
            </p>
          </div>
          <ul className="flex-1 space-y-2.5 text-stone-600">
            {[`${p.monthlyCredits} credits every month`, `Up to ${p.dailyVideoLimit} videos a day`, `Quality up to ${p.maxResolution}`].map((line) => (
              <li key={line} className="flex gap-2.5">
                <Check className="mt-1 size-4 shrink-0 text-brand-600" aria-hidden />
                {line}
              </li>
            ))}
          </ul>
          <Link className="btn w-full" href="/dashboard/billing">Choose {p.name}</Link>
        </div>
      ))}
    </div>
  );
}
