export interface Message {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  readonly mode: 'off' | 'console' | 'brevo';
  send(message: Message): Promise<void>;
}

export class BrevoSender implements EmailSender {
  readonly mode = 'brevo' as const;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fromName: string,
  ) {
    if (!apiKey || !from) throw new Error('BREVO_API_KEY and EMAIL_FROM are required');
  }

  async send({ to, subject, text }: Message) {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': this.apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { email: this.from, name: this.fromName },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
      throw new Error(`Brevo refused the email (${response.status}): ${body?.code ?? ''} ${body?.message ?? ''}`);
    }
  }
}

/** Development: prints the email, links included, instead of sending it. */
export class ConsoleSender implements EmailSender {
  readonly mode = 'console' as const;
  async send({ to, subject, text }: Message) {
    console.log(`\n--- email to ${to}: ${subject} ---\n${text}\n---`);
  }
}

export class OffSender implements EmailSender {
  readonly mode = 'off' as const;
  async send() {
    throw new Error('Email is switched off');
  }
}
