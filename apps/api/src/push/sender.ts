import { GoogleAuth } from 'google-auth-library';

export interface PushMessage {
  token: string;
  title: string;
  body: string;
  /** Where the app should open when the alert is tapped, e.g. `videos/<id>`. */
  screen: string;
}

export interface PushSender {
  readonly mode: 'off' | 'console' | 'fcm';
  /** `gone` means the app was removed from that device: forget the token. Other problems throw. */
  send(message: PushMessage): Promise<'sent' | 'gone'>;
}

type Post = (url: string, accessToken: string, body: unknown) => Promise<{ status: number; body: unknown }>;

const post: Post = async (url, accessToken, body) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
};

/** Firebase Cloud Messaging. Signs in as the Cloud Run service account, so there is no key to store. */
export class FcmSender implements PushSender {
  readonly mode = 'fcm' as const;

  constructor(
    private readonly projectId: string,
    private readonly accessToken: () => Promise<string> = googleToken(),
    private readonly request: Post = post,
  ) {
    if (!projectId) throw new Error('FIREBASE_PROJECT_ID is required');
  }

  async send({ token, title, body, screen }: PushMessage) {
    const response = await this.request(
      `https://fcm.googleapis.com/v1/projects/${this.projectId}/messages:send`,
      await this.accessToken(),
      { message: { token, notification: { title, body }, data: { screen }, android: { priority: 'HIGH' } } },
    );
    if (response.status === 200) return 'sent' as const;
    const error = (response.body as { error?: { status?: string; details?: { errorCode?: string }[] } } | null)?.error;
    if (error?.details?.some((d) => d.errorCode === 'UNREGISTERED')) return 'gone' as const;
    throw new Error(`FCM answered ${response.status} ${error?.status ?? ''}`.trim());
  }
}

function googleToken() {
  const auth = new GoogleAuth({ scopes: 'https://www.googleapis.com/auth/firebase.messaging' });
  return async () => {
    const token = await auth.getAccessToken();
    if (!token) throw new Error('No Google credentials for Firebase');
    return token;
  };
}

/** Development: prints the alert instead of sending it. */
export class ConsolePush implements PushSender {
  readonly mode = 'console' as const;
  async send({ title, body, screen }: PushMessage) {
    console.log(`--- push: ${title} | ${body} (opens ${screen}) ---`);
    return 'sent' as const;
  }
}

export class OffPush implements PushSender {
  readonly mode = 'off' as const;
  async send(): Promise<'sent'> {
    throw new Error('Push is switched off');
  }
}
