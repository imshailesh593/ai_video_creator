'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

/** Shown until the address is confirmed; a referral payout needs it. */
function VerifyBanner() {
  const me = useLoad<{ emailVerified: boolean; email: string }>('/me');
  const [note, setNote] = useState('');
  if (!me.data || me.data.emailVerified) return null;

  async function resend() {
    try {
      await api.request('POST', '/auth/resend-verification', {});
      setNote('Sent. Check your inbox and spam folder.');
    } catch (e) {
      setNote((e as Error).message);
    }
  }

  return (
    <div className="mb-6 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
      Confirm your email address ({me.data.email}). We sent you a link.{' '}
      <button className="underline" onClick={resend}>Send it again</button>
      {note && <span className="ml-2">{note}</span>}
    </div>
  );
}

interface Site { siteName: string; supportEmail: string; supportPhone: string; announcement: string }

/** The admin's announcement, and how to reach support. Quietly absent if the site settings cannot be loaded. */
function useSite() {
  const [site, setSite] = useState<Site>();
  useEffect(() => {
    api.request<Site>('GET', '/site').then(setSite, () => {});
  }, []);
  return site;
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const site = useSite();
  return (
    <div className="mx-auto max-w-5xl px-6 py-6">
      <nav className="mb-6 flex items-center gap-4 text-sm font-medium">
        <Link href="/dashboard">Overview</Link>
        <Link href="/dashboard/videos">My videos</Link>
        <Link href="/dashboard/billing">Plan &amp; billing</Link>
        <Link href="/dashboard/referrals">Refer &amp; earn</Link>
        <button className="btn-quiet ml-auto" onClick={() => api.logout().then(() => router.push('/login'))}>
          Sign out
        </button>
      </nav>
      {site?.announcement && (
        <div className="mb-6 rounded-md border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900" role="status">
          {site.announcement}
        </div>
      )}
      <VerifyBanner />
      {children}
      {(site?.supportEmail || site?.supportPhone) && (
        <footer className="mt-12 border-t border-slate-200 pt-4 text-sm text-slate-500">
          Need help? {[site.supportEmail, site.supportPhone].filter(Boolean).join(' · ')}
        </footer>
      )}
    </div>
  );
}
