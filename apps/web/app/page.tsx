import Link from 'next/link';

export default function Home() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-24 text-center">
      <h1 className="text-4xl font-bold tracking-tight">Marketing videos for your business</h1>
      <p className="mt-4 text-lg text-slate-600">
        Describe your offer, approve the script, preview a draft, then download a 30–60 second video.
      </p>
      <div className="mt-8 flex justify-center gap-3">
        <Link className="btn" href="/register">Create account</Link>
        <Link className="btn-quiet" href="/pricing">Pricing</Link>
        <Link className="btn-quiet" href="/login">Sign in</Link>
      </div>
    </main>
  );
}
