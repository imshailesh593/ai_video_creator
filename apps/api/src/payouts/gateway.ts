/**
 * Everything we ask of Cashfree Payouts (V2). Written from the 2024-01-01 API
 * docs; not yet run against a sandbox account.
 */
import { constants, publicEncrypt, randomUUID } from 'node:crypto';
import { PayoutError } from './errors.js';

export interface TransferState {
  status: string; // SUCCESS, PENDING, FAILED, REVERSED, ...
  statusCode: string;
  utr?: string;
}

export interface PayoutGateway {
  readonly mode: 'off' | 'fake' | 'sandbox' | 'production';
  addBeneficiary(input: { id: string; name: string; vpa: string }): Promise<void>;
  removeBeneficiary(id: string): Promise<void>;
  /** `transferId` can be used once: sending it again never pays twice. */
  transfer(input: { transferId: string; beneficiaryId: string; amountPaise: number }): Promise<TransferState>;
  /** null = Cashfree has no transfer with this id. */
  getTransfer(transferId: string): Promise<TransferState | null>;
}

/** Cashfree accepts letters and spaces only. */
export const beneficiaryName = (legalName: string) => legalName.replace(/[^A-Za-z]+/g, ' ').trim().slice(0, 100);

const state = (body: any): TransferState => ({
  status: String(body?.status ?? 'UNKNOWN'),
  statusCode: String(body?.status_code ?? ''),
  utr: body?.transfer_utr ? String(body.transfer_utr) : undefined,
});

export class CashfreePayoutGateway implements PayoutGateway {
  private readonly base: string;
  private readonly publicKey: string;

  constructor(
    readonly mode: 'sandbox' | 'production',
    private readonly clientId: string,
    private readonly clientSecret: string,
    publicKey: string,
  ) {
    if (!clientId || !clientSecret) throw new Error('Cashfree Payouts client id and secret are required');
    this.base = mode === 'production' ? 'https://api.cashfree.com/payout' : 'https://sandbox.cashfree.com/payout';
    this.publicKey = publicKey.replaceAll('\\n', '\n'); // .env files hold the PEM on one line
  }

  async addBeneficiary(input: { id: string; name: string; vpa: string }) {
    const { status, body } = await this.call('POST', '/beneficiary', {
      beneficiary_id: input.id,
      beneficiary_name: input.name,
      beneficiary_instrument_details: { vpa: input.vpa },
    });
    if (status === 400 || status === 409 || status === 422) {
      throw new PayoutError('The bank did not accept these details. Check your UPI ID.');
    }
    this.assertOk(status, body, 'add beneficiary');
    if (['INVALID', 'FAILED', 'CANCELLED', 'DELETED'].includes(String(body?.beneficiary_status))) {
      throw new PayoutError('The bank did not accept these details. Check your UPI ID.');
    }
  }

  async removeBeneficiary(id: string) {
    const { status, body } = await this.call('DELETE', `/beneficiary?beneficiary_id=${encodeURIComponent(id)}`);
    if (status !== 404) this.assertOk(status, body, 'remove beneficiary');
  }

  async transfer(input: { transferId: string; beneficiaryId: string; amountPaise: number }) {
    const { status, body } = await this.call('POST', '/transfers', {
      transfer_id: input.transferId,
      transfer_amount: input.amountPaise / 100,
      transfer_currency: 'INR',
      transfer_mode: 'upi',
      transfer_remarks: 'Referral payout',
      beneficiary_details: { beneficiary_id: input.beneficiaryId },
    });
    this.assertOk(status, body, 'transfer'); // an error here leaves the outcome unknown
    return state(body);
  }

  async getTransfer(transferId: string) {
    const { status, body } = await this.call('GET', `/transfers?transfer_id=${encodeURIComponent(transferId)}`);
    // Only this exact answer means "never received"; any other 404 is a fault.
    if (status === 404 && body?.code === 'transfer_id_not_found') return null;
    this.assertOk(status, body, 'get transfer');
    return state(body);
  }

  /** Cloud Run has no fixed IP to whitelist, so each request is signed with Cashfree's public key. */
  private signature() {
    const message = Buffer.from(`${this.clientId}.${Math.floor(Date.now() / 1000)}`);
    return publicEncrypt({ key: this.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, message)
      .toString('base64');
  }

  private async call(method: string, path: string, body?: object) {
    const response = await fetch(this.base + path, {
      method,
      headers: {
        'x-client-id': this.clientId,
        'x-client-secret': this.clientSecret,
        'x-api-version': '2024-01-01',
        'x-request-id': randomUUID(),
        ...(this.publicKey ? { 'x-cf-signature': this.signature() } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as any };
  }

  private assertOk(status: number, body: any, action: string) {
    if (status >= 300) throw new Error(`Cashfree ${action} failed (${status}): ${body?.code ?? ''} ${body?.message ?? ''}`);
  }
}

/** Development stand-in, kept in memory. No money moves. UPI ids starting "failure@" fail. */
export class FakePayoutGateway implements PayoutGateway {
  readonly mode = 'fake' as const;
  readonly beneficiaries = new Map<string, string>(); // id -> UPI id
  readonly transfers = new Map<string, TransferState & { amountPaise: number }>();

  async addBeneficiary({ id, vpa }: { id: string; vpa: string }) {
    this.beneficiaries.set(id, vpa);
  }
  async removeBeneficiary(id: string) {
    this.beneficiaries.delete(id);
  }
  async transfer(input: { transferId: string; beneficiaryId: string; amountPaise: number }) {
    if (this.transfers.has(input.transferId)) return { status: 'REJECTED', statusCode: 'DUPLICATE_TRANSFER' };
    const failed = this.beneficiaries.get(input.beneficiaryId)?.startsWith('failure@');
    const result = {
      status: failed ? 'FAILED' : 'SUCCESS',
      statusCode: failed ? 'BENE_BANK_DECLINED' : 'COMPLETED',
      utr: failed ? undefined : `FAKE${Date.now()}`,
      amountPaise: input.amountPaise,
    };
    this.transfers.set(input.transferId, result);
    return result;
  }
  async getTransfer(transferId: string) {
    return this.transfers.get(transferId) ?? null;
  }
}

/** For deployments where Cashfree Payouts is not enabled yet. */
export class OffPayoutGateway implements PayoutGateway {
  readonly mode = 'off' as const;
  private refuse(): never {
    throw new PayoutError('Payouts are not switched on yet');
  }
  async addBeneficiary() {
    this.refuse();
  }
  async removeBeneficiary() {}
  async transfer(): Promise<TransferState> {
    return this.refuse();
  }
  async getTransfer(): Promise<TransferState | null> {
    return this.refuse();
  }
}
