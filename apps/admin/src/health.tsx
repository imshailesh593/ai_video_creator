import { useEffect, useState } from 'react';
import { api } from './providers';
import { Page } from './ui';

type Level = 'ok' | 'warn' | 'fail';
interface Report { level: Level; checks: { name: string; level: Level; detail: string }[] }

const word = { ok: 'Working', warn: 'Check', fail: 'Problem' } as const;
const colour = { ok: 'bg-green-100 text-green-800', warn: 'bg-amber-100 text-amber-800', fail: 'bg-red-100 text-red-800' } as const;

export function SystemHealth() {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const load = () => api.request<Report>('GET', '/admin/health').then(setReport, (e) => setError(e.message));

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => clearInterval(timer);
  }, []);

  return (
    <Page title="System health" error={error} actions={<button className="btn-quiet" onClick={() => void load()}>Refresh</button>}>
      {report && (
        <>
          <p className={`rounded-lg px-4 py-3 text-sm font-medium ${colour[report.level]}`} role="status">
            {report.level === 'ok' ? 'Everything is working.' : report.level === 'warn' ? 'Something needs a look.' : 'Something is wrong.'}
          </p>
          <div className="card divide-y divide-slate-100">
            {report.checks.map((c) => (
              <div key={c.name} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <span className={`mt-0.5 w-20 shrink-0 rounded px-2 py-0.5 text-center text-xs font-semibold ${colour[c.level]}`}>{word[c.level]}</span>
                <div>
                  <p className="font-medium">{c.name}</p>
                  <p className="text-sm text-slate-600">{c.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
