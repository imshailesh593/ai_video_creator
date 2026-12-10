'use client';
import { Clapperboard, CreditCard, Gift, LayoutDashboard, LogOut } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { Brand, useSite } from '../site-chrome';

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
    <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
      Confirm your email address ({me.data.email}). We sent you a link.{' '}
      <button className="underline" onClick={resend}>Send it again</button>
      {note && <span className="ml-2">{note}</span>}
    </div>
  );
}

const tabs = [
  { href: '/dashboard', label: 'Overview', icon: LayoutDashboard },
  { href: '/dashboard/videos', label: 'My videos', icon: Clapperboard },
  { href: '/dashboard/billing', label: 'Plan & billing', icon: CreditCard },
  { href: '/dashboard/referrals', label: 'Refer & earn', icon: Gift },
];

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const site = useSite();
  const active = (href: string) => (href === '/dashboard' ? path === href : path.startsWith(href));
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-20 border-b border-stone-200 bg-white/95 backdrop-blur">
        <div className="mx-auto max-w-5xl px-5">
          <div className="flex items-center gap-4 py-3">
            <Brand name={site?.siteName} />
            <button className="btn-quiet ml-auto" onClick={() => api.logout().then(() => router.push('/login'))}>
              <LogOut className="size-4" aria-hidden />Sign out
            </button>
          </div>
          <nav className="-mb-px flex justify-between gap-1 overflow-x-auto sm:justify-start">
            {tabs.map(({ href, label, icon: Icon }) => (
              <Link
                key={href} href={href} aria-current={active(href) ? 'page' : undefined}
                className={`flex shrink-0 items-center gap-2 border-b-2 px-0.5 py-2.5 text-sm font-semibold whitespace-nowrap sm:px-3.5 ${active(href) ? 'border-brand-600 text-brand-700' : 'border-transparent text-stone-500 hover:text-ink-900'}`}
              >
                <Icon className="hidden size-4 sm:block" aria-hidden />{label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <div className="mx-auto w-full max-w-5xl flex-1 px-5 py-8">
        {site?.announcement && (
          <div className="mb-6 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm font-medium text-brand-900" role="status">
            {site.announcement}
          </div>
        )}
        <VerifyBanner />
        {children}
      </div>
      {(site?.supportEmail || site?.supportPhone) && (
        <footer className="border-t border-stone-200 py-5 text-center text-sm text-stone-500">
          Need help? {[site.supportEmail, site.supportPhone].filter(Boolean).join(' · ')}
        </footer>
      )}
    </div>
  );
}
