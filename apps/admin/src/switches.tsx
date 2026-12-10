import { useEffect, useState } from 'react';
import { api } from './providers';
import { Page } from './ui';

interface Flag { key: string; label: string; help: string; enabled: boolean }

export function Switches() {
  const [flags, setFlags] = useState<Flag[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    api.request<Flag[]>('GET', '/admin/flags').then(setFlags, (e) => setError(e.message));
  }, []);

  async function toggle(flag: Flag) {
    const word = flag.enabled ? 'Turn off' : 'Turn on';
    if (!window.confirm(`${word} "${flag.label}"?`)) return;
    setError('');
    try {
      setFlags(await api.request<Flag[]>('PUT', `/admin/flags/${flag.key}`, { enabled: !flag.enabled }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Page title="Feature switches" error={error}>
      <p className="text-sm text-stone-600">Use these to pause a part of the service without a release. Changes take effect at once and are written to the audit log.</p>
      <div className="card max-w-2xl divide-y divide-stone-100">
        {flags?.map((flag) => (
          <div key={flag.key} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
            <div className="mr-auto">
              <p className="font-medium">{flag.label}</p>
              <p className="text-sm text-stone-600">{flag.help}</p>
            </div>
            <span className={flag.enabled ? 'text-sm font-semibold text-green-700' : 'text-sm font-semibold text-red-700'}>{flag.enabled ? 'On' : 'Off'}</span>
            <button className="btn-quiet shrink-0 whitespace-nowrap" onClick={() => void toggle(flag)}>{flag.enabled ? 'Turn off' : 'Turn on'}</button>
          </div>
        ))}
      </div>
    </Page>
  );
}
