import crypto from 'crypto';
import { env } from '../config/env.js';

export class PaymentGatewayAdapter {
  constructor(config = {}) {
    this.provider = config.provider ?? env.paymentGatewayProvider;
    this.secretKey = config.secretKey ?? env.paymentGatewaySecretKey;
    this.webhookSecret = config.webhookSecret ?? env.paymentGatewayWebhookSecret;
  }

  isConfigured() {
    return this.provider === 'paystack' && Boolean(this.secretKey);
  }

  async createPaymentIntent({ amount, currency = 'NGN', email, callbackUrl, metadata = {}, reference: suppliedReference }) {
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new Error('Payment amount must be greater than zero.');
    }
    if (!this.isConfigured()) throw new Error('Paystack is not configured. Live checkout is unavailable.');
    if (currency !== 'NGN' || !email) throw new Error('A valid Nigerian payment and customer email are required.');

    const reference = suppliedReference || `zelos_${crypto.randomUUID().replaceAll('-', '')}`;
    const response = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email,
        amount: Math.round(numericAmount * 100),
        currency: 'NGN',
        channels: ['card', 'bank_transfer'],
        reference,
        callback_url: callbackUrl,
        metadata,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.status !== true || !payload.data?.authorization_url) {
      throw new Error(payload.message || 'Paystack could not initialize this payment.');
    }
    return {
      provider: 'paystack',
      intentId: reference,
      status: 'pending',
      authorizationUrl: payload.data.authorization_url,
      accessCode: payload.data.access_code,
      amount: numericAmount,
      currency: 'NGN',
    };
  }

  verifyWebhookSignature(rawBody, signatureHeader) {
    if (!this.secretKey || !signatureHeader) return { valid: false, reason: 'Missing Paystack signature or secret.' };
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
    const expected = crypto.createHmac('sha512', this.secretKey).update(body).digest('hex');
    const actual = String(signatureHeader).trim();
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(actual, 'hex');
    const valid = a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
    return { valid, reason: valid ? 'Verified' : 'Invalid Paystack signature.' };
  }

  async verifyTransaction(reference) {
    if (!this.isConfigured()) throw new Error('Paystack is not configured.');
    const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${this.secretKey}` },
      signal: AbortSignal.timeout(15000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.status !== true || !payload.data) {
      throw new Error(payload.message || 'Could not verify payment with Paystack.');
    }
    return payload.data;
  }
}

export const paymentGateway = new PaymentGatewayAdapter();
