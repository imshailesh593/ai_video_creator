'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';

export default function Page() {
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get('password');
    // The token is after "#", so it never appears in server logs.
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
    setBusy(true);
    setError('');
    try {
      await api.request('POST', '/auth/reset-password', { token, password });
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <main className="mx-auto max-w-sm px-6 py-16">
      <form onSubmit={submit} className="card space-y-4">
        <h1 className="text-xl font-semibold">Choose a new password</h1>
        {done ? (
          <p className="text-sm text-slate-600" role="status">
            Your password is changed.{' '}
            <Link className="text-indigo-600 underline" href="/login">Sign in</Link>
          </p>
        ) : (
          <>
            <label className="block">
              <span className="label">New password (at least 10 characters)</span>
              <input
                className="field" name="password" type="password" required
                minLength={10} maxLength={128} autoComplete="new-password"
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}{' '}
                <Link className="underline" href="/forgot-password">Get a new link</Link>
              </p>
            )}
            <button className="btn w-full" disabled={busy}>Save password</button>
          </>
        )}
      </form>
    </main>
  );
}
