'use client';
import { mediaUrl } from '@avp/client';
import { useParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

type Resolution = '360p' | '720p' | '1080p';
interface Render {
  id: string; scriptId: string; resolution: Resolution; status: string; creditCost: number;
  clipsDone: number; clipsTotal: number; message: string | null; videoUrl: string | null; downloadUrl: string | null;
}
interface Project {
  title: string; targetSeconds: number; aspectRatio: string;
  script: null | {
    id: string; version: number; approved: boolean; style: string;
    scenes: { visual: string; voiceover: string; overlayText: string; seconds: number }[];
  };
  renders: Render[];
}

const ACTIVE = ['QUEUED', 'GENERATING', 'STITCHING'];

/** Keeps its first link, so a status refresh does not restart playback. */
function Player({ url, wide }: { url: string; wide: boolean }) {
  const [src] = useState(() => mediaUrl(url));
  return <video className={`rounded-lg bg-black ${wide ? 'w-full' : 'mx-auto max-h-[28rem]'}`} src={src} controls playsInline />;
}

function progress(render: Render) {
  if (render.status === 'QUEUED') return 'Waiting in line…';
  if (render.status === 'GENERATING') return `Creating scene ${Math.min(render.clipsDone + 1, render.clipsTotal)} of ${render.clipsTotal}…`;
  return 'Putting your video together…';
}

export default function VideoPage() {
  const { id } = useParams<{ id: string }>();
  const project = useLoad<Project>(`/projects/${id}`);
  const options = useLoad<{ enabled: boolean; maxResolution: Resolution; creditsPerSecond: Record<Resolution, number> }>('/videos/options');
  const me = useLoad<{ credits: number }>('/me');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  const running = project.data?.renders.some((r) => ACTIVE.includes(r.status));
  const { reload } = project;
  const reloadMe = me.reload;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => {
      clearInterval(timer);
      void reloadMe(); // credits may have been refunded
    };
  }, [running, reload, reloadMe]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      setDirty(false);
    } catch (e) {
      setError((e as Error).message);
    }
    await Promise.all([project.reload(), me.reload()]);
    setBusy(false);
  }

  if (project.error) return <p className="error">{project.error}</p>;
  if (!project.data) return <p>Loading…</p>;
  const { title, script, renders, aspectRatio, targetSeconds } = project.data;
  const current = renders.filter((r) => r.scriptId === script?.id);
  const previewReady = current.some((r) => r.resolution === '360p' && r.status === 'COMPLETED');
  const cost = (resolution: Resolution) => targetSeconds * (options.data?.creditsPerSecond[resolution] ?? 0);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const scenes = script!.scenes.map((_, i) => ({
      visual: form.get(`visual${i}`),
      voiceover: form.get(`voiceover${i}`),
      overlayText: form.get(`overlay${i}`),
    }));
    void run(() => api.request('PUT', `/projects/${id}/script`, { style: form.get('style'), scenes }));
  }

  const renderButton = (resolution: Resolution, label: string) => (
    <button
      className="btn"
      disabled={busy || dirty || current.some((r) => r.resolution === resolution && ACTIVE.includes(r.status))}
      onClick={() => run(() => api.request('POST', `/projects/${id}/renders`, { resolution }))}
    >
      {label} · {cost(resolution)} credits
    </button>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-baseline">
        <h1 className="mr-auto text-2xl font-semibold">{title}</h1>
        <span className="text-sm text-slate-500">{me.data?.credits ?? '…'} credits</span>
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {!script ? (
        <div className="card">
          <button className="btn" disabled={busy} onClick={() => run(() => api.request('POST', `/projects/${id}/script`, {}))}>
            {busy ? 'Writing…' : 'Write my script'}
          </button>
        </div>
      ) : (
        <form key={script.id} onSubmit={save} onChange={() => setDirty(true)} className="card space-y-4">
          <h2 className="font-semibold">Script {script.approved && <span className="ml-2 text-sm text-green-700">Approved</span>}</h2>
          <label className="block">
            <span className="label">Overall look</span>
            <textarea className="field" name="style" rows={2} defaultValue={script.style} required />
          </label>
          {script.scenes.map((scene, i) => (
            <fieldset key={i} className="space-y-2 border-t border-slate-100 pt-3">
              <legend className="text-sm font-semibold">Scene {i + 1} · {scene.seconds}s</legend>
              <label className="block"><span className="label">What we see</span>
                <textarea className="field" name={`visual${i}`} rows={2} defaultValue={scene.visual} required /></label>
              <label className="block"><span className="label">Voiceover</span>
                <textarea className="field" name={`voiceover${i}`} rows={2} defaultValue={scene.voiceover} /></label>
              <label className="block"><span className="label">Text on screen</span>
                <input className="field" name={`overlay${i}`} defaultValue={scene.overlayText} maxLength={80} /></label>
            </fieldset>
          ))}
          <div className="flex flex-wrap gap-2">
            <button className="btn-quiet" disabled={busy || !dirty}>Save changes</button>
            <button
              type="button" className="btn-quiet" disabled={busy}
              onClick={() => window.confirm('Replace this script with a new one?') && run(() => api.request('POST', `/projects/${id}/script`, {}))}
            >
              Write a new one
            </button>
            {!script.approved && (
              <button type="button" className="btn" disabled={busy || dirty} onClick={() => run(() => api.request('POST', `/projects/${id}/script/approve`, {}))}>
                Approve script
              </button>
            )}
          </div>
        </form>
      )}

      {script?.approved && (
        <div className="card space-y-3">
          <h2 className="font-semibold">Create the video</h2>
          {!previewReady ? (
            <>
              <p className="text-sm text-slate-600">Start with a low-cost 360p preview.</p>
              {renderButton('360p', 'Make preview')}
            </>
          ) : (
            <>
              <p className="text-sm text-slate-600">
                Happy with the preview? The HD video is generated afresh from the same script, so details can differ from the preview.
              </p>
              <div className="flex flex-wrap gap-2">
                {options.data?.maxResolution !== '360p' && renderButton('720p', 'Make 720p')}
                {options.data?.maxResolution === '1080p' && renderButton('1080p', 'Make 1080p')}
              </div>
              {options.data && options.data.maxResolution !== '1080p' && (
                <p className="text-sm text-slate-500">Your plan goes up to {options.data.maxResolution}.</p>
              )}
            </>
          )}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {renders.map((r) => (
          <div key={r.id} className="card space-y-2">
            <p className="text-sm font-semibold">
              {r.resolution === '360p' ? 'Preview (360p)' : r.resolution}
              {r.scriptId !== script?.id && <span className="ml-2 font-normal text-slate-500">earlier script</span>}
            </p>
            {ACTIVE.includes(r.status) && <p className="text-sm text-slate-600" role="status">{progress(r)}</p>}
            {r.message && <p className="error">{r.message}</p>}
            {r.videoUrl && <Player key={r.id} url={r.videoUrl} wide={aspectRatio === '16:9'} />}
            {r.downloadUrl && <a className="btn-quiet" href={mediaUrl(r.downloadUrl)}>Download</a>}
          </div>
        ))}
      </div>
    </div>
  );
}
