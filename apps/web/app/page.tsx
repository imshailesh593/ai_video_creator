import {
  ArrowRight, BadgeIndianRupee, Check, Gift, ImagePlus, Languages, Mic, PencilLine, RectangleVertical,
  ShieldCheck, Sparkles, Store, Type,
} from 'lucide-react';
import Link from 'next/link';
import { ExampleVideo } from './example-video';
import { PlanCards } from './plans';
import { PublicShell } from './site-chrome';

const steps = [
  { icon: Store, title: 'Tell us about your offer', text: 'Your business name, what you want to promote and who it is for. Add up to three photos if you like.' },
  { icon: PencilLine, title: 'Check and approve the script', text: 'Read every scene, change the words or the text on screen, and approve it when it sounds like you.' },
  { icon: Sparkles, title: 'Download your video', text: 'We make the scenes, add the voice and text, and join them. Share it on WhatsApp, Instagram or YouTube.' },
];

const features = [
  { icon: Mic, title: 'Voiceover in your language', text: 'A voiceover reads your script in Marathi, Hindi or English.' },
  { icon: Type, title: 'Text on screen', text: 'Your offer written across the video, with proper Devanagari lettering.' },
  { icon: Store, title: 'A closing card with your contact', text: 'End on your shop name, your message and your phone number or address, in your colour.' },
  { icon: ImagePlus, title: 'Your own photos', text: 'Upload photos of your products or shop to guide how the video looks.' },
  { icon: RectangleVertical, title: 'Tall or wide', text: 'Vertical for Reels, Shorts and WhatsApp Status, or horizontal for YouTube and screens.' },
  { icon: ShieldCheck, title: 'No credits lost on failures', text: 'If a video cannot be made, the credits go straight back to your account.' },
];

const businesses = ['Sweet shops', 'Clinics', 'Coaching classes', 'Salons', 'Boutiques', 'Restaurants', 'Jewellers', 'Mobile stores', 'Real estate', 'Gyms'];

const questions = [
  ['Do I need to film anything?', 'No. You describe your offer in a few lines. Photos are optional.'],
  ['Can I change the script?', 'Yes. You see the whole script first and can edit it. Credits are used only when you start making the video.'],
  ['How long are the videos?', 'You choose 15, 20, 25 or 30 seconds. The closing card, if you keep it, adds three seconds.'],
  ['How do I pay?', 'A monthly plan, paid by UPI or card through Cashfree. You get a GST invoice for every payment.'],
  ['Can I stop my plan?', 'Yes, at any time. You keep it until the month you have paid for ends.'],
];

function Heading({ eyebrow, title, text }: { eyebrow: string; title: string; text?: string }) {
  return (
    <div className="mx-auto mb-12 max-w-2xl text-center">
      <p className="text-sm font-bold tracking-widest text-brand-700 uppercase">{eyebrow}</p>
      <h2 className="mt-3 text-3xl font-extrabold tracking-tight sm:text-4xl">{title}</h2>
      {text && <p className="mt-4 text-lg text-stone-600">{text}</p>}
    </div>
  );
}

export default function Home() {
  return (
    <PublicShell>
      <section className="relative overflow-hidden bg-ink-950 text-white">
        <div className="pointer-events-none absolute -top-40 -right-20 size-[36rem] rounded-full bg-brand-600/30 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-52 -left-32 size-[32rem] rounded-full bg-fuchsia-700/20 blur-3xl" />
        <div className="relative mx-auto grid max-w-6xl items-center gap-14 px-5 py-16 lg:grid-cols-[1.25fr_1fr] lg:py-24">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-1.5 text-sm font-semibold text-marigold">
              <Languages className="size-4" aria-hidden /> मराठी · हिन्दी · English
            </p>
            <h1 className="mt-6 text-4xl leading-[1.05] font-extrabold tracking-tight sm:text-6xl">
              Marketing videos for your <span className="bg-gradient-to-r from-marigold to-brand-400 bg-clip-text text-transparent">business</span>
            </h1>
            <p className="mt-4 text-2xl font-semibold text-stone-200" lang="mr">तुमच्या दुकानासाठी जाहिरात व्हिडिओ</p>
            <p className="mt-5 max-w-xl text-lg text-stone-300">
              Describe your offer, approve the script, then download a 15–30 second video with voice, on-screen text and your contact details. No camera or editing needed.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <Link className="btn px-6 py-3.5 text-base" href="/register">Create account <ArrowRight className="size-4" aria-hidden /></Link>
              <Link className="inline-flex items-center rounded-xl border border-white/20 px-6 py-3.5 font-semibold text-white transition hover:bg-white/10" href="/pricing">Pricing</Link>
            </div>
            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-stone-300">
              {['Edit the script before you pay credits', 'GST invoice', 'Cancel any time'].map((t) => (
                <li key={t} className="flex items-center gap-2"><Check className="size-4 text-marigold" aria-hidden /> {t}</li>
              ))}
            </ul>
          </div>
          <ExampleVideo />
        </div>
      </section>

      <section className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-2.5 px-5 py-6">
          <span className="mr-2 text-sm font-semibold text-stone-500">Made for</span>
          {businesses.map((b) => <span key={b} className="badge badge-plain px-3.5 py-1.5 text-sm">{b}</span>)}
        </div>
      </section>

      <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-5 py-20">
        <Heading eyebrow="How it works" title="Three steps to your video" />
        <ol className="grid gap-5 md:grid-cols-3">
          {steps.map(({ icon: Icon, title, text }, i) => (
            <li key={title} className="card relative">
              <span className="absolute top-4 right-5 font-display text-6xl font-extrabold text-brand-100" aria-hidden>{i + 1}</span>
              <span className="relative grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand-700"><Icon className="size-6" aria-hidden /></span>
              <h3 className="relative mt-5 text-xl font-bold">{title}</h3>
              <p className="relative mt-2 text-stone-600">{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section id="features" className="scroll-mt-20 bg-white py-20">
        <div className="mx-auto max-w-6xl px-5">
          <Heading eyebrow="What you get" title="Everything a local advertisement needs" />
          <div className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
            {features.map(({ icon: Icon, title, text }) => (
              <div key={title} className="flex gap-4">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-ink-900 text-marigold"><Icon className="size-5" aria-hidden /></span>
                <div>
                  <h3 className="text-lg font-bold">{title}</h3>
                  <p className="mt-1 text-stone-600">{text}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="pricing" className="mx-auto max-w-6xl scroll-mt-20 px-5 py-20">
        <Heading eyebrow="Pricing" title="Simple monthly plans" text="Prices include GST. Cancel any time." />
        <PlanCards />
      </section>

      <section className="mx-auto max-w-6xl px-5">
        <div className="flex flex-col items-start gap-6 rounded-3xl bg-gradient-to-br from-brand-100 to-amber-100 p-8 sm:p-10 md:flex-row md:items-center">
          <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-white text-brand-700 shadow-sm"><Gift className="size-7" aria-hidden /></span>
          <div className="mr-auto">
            <h2 className="text-2xl font-extrabold">Refer another business, earn money</h2>
            <p className="mt-1 text-stone-700">Share your link. When someone who joins through it pays for a plan, you earn a commission, paid to your UPI ID.</p>
          </div>
          <Link className="btn shrink-0" href="/register"><BadgeIndianRupee className="size-4" aria-hidden /> Get your link</Link>
        </div>
      </section>

      <section className="mx-auto max-w-3xl px-5 py-20">
        <Heading eyebrow="Questions" title="Good to know" />
        <div className="divide-y divide-stone-200 rounded-2xl border border-stone-200 bg-white">
          {questions.map(([question, answer]) => (
            <details key={question} className="group px-6 py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-lg font-semibold">
                {question}
                <span className="text-2xl text-brand-700 transition group-open:rotate-45" aria-hidden>+</span>
              </summary>
              <p className="mt-2 text-stone-600">{answer}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="bg-ink-900 px-5 py-20 text-center text-white">
        <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">Your next offer deserves a video</h2>
        <p className="mt-3 text-lg text-stone-300" lang="mr">आजच सुरुवात करा</p>
        <Link className="btn mt-8 px-7 py-3.5 text-base" href="/register">Create account <ArrowRight className="size-4" aria-hidden /></Link>
      </section>
    </PublicShell>
  );
}
