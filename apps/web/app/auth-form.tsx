'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const ref = useSearchParams().get('ref') ?? '';
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const signUp = mode === 'register';
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (signUp) api.request<{ signupsOpen: boolean }>('GET', '/site').then((s) => setClosed(!s.signupsOpen), () => {});
  }, [signUp]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      await api.request('POST', `/auth/${mode}`, { ...form, referralCode: form.referralCode || undefined });
      router.push('/dashboard');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-sm px-6 py-16">
      <form onSubmit={submit} className="card space-y-4">
        <h1 className="text-xl font-semibold">{signUp ? 'Create your account' : 'Sign in'}</h1>
        {signUp && (
          <label className="block">
            <span className="label">Name</span>
            <input className="field" name="name" required minLength={2} autoComplete="name" />
          </label>
        )}
        <label className="block">
          <span className="label">Email</span>
          <input className="field" name="email" type="email" required autoComplete="email" />
        </label>
        <label className="block">
          <span className="label">Password</span>
          <input
            className="field" name="password" type="password" required
            minLength={signUp ? 10 : undefined}
            autoComplete={signUp ? 'new-password' : 'current-password'}
          />
        </label>
        {!signUp && (
          <p className="text-right text-sm">
            <Link className="text-indigo-600 underline" href="/forgot-password">Forgot password?</Link>
          </p>
        )}
        {signUp && (
          <label className="block">
            <span className="label">Referral code (optional)</span>
            <input className="field uppercase" name="referralCode" defaultValue={ref} maxLength={16} />
          </label>
        )}
        {closed && <p className="error" role="alert">New sign-ups are paused. Please try again later.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn w-full" disabled={busy || closed}>{signUp ? 'Create account' : 'Sign in'}</button>
        <p className="text-center text-sm text-slate-600">
          {signUp ? 'Already registered? ' : 'New here? '}
          <Link className="text-indigo-600 underline" href={signUp ? '/login' : '/register'}>
            {signUp ? 'Sign in' : 'Create an account'}
          </Link>
        </p>
      </form>
    </main>
  );
}
