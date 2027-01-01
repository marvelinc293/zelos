import dotenv from 'dotenv';

dotenv.config();

const toInt = (val, fallback) => {
  const parsed = Number.parseInt(val, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
};

const toNum = (val, fallback) => {
  const parsed = Number(val);
  return Number.isNaN(parsed) ? fallback : parsed;
};

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: toInt(process.env.PORT, 3000),
  appUrl: process.env.APP_URL || process.env.APP_ORIGIN || 'http://localhost:3000',
  databaseUrl: process.env.DATABASE_URL || '',
  databasePoolMax: Math.min(10, Math.max(1, toInt(process.env.DB_POOL_MAX, 5))),
  jwtSecret: process.env.JWT_SECRET || process.env.SESSION_SECRET || 'dev-secret-change-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  bcryptRounds: toInt(process.env.BCRYPT_ROUNDS, 12),
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiHeliumModel: process.env.GEMINI_HELIUM_MODEL || 'gemini-3.8-flash',
  paymentGatewayProvider: process.env.PAYMENT_GATEWAY_PROVIDER || 'disabled', // set to flutterwave for Flutterwave test/live mode
  paymentGatewayPublicKey: process.env.PAYMENT_GATEWAY_PUBLIC_KEY || '',
  paymentGatewaySecretKey: process.env.PAYMENT_GATEWAY_SECRET_KEY || '',
  paymentGatewayWebhookSecret: process.env.PAYMENT_GATEWAY_WEBHOOK_SECRET || '',
  paymentGatewayFeePercent: toNum(process.env.PAYMENT_GATEWAY_FEE_PERCENT, 1.5),
  paymentGatewayFixedFee: toNum(process.env.PAYMENT_GATEWAY_FIXED_FEE, 0),
  resendApiKey: process.env.RESEND_API_KEY || process.env.SMTP_PASS || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: toInt(process.env.SMTP_PORT, 587),
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  smtpFrom: process.env.SMTP_FROM || 'noreply@zelos.gg',
  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  maxUploadBytes: toInt(process.env.MAX_UPLOAD_BYTES, 5 * 1024 * 1024),
};
