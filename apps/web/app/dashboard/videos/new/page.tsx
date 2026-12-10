'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';

export default function NewVideo() {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const files = (form.getAll('images') as File[]).filter((f) => f.size > 0);
    form.delete('images');
    setError('');
    try {
      if (files.length > 3) throw new Error('Choose at most 3 images');
      setBusy('Uploading images…');
      const assetIds: string[] = [];
      for (const file of files) assetIds.push((await api.request('POST', '/assets', file)).id);

      setBusy('Writing your script…');
      const { endCard, ...fields } = Object.fromEntries(form);
      const { id } = await api.request('POST', '/projects', {
        ...fields,
        targetSeconds: Number(fields.targetSeconds),
        endCard: endCard === 'on',
        assetIds,
      });
      // The project page offers to try again if the script cannot be written now.
      await api.request('POST', `/projects/${id}/script`, {}).catch(() => {});
      router.push(`/dashboard/videos/${id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy('');
    }
  }

  const input = (name: string, label: string, required = false, placeholder = '', max = 100) => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="field" name={name} required={required} placeholder={placeholder} maxLength={max} />
    </label>
  );
  const select = (name: string, label: string, options: [string, string][], defaultValue?: string) => (
    <label className="block">
      <span className="label">{label}</span>
      <select className="field" name={name} defaultValue={defaultValue}>
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );

  return (
    <form onSubmit={submit} className="card mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-extrabold tracking-tight">Tell us about your offer</h1>
      {input('businessName', 'Business name', true)}
      {input('businessType', 'Type of business', true, 'Sweet shop, clinic, coaching class…')}
      <label className="block">
        <span className="label">What do you want to promote?</span>
        <textarea className="field" name="offer" required minLength={10} maxLength={600} rows={3} />
      </label>
      {input('audience', 'Who is it for? (optional)', false, '', 300)}
      {input('callToAction', 'What should viewers do? (optional)', false, 'Visit us, call now…', 200)}
      <div className="grid gap-4 md:grid-cols-4">
        {select('language', 'Language', [['mr', 'मराठी'], ['hi', 'हिन्दी'], ['en', 'English']])}
        {select('targetSeconds', 'Length', [['15', '15 seconds'], ['20', '20 seconds'], ['25', '25 seconds'], ['30', '30 seconds']], '20')}
        {select('aspectRatio', 'Shape', [['9:16', 'Vertical'], ['16:9', 'Horizontal']])}
        {select('tone', 'Tone', [['friendly', 'Friendly'], ['festive', 'Festive'], ['premium', 'Premium'], ['energetic', 'Energetic']])}
      </div>
      <fieldset className="space-y-3 rounded-lg border border-stone-200 p-4">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="endCard" defaultChecked /> Finish with a closing card (your name, message and contact)
        </label>
        {input('contact', 'Phone number or address on the card (optional)', false, '98765 43210 · Kothrud, Pune', 80)}
        <label className="block">
          <span className="label">Card colour</span>
          <input className="h-10 w-20 rounded border border-stone-300" type="color" name="brandColor" defaultValue="#1f3a5f" />
        </label>
      </fieldset>
      <label className="block">
        <span className="label">Product or shop photos (optional, up to 3)</span>
        <input className="field" name="images" type="file" multiple accept="image/jpeg,image/png,image/webp" />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn" disabled={!!busy}>{busy || 'Write my script'}</button>
    </form>
  );
}
