'use client';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Brand, useSite } from './site-chrome';

/** Sign-in and password screens: the pitch on one side, the form on the other. */
export function AuthLayout({ children }: { children: ReactNode }) {
  const site = useSite();
  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-ink-950 p-12 text-white lg:flex">
        <div className="pointer-events-none absolute -right-32 -bottom-32 size-[30rem] rounded-full bg-brand-600/35 blur-3xl" />
        <Brand name={site?.siteName} light />
        <div className="relative max-w-md">
          <p className="font-display text-4xl leading-tight font-extrabold">Videos that bring customers to your door</p>
          <p className="mt-3 text-xl text-marigold" lang="mr">तुमच्या दुकानासाठी जाहिरात व्हिडिओ</p>
          <ul className="mt-8 space-y-3 text-stone-300">
            {['Marathi, Hindi or English voiceover', 'You approve the script first', 'Your name and number on the closing card'].map((t) => (
              <li key={t} className="flex gap-3"><Check className="mt-1 size-5 shrink-0 text-marigold" aria-hidden /> {t}</li>
            ))}
          </ul>
        </div>
        <p className="relative text-sm text-stone-500">15–30 second videos for local businesses</p>
      </aside>
      <main className="flex flex-col items-center justify-center px-5 py-10">
        <div className="mb-8 lg:hidden"><Brand name={site?.siteName} /></div>
        <div className="w-full max-w-md">{children}</div>
      </main>
    </div>
  );
}
