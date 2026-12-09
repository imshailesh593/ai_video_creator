import { createTransport, type Transporter } from 'nodemailer';

export interface Message {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  readonly mode: 'off' | 'console' | 'smtp';
  send(message: Message): Promise<void>;
}

/** The client's own webmail account (SMTP), so there is no per-email cost. */
export class SmtpSender implements EmailSender {
  readonly mode = 'smtp' as const;
  private readonly transport: Transporter;

  constructor(
    host: string,
    port: number,
    user: string,
    password: string,
    private readonly from: string,
    private readonly fromName: string,
  ) {
    if (!host || !user || !password) throw new Error('SMTP_HOST, SMTP_USER and SMTP_PASSWORD are required');
    this.transport = createTransport({
      host,
      port,
      secure: port === 465, // other ports start plain, then upgrade with STARTTLS
      requireTLS: port !== 465,
      auth: { user, pass: password },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  async send({ to, subject, text }: Message) {
    await this.transport.sendMail({ from: { name: this.fromName, address: this.from }, to, subject, text });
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
