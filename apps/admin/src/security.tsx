import { startRegistration } from '@simplewebauthn/browser';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from './providers';
import { Page } from './ui';

interface Security { authenticatorApp: boolean; keys: { id: string; name: string; createdAt: string; lastUsedAt: string | null }[] }

export function Security() {
  const [data, setData] = useState<Security>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = () => api.request<Security>('GET', '/admin/security').then(setData, (e) => setError(e.message));
  useEffect(() => void load(), []);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get('name')).trim();
    setError('');
    setNotice('');
    try {
      const { challengeId, options } = await api.request('POST', '/auth/webauthn/register/options', {});
      const response = await startRegistration({ optionsJSON: options });
      await api.request('POST', '/auth/webauthn/register/verify', { challengeId, response, name });
      form.reset();
      setNotice('Security key added');
      await load();
    } catch (e) {
      setError(e instanceof Error && e.name === 'NotAllowedError' ? 'The security key was not used.' : (e as Error).message);
    }
  }

  async function remove(id: string, name: string) {
    if (!window.confirm(`Remove "${name}"? It will no longer open this admin panel.`)) return;
    setError('');
    setNotice('');
    try {
      setData(await api.request<Security>('DELETE', `/admin/security/keys/${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Page title="Security" error={error}>
      {notice && <p className="notice">{notice}</p>}
      <div className="card max-w-xl space-y-3">
        <h2 className="text-lg font-bold">Second factor for signing in</h2>
        <p className="text-sm text-stone-600">
          Authenticator app: <strong>{data?.authenticatorApp ? 'on' : 'off'}</strong>. Keep at least one second factor, and add a spare key in case one is lost.
        </p>
        {data?.keys.length === 0 && <p className="text-sm text-stone-500">No security keys yet.</p>}
        <ul className="divide-y divide-stone-100">
          {data?.keys.map((k) => (
            <li key={k.id} className="flex items-center gap-3 py-2">
              <div className="mr-auto">
                <p className="font-medium">{k.name}</p>
                <p className="text-xs text-stone-500">
                  Added {new Date(k.createdAt).toLocaleDateString('en-IN')}
                  {k.lastUsedAt ? `, last used ${new Date(k.lastUsedAt).toLocaleDateString('en-IN')}` : ', not used yet'}
                </p>
              </div>
              <button className="btn-quiet" onClick={() => void remove(k.id, k.name)}>Remove</button>
            </li>
          ))}
        </ul>
        <form onSubmit={add} className="flex gap-2 pt-2">
          <input className="field" name="name" placeholder="Name, for example Office key" maxLength={40} required />
          <button className="btn whitespace-nowrap">Add a key</button>
        </form>
      </div>
    </Page>
  );
}
