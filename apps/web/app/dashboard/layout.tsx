'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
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
      {children}
    </div>
  );
}
