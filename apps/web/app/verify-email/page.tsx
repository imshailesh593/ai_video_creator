'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

export default function Page() {
  const [state, setState] = useState<'working' | 'done' | string>('working');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // The token is after "#", so it never appears in server logs.
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
    api.request('POST', '/auth/verify-email', { token }).then(
      () => setState('done'),
      (e: Error) => setState(e.message),
    );
  }, []);

  return (
    <main className="mx-auto max-w-sm px-6 py-16">
      <div className="card space-y-4">
        <h1 className="text-xl font-semibold">Confirm your email</h1>
        {state === 'working' && <p className="text-sm text-slate-600">One moment…</p>}
        {state === 'done' && <p className="text-sm text-slate-600" role="status">Your email address is confirmed.</p>}
        {state !== 'working' && state !== 'done' && <p className="error" role="alert">{state}</p>}
        <Link className="btn w-full text-center" href="/dashboard">Go to your dashboard</Link>
      </div>
    </main>
  );
}
