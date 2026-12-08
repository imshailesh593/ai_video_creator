import { useInvalidate } from '@refinedev/core';
import { useState, type ReactNode } from 'react';
import { api } from './providers';

/** Runs a write call, shows any error, then refreshes every list. */
export function useAction() {
  const invalidate = useInvalidate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(method: string, path: string, body: unknown = {}) {
    setBusy(true);
    setError('');
    let ok = true;
    try {
      await api.request(method, path, body);
    } catch (e) {
      setError((e as Error).message);
      ok = false;
    }
    for (const resource of ['users', 'payouts', 'audit', 'renders', 'plans', 'payments']) {
      await invalidate({ resource, invalidates: ['list'] });
    }
    setBusy(false);
    return ok;
  }
  return { run, error, busy };
}

export function Pager({ page, pages, go }: { page: number; pages: number; go: (page: number) => void }) {
  return (
    <div className="mt-3 flex items-center gap-2 text-sm">
      <button className="btn-quiet" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</button>
      <span>Page {page} of {Math.max(pages, 1)}</span>
      <button className="btn-quiet" disabled={page >= pages} onClick={() => go(page + 1)}>Next</button>
    </div>
  );
}

export function Page({ title, error, actions, children }: { title: string; error?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="mr-auto text-2xl font-semibold">{title}</h1>
        {actions}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {children}
    </section>
  );
}
