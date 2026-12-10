import { PlanCards } from '../plans';
import { PublicShell } from '../site-chrome';

export default function Pricing() {
  return (
    <PublicShell>
      <main className="mx-auto max-w-5xl px-5 py-16">
        <h1 className="text-center text-4xl font-extrabold tracking-tight">Monthly plans</h1>
        <p className="mt-3 mb-12 text-center text-lg text-stone-600">Prices include GST. Cancel any time.</p>
        <PlanCards />
        <p className="mx-auto mt-10 max-w-xl text-center text-sm text-stone-500">
          Credits are used when you start making a video, and returned if it cannot be made. Longer and sharper videos use more credits.
        </p>
      </main>
    </PublicShell>
  );
}
