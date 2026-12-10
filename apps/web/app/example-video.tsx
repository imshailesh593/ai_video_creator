import { Phone, Volume2 } from 'lucide-react';

const scenes = [
  { background: 'from-amber-500 via-orange-600 to-rose-800', emoji: '🪔', text: 'दिवाळी ऑफर', small: 'ताजी मिठाई' },
  { background: 'from-fuchsia-700 via-rose-700 to-orange-700', emoji: '🍬', text: '१०% सूट', small: 'या आठवड्यात' },
];

/** A drawing of what a finished video looks like. It is an illustration, and says so. */
export function ExampleVideo() {
  return (
    <figure className="mx-auto w-full max-w-[270px]">
      <div className="rounded-[2.5rem] border border-white/15 bg-ink-800 p-2.5 shadow-2xl shadow-black/50">
        <div className="relative aspect-[9/16] overflow-hidden rounded-[2rem] bg-ink-950">
          <div className="reel absolute inset-0" lang="mr">
            {scenes.map((s) => (
              <div key={s.text} className={`absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b ${s.background} text-white`}>
                <span className="text-7xl drop-shadow-lg" aria-hidden>{s.emoji}</span>
                <p className="mt-6 text-4xl font-bold drop-shadow">{s.text}</p>
                <p className="mt-1 text-lg text-white/85">{s.small}</p>
              </div>
            ))}
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#1f3a5f] px-6 text-center text-white">
              <p className="text-3xl font-bold">श्री स्वीट्स</p>
              <p className="mt-3 text-lg text-marigold">आजच भेट द्या</p>
              <span className="mt-6 h-px w-16 bg-white/40" />
              <p className="mt-6 flex items-center gap-2 text-sm text-white/90"><Phone className="size-4" aria-hidden /> 98765 43210</p>
              <p className="text-sm text-white/70">Kothrud, Pune</p>
            </div>
          </div>
          <div className="absolute inset-x-4 top-4 h-1 overflow-hidden rounded-full bg-white/25">
            <div className="reel-bar h-full bg-white" />
          </div>
          <span className="absolute bottom-4 left-4 flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-1 text-xs font-semibold text-white">
            <Volume2 className="size-3.5" aria-hidden /> मराठी voice
          </span>
        </div>
      </div>
      <figcaption className="mt-3 text-center text-xs text-stone-400">Illustration of a finished 9:16 video</figcaption>
    </figure>
  );
}
