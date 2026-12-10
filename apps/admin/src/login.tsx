import { ApiError } from '@avp/client';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { useLogin } from '@refinedev/core';
import { ShieldCheck } from 'lucide-react';
import QRCode from 'qrcode';
import { useState, type FormEvent } from 'react';
import { api } from './providers';

type Step =
  | { name: 'password' }
  | { name: 'second'; methods: string[] }
  | { name: 'choose' }
  | { name: 'enrol'; secret: string; qr: string };

export function Login() {
  const { mutate: finish } = useLogin();
  const [step, setStep] = useState<Step>({ name: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function attempt(work: () => Promise<unknown>) {
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error && e.name === 'NotAllowedError' ? 'The security key was not used. Try again.' : (e as Error).message);
    }
    setBusy(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt(async () => {
      if (step.name === 'enrol') {
        await api.request('POST', '/auth/2fa/confirm', { code });
        return finish({});
      }
      try {
        const result = await api.request('POST', '/auth/login', { email, password, totp: code || undefined });
        if (!result.totpSetupRequired) return finish({});
        setStep({ name: 'choose' });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'MFA_REQUIRED') {
          return setStep({ name: 'second', methods: (e.details?.methods as string[]) ?? ['totp'] });
        }
        throw e;
      }
    });
  }

  const useAuthenticatorApp = () =>
    attempt(async () => {
      const { secret, otpauthUrl } = await api.request('POST', '/auth/2fa/setup', {});
      setCode('');
      setStep({ name: 'enrol', secret, qr: await QRCode.toDataURL(otpauthUrl) });
    });

  const signInWithKey = () =>
    attempt(async () => {
      const { challengeId, options } = await api.request('POST', '/auth/webauthn/login/options', { email, password });
      const response = await startAuthentication({ optionsJSON: options });
      await api.request('POST', '/auth/webauthn/login/verify', { challengeId, response });
      finish({});
    });

  const registerFirstKey = () =>
    attempt(async () => {
      const { challengeId, options } = await api.request('POST', '/auth/webauthn/register/options', {});
      const response = await startRegistration({ optionsJSON: options });
      await api.request('POST', '/auth/webauthn/register/verify', { challengeId, response, name: 'Security key' });
      finish({});
    });

  return (
    <main className="grid min-h-screen place-items-center bg-ink-950 bg-[radial-gradient(60rem_30rem_at_90%_-10%,rgb(226_83_10/0.35),transparent)] px-5 py-10">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 sm:p-8">
        <span className="grid size-11 place-items-center rounded-xl bg-gradient-to-br from-marigold to-brand-600 text-white"><ShieldCheck className="size-6" aria-hidden /></span>
        <h1 className="text-2xl font-bold tracking-tight">Admin sign in</h1>
        {(step.name === 'password' || step.name === 'second') && (
          <>
            <input className="field" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <input className="field" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </>
        )}
        {step.name === 'choose' && (
          <div className="space-y-3 text-sm">
            <p>Choose how you will confirm it is you each time you sign in.</p>
            <button type="button" className="btn w-full" disabled={busy} onClick={() => void registerFirstKey()}>Use a security key</button>
            <button type="button" className="btn-quiet w-full" disabled={busy} onClick={() => void useAuthenticatorApp()}>Use an authenticator app</button>
          </div>
        )}
        {step.name === 'enrol' && (
          <div className="text-sm">
            <p>Scan this with an authenticator app, then enter the 6-digit code.</p>
            <img className="mx-auto my-2" src={step.qr} alt="2FA setup QR code" />
            <p className="break-all text-stone-500">Or type the key: {step.secret}</p>
          </div>
        )}
        {(step.name === 'enrol' || (step.name === 'second' && step.methods.includes('totp'))) && (
          <input className="field" inputMode="numeric" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {step.name !== 'choose' && <button className="btn w-full" disabled={busy}>Continue</button>}
        {step.name === 'second' && step.methods.includes('webauthn') && (
          <button type="button" className="btn-quiet w-full" disabled={busy} onClick={() => void signInWithKey()}>Use my security key</button>
        )}
      </form>
    </main>
  );
}
