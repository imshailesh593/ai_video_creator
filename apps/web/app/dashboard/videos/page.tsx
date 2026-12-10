'use client';
import { date } from '@avp/client';
import { ChevronRight, Clapperboard, Plus } from 'lucide-react';
import Link from 'next/link';
import { useLoad } from '@/lib/use-load';

interface Project { id: string; title: string; targetSeconds: number; createdAt: string }

export default function Videos() {
  const { data, error } = useLoad<Project[]>('/projects');
  return (
    <div className="space-y-4">
      <div className="flex items-center">
        <h1 className="mr-auto text-3xl font-extrabold tracking-tight">My videos</h1>
        <Link className="btn" href="/dashboard/videos/new"><Plus className="size-4" aria-hidden />New video</Link>
      </div>
      {error && <p className="error">{error}</p>}
      {data?.length ? (
        <ul className="grid gap-4 sm:grid-cols-2">
          {data.map((p) => (
            <li key={p.id}>
              <Link className="card group flex items-center gap-4 transition hover:border-brand-300" href={`/dashboard/videos/${p.id}`}>
                <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-ink-900 text-marigold"><Clapperboard className="size-5" aria-hidden /></span>
                <span className="mr-auto min-w-0">
                  <span className="block truncate text-lg font-bold group-hover:text-brand-700">{p.title}</span>
                  <span className="block text-sm text-stone-500">{p.targetSeconds}s · {date(p.createdAt)}</span>
                </span>
                <ChevronRight className="size-5 shrink-0 text-stone-400" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="card py-12 text-center">
          <Clapperboard className="mx-auto size-10 text-brand-300" aria-hidden />
          <p className="mt-3 text-stone-500">{data ? 'No videos yet.' : 'Loading…'}</p>
        </div>
      )}
    </div>
  );
}
