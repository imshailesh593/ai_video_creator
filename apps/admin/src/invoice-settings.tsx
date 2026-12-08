import { useEffect, useState, type FormEvent } from 'react';
import { api } from './providers';
import { Page } from './ui';

const fields = {
  legalName: 'Registered business name',
  address: 'Registered address',
  gstin: 'GSTIN (leave blank if not registered: no GST is shown)',
  stateCode: 'GST state code (Maharashtra is 27)',
  sac: 'SAC code',
  prefix: 'Invoice number prefix (1–2 letters)',
} as const;

type Settings = Record<keyof typeof fields, string>;

export function InvoiceSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [message, setMessage] = useState({ text: '', ok: true });

  useEffect(() => {
    api.request<Settings>('GET', '/admin/invoice-settings').then(setSettings, (e) => setMessage({ text: e.message, ok: false }));
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      setSettings(await api.request<Settings>('PUT', '/admin/invoice-settings', body));
      setMessage({ text: 'Saved', ok: true });
    } catch (e) {
      setMessage({ text: (e as Error).message, ok: false });
    }
  }

  return (
    <Page title="Invoice details">
      <p className="text-sm text-slate-600">Customers cannot subscribe until the business name and address are filled in. Ask your CA to confirm these.</p>
      {message.text && <p className={message.ok ? 'notice' : 'error'}>{message.text}</p>}
      {settings && (
        <form onSubmit={save} className="card max-w-md space-y-4">
          {Object.entries(fields).map(([name, label]) => (
            <label key={name} className="block">
              <span className="label">{label}</span>
              {name === 'address'
                ? <textarea className="field" name={name} rows={3} defaultValue={settings.address} required />
                : <input className="field" name={name} defaultValue={settings[name as keyof Settings]} required={name !== 'gstin'} />}
            </label>
          ))}
          <button className="btn">Save</button>
        </form>
      )}
    </Page>
  );
}
