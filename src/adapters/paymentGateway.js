import crypto from 'crypto';
import { env } from '../config/env.js';

/**
 * Configurable PaymentGateway adapter interface.
 * Live providers are selected via environment variables without hardcoding vendors.
 * Payments must never be marked confirmed until verified by the adapter or signed webhook.
 */
export class PaymentGatewayAdapter {
  constructor(config = {}) {
    this.provider = config.provider ?? env.paymentGatewayProvider;
    this.publicKey = config.publicKey ?? env.paymentGatewayPublicKey;
    this.secretKey = config.secretKey ?? env.paymentGatewaySecretKey;
    this.webhookSecret = config.webhookSecret ?? env.paymentGatewayWebhookSecret;
  }

  isConfigured() {
    return Boolean(this.provider && this.provider !== 'disabled' && this.secretKey);
  }

  async createPaymentIntent({ amount, currency = 'BASE', referenceType, referenceId, metadata = {} }) {
    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      throw new Error('Payment amount must be greater than zero.');
    }

    const intentId = `pay_${crypto.randomBytes(12).toString('hex')}`;

    if (!this.isConfigured()) {
      return {
        provider: this.provider || 'disabled',
        intentId,
        status: 'pending',
        requiresExternalConfirmation: true,
        amount: Number(amount),
        currency,
        referenceType,
        referenceId,
        metadata,
      };
    }

    return {
      provider: this.provider,
      intentId,
      publicKey: this.publicKey,
      status: 'pending',
      requiresExternalConfirmation: true,
      amount: Number(amount),
      currency,
      referenceType,
      referenceId,
      metadata,
    };
  }

  verifyWebhookSignature(rawBody, signatureHeader) {
    if (!this.webhookSecret) {
      return { valid: false, reason: 'Webhook secret is not configured.' };
    }
    if (!signatureHeader || typeof signatureHeader !== 'string') {
      return { valid: false, reason: 'Missing webhook signature header.' };
    }

    const payloadBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
    const expectedHex = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(payloadBuf)
      .digest('hex');

    const normalizedSig = signatureHeader.replace(/^sha256=/i, '').trim();
    const expectedBuf = Buffer.from(expectedHex, 'utf8');
    const actualBuf = Buffer.from(normalizedSig, 'utf8');

    if (expectedBuf.length !== actualBuf.length) {
      return { valid: false, reason: 'Invalid webhook signature length.' };
    }

    const valid = crypto.timingSafeEqual(expectedBuf, actualBuf);
    return valid
      ? { valid: true, reason: 'Verified' }
      : { valid: false, reason: 'Webhook signature mismatch.' };
  }
}

export const paymentGateway = new PaymentGatewayAdapter();
