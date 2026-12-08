import { useEffect, useState, type FormEvent } from 'react';
import { api } from './providers';
import { Page } from './ui';

interface Config {
  enabled: boolean; commissionBps: number; maxPaymentsPerReferee: number | null; holdDays: number;
  minPayoutPaise: number; tdsRateBps: number; tdsThresholdPaise: number;
}

export function ReferralSettings() {
  const [config, setConfig] = useState<Config>();
  const [message, setMessage] = useState({ text: '', ok: true });

  useEffect(() => {
    api.request<Config>('GET', '/admin/referral-config').then(setConfig, (e) => setMessage({ text: e.message, ok: false }));
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const number = (name: string) => Number(form.get(name));
    if (!window.confirm('Change the referral programme? New rates apply to future payments.')) return;
    try {
      setConfig(
        await api.request<Config>('PUT', '/admin/referral-config', {
          enabled: form.get('enabled') === 'on',
          commissionBps: Math.round(number('commission') * 100),
          maxPaymentsPerReferee: form.get('maxPayments') ? number('maxPayments') : null,
          holdDays: number('holdDays'),
          minPayoutPaise: Math.round(number('minPayout') * 100),
          tdsRateBps: Math.round(number('tdsRate') * 100),
          tdsThresholdPaise: Math.round(number('tdsThreshold') * 100),
        }),
      );
      setMessage({ text: 'Saved', ok: true });
    } catch (e) {
      setMessage({ text: (e as Error).message, ok: false });
    }
  }

  const field = (name: string, label: string, value: number | string, step = '1') => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="field" name={name} type="number" min="0" step={step} defaultValue={value} required={name !== 'maxPayments'} />
    </label>
  );

  return (
    <Page title="Referral settings">
      {message.text && <p className={message.ok ? 'notice' : 'error'}>{message.text}</p>}
      {config && (
        <form onSubmit={save} className="card max-w-md space-y-4">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="enabled" defaultChecked={config.enabled} /> Programme is on (one level)
          </label>
          {field('commission', 'Commission, % of amount before GST', config.commissionBps / 100, '0.01')}
          {field('maxPayments', 'Payments per referred customer that earn (blank = all)', config.maxPaymentsPerReferee ?? '')}
          {field('holdDays', 'Hold period, days', config.holdDays)}
          {field('minPayout', 'Minimum withdrawal, ₹', config.minPayoutPaise / 100, '0.01')}
          {field('tdsRate', 'TDS rate, % (confirm with your CA)', config.tdsRateBps / 100, '0.01')}
          {field('tdsThreshold', 'TDS threshold per tax year, ₹', config.tdsThresholdPaise / 100)}
          <button className="btn">Save</button>
        </form>
      )}
    </Page>
  );
}
