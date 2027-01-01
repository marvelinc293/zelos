import crypto from 'crypto';
import { env } from '../config/env.js';

export class PaymentGatewayAdapter {
  constructor(config = {}) {
    this.provider = config.provider ?? env.paymentGatewayProvider;
    this.secretKey = config.secretKey ?? env.paymentGatewaySecretKey;
    this.webhookSecret = config.webhookSecret ?? env.paymentGatewayWebhookSecret;
  }

  isConfigured() {
    return this.provider === 'flutterwave' && Boolean(this.secretKey);
  }

  async request(path, options = {}) {
    const response = await fetch('https://api.flutterwave.com/v3' + path, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
        accept: 'application/json',
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(15000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.status !== 'success') {
      throw new Error(payload.message || 'Flutterwave request failed.');
    }
    return payload.data;
  }

  async quoteTransactionFee(amount, currency = 'NGN') {
    const numericAmount = Number(amount);
    if (!this.isConfigured()) throw new Error('Flutterwave test credentials are not configured yet.');
    if (!Number.isSafeInteger(numericAmount) || numericAmount <= 0 || currency !== 'NGN') {
      throw new Error('A valid NGN payment amount is required.');
    }
    const params = new URLSearchParams({ amount: String(numericAmount), currency, payment_type: 'card' });
    const data = await this.request('/transactions/fee?' + params.toString(), { method: 'GET', headers: { 'Content-Type': 'application/json' } });
    const total = Number(data.charge_amount);
    const fee = Number(data.fee);
    if (!Number.isSafeInteger(total) || total < numericAmount || !Number.isFinite(fee) || fee < 0) {
      throw new Error('Flutterwave returned an invalid fee quote.');
    }
    return { amount: numericAmount, fee: total - numericAmount, total, currency };
  }

  async createPaymentIntent({ amount, currency = 'NGN', email, callbackUrl, metadata = {}, reference }) {
    const numericAmount = Number(amount);
    if (!Number.isSafeInteger(numericAmount) || numericAmount <= 0) throw new Error('Payment amount must be greater than zero.');
    if (!this.isConfigured()) throw new Error('Flutterwave is not configured. Test checkout is unavailable.');
    if (currency !== 'NGN' || !email) throw new Error('A valid Nigerian payment and customer email are required.');
    const data = await this.request('/payments', {
      method: 'POST',
      body: JSON.stringify({
        tx_ref: reference,
        amount: numericAmount,
        currency: 'NGN',
        redirect_url: callbackUrl,
        payment_options: 'card',
        customer: { email },
        customizations: { title: 'ZELOS ZP purchase', description: 'Purchase ZELOS Points' },
        meta: metadata,
      }),
    });
    if (!data?.link || typeof data.link !== 'string') throw new Error('Flutterwave did not return a checkout link.');
    return { provider: 'flutterwave', intentId: reference, status: 'pending', authorizationUrl: data.link, amount: numericAmount, currency: 'NGN' };
  }

  verifyWebhookSignature(_rawBody, signatureHeader) {
    if (!this.webhookSecret || !signatureHeader) return { valid: false, reason: 'Missing Flutterwave webhook secret or signature.' };
    const actual = String(signatureHeader).trim();
    const a = Buffer.from(this.webhookSecret, 'utf8');
    const b = Buffer.from(actual, 'utf8');
    const valid = a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
    return { valid, reason: valid ? 'Verified' : 'Invalid Flutterwave signature.' };
  }

  async verifyTransaction(reference) {
    if (!this.isConfigured()) throw new Error('Flutterwave is not configured.');
    const params = new URLSearchParams({ tx_ref: String(reference) });
    return this.request('/transactions/verify_by_reference?' + params.toString(), { method: 'GET' });
  }
}

export const paymentGateway = new PaymentGatewayAdapter();
