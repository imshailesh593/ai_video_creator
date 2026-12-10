'use client';
import Link from 'next/link';
import { AuthLayout } from '../auth-layout';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';

export default function Page() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = new FormData(event.currentTarget).get('email');
    setBusy(true);
    setError('');
    try {
      await api.request('POST', '/auth/forgot-password', { email });
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <AuthLayout>
      <form onSubmit={submit} className="card space-y-5 sm:p-8">
        <h1 className="text-2xl font-extrabold tracking-tight">Reset your password</h1>
        {sent ? (
          <p className="text-sm text-stone-600" role="status">
            If an account uses that address, we have sent it a link. It works for 30 minutes; check your spam folder too.
          </p>
        ) : (
          <>
            <label className="block">
              <span className="label">Email</span>
              <input className="field" name="email" type="email" required autoComplete="email" />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn w-full" disabled={busy}>Send reset link</button>
          </>
        )}
        <p className="text-center text-sm">
          <Link className="link" href="/login">Back to sign in</Link>
        </p>
      </form>
    </AuthLayout>
  );
}
