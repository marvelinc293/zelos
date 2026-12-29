import { env } from '../config/env.js';

async function sendEmail({ recipient, subject, text, html }) {
  // Render Free blocks outbound SMTP ports 465/587. Use Resend's HTTPS API (443).
  const apiKey = env.resendApiKey || env.smtpPass;
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured.');

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: env.smtpFrom,
      to: [recipient],
      subject,
      text,
      html
    }),
    signal: AbortSignal.timeout(12000)
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = result.message || result.name || `HTTP ${response.status}`;
    throw new Error(`Resend email API rejected the message: ${reason}`);
  }
  return result;
}

export async function sendVerificationEmail(recipient, verificationUrl) {
  return sendEmail({
    recipient,
    subject: 'Verify your ZELOS account',
    text: `Welcome to ZELOS. Verify your email address using this link: ${verificationUrl}\n\nThis link expires in 24 hours.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#172033"><h1>Welcome to ZELOS</h1><p>Verify your email address to activate your account.</p><p><a href="${verificationUrl}" style="display:inline-block;padding:12px 20px;background:#a78bfa;color:#10151f;text-decoration:none;font-weight:bold;border-radius:6px">Verify email</a></p><p>This link expires in 24 hours. If you did not create this account, you can ignore this email.</p></div>`
  });
}

export async function sendPasswordResetEmail(recipient, resetUrl) {
  return sendEmail({
    recipient,
    subject: 'Reset your ZELOS password',
    text: `Reset your ZELOS password using this link: ${resetUrl}\n\nThis link expires in one hour. If you did not request a reset, ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#172033"><h1>Reset your ZELOS password</h1><p>Use the button below to choose a new password.</p><p><a href="${resetUrl}" style="display:inline-block;padding:12px 20px;background:#a3ff12;color:#10151f;text-decoration:none;font-weight:bold;border-radius:6px">Reset password</a></p><p>This link expires in one hour. If you did not request a reset, ignore this email.</p></div>`
  });
}
