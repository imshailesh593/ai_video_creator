import { useEffect, useState, type FormEvent } from 'react';
import { api } from './providers';
import { Page } from './ui';

const fields = {
  creditsPerSecond720: 'Credits per second, 720p',
  creditsPerSecond1080: 'Credits per second, 1080p',
  dailyRenderLimit: 'Videos per customer per day ',
  dailyScriptLimit: 'Scripts per customer per day',
  providerDailyLimit: 'Google daily generation limit (Tier 1: 40, Tier 2: 200)',
  providerPerMinuteLimit: 'Google per-minute limit (Tier 1: 8)',
} as const;

type Config = Record<keyof typeof fields, number> & { enabled: boolean; videoModel: 'VEO' | 'OMNI' };

export function PipelineSettings() {
  const [config, setConfig] = useState<Config>();
  const [message, setMessage] = useState({ text: '', ok: true });

  useEffect(() => {
    api.request<Config>('GET', '/admin/pipeline-config').then(setConfig, (e) => setMessage({ text: e.message, ok: false }));
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const numbers = Object.fromEntries(Object.keys(fields).map((name) => [name, Number(form.get(name))]));
    try {
      setConfig(await api.request<Config>('PUT', '/admin/pipeline-config', { enabled: form.get('enabled') === 'on', videoModel: form.get('videoModel'), ...numbers }));
      setMessage({ text: 'Saved', ok: true });
    } catch (e) {
      setMessage({ text: (e as Error).message, ok: false });
    }
  }

  return (
    <Page title="Video settings">
      {message.text && <p className={message.ok ? 'notice' : 'error'}>{message.text}</p>}
      {config && (
        <form onSubmit={save} className="card max-w-md space-y-4">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="enabled" defaultChecked={config.enabled} /> Video generation is on
          </label>
          <label className="block">
            <span className="label">Video model for new scripts</span>
            <select className="field" name="videoModel" defaultValue={config.videoModel}>
              <option value="OMNI">Gemini Omni 1.2 Flash (clips up to 15 s, about $0.07 per second)</option>
              <option value="VEO">Veo 3.1 Lite (clips up to 8 s, about $0.05 per second)</option>
            </select>
            <span className="mt-1 block text-xs text-stone-500">
              Scripts already written keep the model they were written for.
            </span>
          </label>
          {Object.entries(fields).map(([name, label]) => (
            <label key={name} className="block">
              <span className="label">{label}</span>
              <input className="field" name={name} type="number" min="0" defaultValue={config[name as keyof typeof fields]} required />
            </label>
          ))}
          <button className="btn">Save</button>
        </form>
      )}
    </Page>
  );
}
