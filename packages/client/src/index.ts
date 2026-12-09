export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Browser client. The refresh token stays in an HttpOnly cookie; the access token only in memory. */
export function createApi(client: 'web' | 'admin') {
  let accessToken: string | null = null;
  let refreshing: Promise<boolean> | null = null;

  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    const file = body instanceof Blob;
    return fetch(`/api${path}`, {
      method,
      headers: {
        'x-client': client,
        ...(body === undefined ? {} : { 'content-type': file ? body.type : 'application/json' }),
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body),
    });
  }

  // Refresh tokens are single use, so refreshes must never overlap — not even
  // between two tabs, or the server treats it as theft and signs the user out.
  function refresh(): Promise<boolean> {
    refreshing ??= (async () => {
      try {
        return await navigator.locks.request(`refresh-${client}`, async () => {
          const response = await send('POST', '/auth/refresh', {});
          accessToken = response.ok ? (await response.json()).accessToken : null;
          return response.ok;
        });
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    let response = await send(method, path, body);
    const isSignIn = path === '/auth/login' || path === '/auth/register';
    if (response.status === 401 && !isSignIn && (await refresh())) response = await send(method, path, body);

    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // A proxy error page, not our API.
    }
    if (!response.ok) {
      throw new ApiError(data?.message ?? 'Something went wrong. Please try again.', response.status, data?.code, data ?? undefined);
    }
    if (data?.accessToken) accessToken = data.accessToken;
    return data as T;
  }

  /** Saves a protected file, such as an invoice, to the user's computer. */
  async function download(path: string, filename: string) {
    let response = await send('GET', path);
    if (response.status === 401 && (await refresh())) response = await send('GET', path);
    if (!response.ok) throw new ApiError('Could not download the file', response.status);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await response.blob());
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function logout() {
    await send('POST', '/auth/logout', {});
    accessToken = null;
  }

  return { request, download, logout };
}

/** Development file links are relative to the API; R2 links are absolute. */
export const mediaUrl = (url: string) => (url.startsWith('/') ? `/api${url}` : url);

export const rupees = (paise: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);

export const date = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' });
