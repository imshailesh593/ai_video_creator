'use client';
import { date } from '@avp/client';
import Link from 'next/link';
import { useLoad } from '@/lib/use-load';

interface Project { id: string; title: string; targetSeconds: number; createdAt: string }

export default function Videos() {
  const { data, error } = useLoad<Project[]>('/projects');
  return (
    <div className="space-y-4">
      <div className="flex items-center">
        <h1 className="mr-auto text-2xl font-semibold">My videos</h1>
        <Link className="btn" href="/dashboard/videos/new">New video</Link>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="card">
        {data?.length ? (
          <ul className="divide-y divide-slate-100">
            {data.map((p) => (
              <li key={p.id} className="py-2">
                <Link className="font-medium text-indigo-600" href={`/dashboard/videos/${p.id}`}>{p.title}</Link>
                <span className="ml-2 text-sm text-slate-500">{p.targetSeconds}s · {date(p.createdAt)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">{data ? 'No videos yet.' : 'Loading…'}</p>
        )}
      </div>
    </div>
  );
}
