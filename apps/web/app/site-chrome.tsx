'use client';
import { Clapperboard } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';

export interface Site {
  siteName: string; supportEmail: string; supportPhone: string; announcement: string;
}

/** Name, support contacts and banner set by the admin. The pages still work if this cannot be loaded. */
export function useSite() {
  const [site, setSite] = useState<Site>();
  useEffect(() => {
    api.request<Site>('GET', '/site').then(setSite, () => {});
  }, []);
  return site;
}

export function Brand({ name, light = false }: { name?: string; light?: boolean }) {
  return (
    <Link href="/" className={`flex items-center gap-2.5 font-display text-lg font-bold tracking-tight ${light ? 'text-white' : 'text-ink-900'}`}>
      <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-marigold to-brand-600 text-white shadow-sm">
        <Clapperboard className="size-5" aria-hidden />
      </span>
      {name || 'AI Video'}
    </Link>
  );
}

/** Header and footer of the public pages. */
export function PublicShell({ children }: { children: ReactNode }) {
  const site = useSite();
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-ink-950/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-5 py-3.5">
          <Brand name={site?.siteName} light />
          <nav className="ml-auto flex items-center gap-1 text-sm font-semibold text-stone-300">
            <Link className="hidden rounded-lg px-3 py-2 hover:text-white md:block" href="/#how">How it works</Link>
            <Link className="hidden rounded-lg px-3 py-2 hover:text-white md:block" href="/#features">Features</Link>
            <Link className="hidden rounded-lg px-3 py-2 hover:text-white sm:block" href="/pricing">Pricing</Link>
            <Link className="rounded-lg px-3 py-2 hover:text-white" href="/login">Sign in</Link>
            <Link className="btn ml-1 hidden min-[400px]:inline-flex" href="/register">Create account</Link>
          </nav>
        </div>
      </header>
      <div className="flex-1">{children}</div>
      <footer className="border-t border-white/10 bg-ink-950 text-sm text-stone-400">
        <div className="mx-auto grid max-w-6xl gap-8 px-5 py-12 sm:grid-cols-3">
          <div className="space-y-3">
            <Brand name={site?.siteName} light />
            <p>Marketing videos for local businesses, in Marathi, Hindi and English.</p>
          </div>
          <div className="space-y-2">
            <p className="font-semibold text-white">Explore</p>
            <p><Link className="hover:text-white" href="/#how">How it works</Link></p>
            <p><Link className="hover:text-white" href="/pricing">Pricing</Link></p>
            <p><Link className="hover:text-white" href="/register">Create account</Link></p>
          </div>
          {(site?.supportEmail || site?.supportPhone) && (
            <div className="space-y-2">
              <p className="font-semibold text-white">Need help?</p>
              {site.supportEmail && <p><a className="hover:text-white" href={`mailto:${site.supportEmail}`}>{site.supportEmail}</a></p>}
              {site.supportPhone && <p><a className="hover:text-white" href={`tel:${site.supportPhone.replaceAll(' ', '')}`}>{site.supportPhone}</a></p>}
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
