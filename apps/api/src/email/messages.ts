/** The wording of every email we send. */
import { config } from '../config.js';

const link = (path: string) => new URL(path, config().WEB_URL).href;
const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const passwordReset = (token: string, minutes: number) => ({
  subject: 'Reset your password',
  text: `Open this link to choose a new password. It works once, for ${minutes} minutes.

${link(`/reset-password#token=${token}`)}

If you did not ask for this, ignore this email. Your password has not changed.`,
});

export const verifyEmail = (token: string, hours: number) => ({
  subject: 'Confirm your email address',
  text: `Open this link to confirm your email address. It works for ${hours} hours.

${link(`/verify-email#token=${token}`)}

If you did not create an account, ignore this email.`,
});

export const passwordChanged = () => ({
  subject: 'Your password was changed',
  text: `Your password was just changed and every device was signed out.

If this was not you, reset it now: ${link('/forgot-password')}`,
});

export const invoiceIssued = (kind: 'INVOICE' | 'CREDIT_NOTE', number: string, paise: number, description: string) => ({
  subject: kind === 'INVOICE' ? `Payment received: invoice ${number}` : `Refund issued: credit note ${number}`,
  text: `${kind === 'INVOICE' ? 'We received your payment of' : 'We have started a refund of'} ${rupees(paise)}.
${description}

Download the ${kind === 'INVOICE' ? 'invoice' : 'credit note'}: ${link('/dashboard/billing')}`,
  push: { body: `${rupees(paise)}. ${description}`, screen: 'billing' },
});

export const videoReady = (title: string, projectId: string) => ({
  subject: 'Your video is ready',
  push: { body: `"${title}" is ready to watch.`, screen: `videos/${projectId}` },
  text: `The video for "${title}" is ready.

${link(`/dashboard/videos/${projectId}`)}`,
});

export const videoFailed = (title: string, projectId: string) => ({
  subject: 'Your video could not be made',
  push: { body: `"${title}": your credits have been returned.`, screen: `videos/${projectId}` },
  text: `We could not make the video for "${title}". Your credits have been returned.

${link(`/dashboard/videos/${projectId}`)}`,
});

export const payoutUpdate = (
  outcome: 'PAID' | 'FAILED' | 'REJECTED' | 'REVERSED',
  payout: { netPaise: number; tdsPaise: number; grossPaise: number; failureReason: string | null; bankReference: string | null },
) => {
  const page = link('/dashboard/referrals');
  if (outcome === 'PAID') {
    return {
      subject: `Referral payout sent: ${rupees(payout.netPaise)}`,
      push: { body: 'The money is on its way to your UPI ID.', screen: 'referrals' },
      text: `We sent ${rupees(payout.netPaise)} to your UPI ID.
Earned ${rupees(payout.grossPaise)}, TDS deducted ${rupees(payout.tdsPaise)}.
Bank reference: ${payout.bankReference ?? 'not available'}

${page}`,
    };
  }
  return {
    subject: 'Your referral payout did not go through',
    push: { body: 'Open the app to see why.', screen: 'referrals' },
    text: `${payout.failureReason ?? 'The amount is back in your balance.'}

${page}`,
  };
};
