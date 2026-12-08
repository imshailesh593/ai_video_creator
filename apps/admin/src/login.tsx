import { ApiError } from '@avp/client';
import { useLogin } from '@refinedev/core';
import QRCode from 'qrcode';
import { useState, type FormEvent } from 'react';
import { api } from './providers';

type Step = { name: 'password' } | { name: 'code' } | { name: 'enrol'; secret: string; qr: string };

export function Login() {
  const { mutate: finish } = useLogin();
  const [step, setStep] = useState<Step>({ name: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    try {
      if (step.name === 'enrol') {
        await api.request('POST', '/auth/2fa/confirm', { code });
        return finish({});
      }
      const result = await api.request('POST', '/auth/login', { email, password, totp: code || undefined });
      if (!result.totpSetupRequired) return finish({});
      const { secret, otpauthUrl } = await api.request('POST', '/auth/2fa/setup', {});
      setCode('');
      setStep({ name: 'enrol', secret, qr: await QRCode.toDataURL(otpauthUrl) });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TOTP_REQUIRED') return setStep({ name: 'code' });
      setError((e as Error).message);
    }
  }

  return (
    <main className="mx-auto max-w-sm px-6 py-16">
      <form onSubmit={submit} className="card space-y-4">
        <h1 className="text-xl font-semibold">Admin sign in</h1>
        {step.name !== 'enrol' && (
          <>
            <input className="field" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <input className="field" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </>
        )}
        {step.name === 'enrol' && (
          <div className="text-sm">
            <p>Scan this with an authenticator app, then enter the 6-digit code.</p>
            <img className="mx-auto my-2" src={step.qr} alt="2FA setup QR code" />
            <p className="break-all text-slate-500">Or type the key: {step.secret}</p>
          </div>
        )}
        {step.name !== 'password' && (
          <input className="field" inputMode="numeric" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn w-full">Continue</button>
      </form>
    </main>
  );
}
