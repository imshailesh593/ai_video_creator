import { rupees } from '@avp/client';
import { useTable } from '@refinedev/core';
import { useState, type FormEvent } from 'react';
import { Page, useAction } from './ui';

interface Plan {
  id: string; code: string; name: string; pricePaise: number; gstRateBps: number; monthlyCredits: number;
  dailyVideoLimit: number; maxResolution: string; active: boolean;
}

export function Plans() {
  const { result, tableQuery } = useTable<Plan>({ resource: 'plans', syncWithLocation: false });
  const { run, error, busy } = useAction();
  const [editing, setEditing] = useState<Plan | 'new'>();
  const plan = editing === 'new' ? undefined : editing;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const number = (name: string) => Number(form.get(name));
    const body = {
      code: form.get('code'),
      name: form.get('name'),
      pricePaise: Math.round(number('price') * 100),
      gstRateBps: Math.round(number('gst') * 100),
      monthlyCredits: number('monthlyCredits'),
      dailyVideoLimit: number('dailyVideoLimit'),
      maxResolution: form.get('maxResolution'),
      active: form.get('active') === 'on',
    };
    const ok = await run(plan ? 'PUT' : 'POST', plan ? `/admin/plans/${plan.id}` : '/admin/plans', body);
    if (ok) setEditing(undefined);
  }

  const input = (name: string, label: string, value: string | number | undefined, extra: object = {}) => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="field" name={name} defaultValue={value} required {...extra} />
    </label>
  );

  return (
    <Page title="Plans" error={error || tableQuery.error?.message} actions={<button className="btn" onClick={() => setEditing('new')}>New plan</button>}>
      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>Plan</th><th>Monthly price</th><th>Credits</th><th>Videos a day</th><th>Quality</th><th>On sale</th><th /></tr></thead>
          <tbody>
            {result.data.map((p) => (
              <tr key={p.id}>
                <td>{p.name}<span className="block text-xs text-slate-500">{p.code}</span></td>
                <td>{rupees(p.pricePaise)}</td>
                <td>{p.monthlyCredits}</td>
                <td>{p.dailyVideoLimit}</td>
                <td>{p.maxResolution}</td>
                <td>{p.active ? 'Yes' : 'No'}</td>
                <td><button className="btn-quiet" onClick={() => setEditing(p)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!result.data.length && !tableQuery.isLoading && <p className="p-3 text-sm text-slate-500">No plans yet.</p>}
      </div>

      {editing && (
        <form key={plan?.id ?? 'new'} onSubmit={save} className="card grid max-w-xl gap-3 md:grid-cols-2">
          <h2 className="font-semibold md:col-span-2">{plan ? `Edit ${plan.name}` : 'New plan'}</h2>
          {input('name', 'Name', plan?.name)}
          {input('code', 'Code', plan?.code, { pattern: '[a-z0-9-]{2,30}' })}
          {input('price', 'Monthly price in ₹, GST included', plan ? plan.pricePaise / 100 : undefined, { type: 'number', min: 1, max: 15000, step: '0.01' })}
          {input('gst', 'GST %', plan ? plan.gstRateBps / 100 : 18, { type: 'number', min: 0, max: 28, step: '0.01' })}
          {input('monthlyCredits', 'Credits per month', plan?.monthlyCredits, { type: 'number', min: 0 })}
          {input('dailyVideoLimit', 'Videos per day (previews count)', plan?.dailyVideoLimit ?? 3, { type: 'number', min: 1 })}
          <label className="block">
            <span className="label">Highest quality</span>
            <select className="field" name="maxResolution" defaultValue={plan?.maxResolution ?? '720p'}>
              <option>360p</option><option>720p</option><option>1080p</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="active" defaultChecked={plan?.active ?? true} /> On sale
          </label>
          <p className="text-sm text-slate-500 md:col-span-2">Changes apply to new subscriptions. Existing subscribers keep the price and credits they signed up for.</p>
          <div className="flex gap-2 md:col-span-2">
            <button className="btn" disabled={busy}>Save</button>
            <button type="button" className="btn-quiet" onClick={() => setEditing(undefined)}>Cancel</button>
          </div>
        </form>
      )}
    </Page>
  );
}
