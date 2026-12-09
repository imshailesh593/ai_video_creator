import { useEffect, useState, type FormEvent } from 'react';
import { api } from './providers';
import { Page } from './ui';

interface Site { siteName: string; supportEmail: string; supportPhone: string; announcement: string }

export function SiteSettings() {
  const [site, setSite] = useState<Site>();
  const [message, setMessage] = useState({ text: '', ok: true });
  useEffect(() => {
    api.request<Site>('GET', '/admin/site').then(setSite, (e) => setMessage({ text: e.message, ok: false }));
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      setSite(await api.request<Site>('PUT', '/admin/site', body));
      setMessage({ text: 'Saved', ok: true });
    } catch (e) {
      setMessage({ text: (e as Error).message, ok: false });
    }
  }

  return (
    <Page title="Site settings">
      {message.text && <p className={message.ok ? 'notice' : 'error'}>{message.text}</p>}
      {site && (
        <form onSubmit={save} className="card max-w-md space-y-4">
          <label className="block"><span className="label">Site name</span>
            <input className="field" name="siteName" defaultValue={site.siteName} maxLength={60} required /></label>
          <label className="block"><span className="label">Support email</span>
            <input className="field" name="supportEmail" type="email" defaultValue={site.supportEmail} maxLength={120} /></label>
          <label className="block"><span className="label">Support phone</span>
            <input className="field" name="supportPhone" defaultValue={site.supportPhone} maxLength={30} /></label>
          <label className="block"><span className="label">Announcement banner (shown to every customer; leave blank for none)</span>
            <textarea className="field" name="announcement" rows={2} defaultValue={site.announcement} maxLength={300} /></label>
          <button className="btn">Save</button>
        </form>
      )}
    </Page>
  );
}
