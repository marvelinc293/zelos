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

export async function sendVerificationCode(recipient, code) {
  return sendEmail({
    recipient,
    subject: `${code} is your ZELOS verification code`,
    text: `Your ZELOS verification code is ${code}. Enter this six-digit code in ZELOS to verify your email address. It expires in 15 minutes. If you did not create a ZELOS account, you can ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:28px;color:#172033"><div style="font-size:13px;font-weight:800;letter-spacing:3px;color:#7650d8">ZELOS</div><h1 style="font-size:25px;margin:22px 0 8px">Verify your email</h1><p style="color:#526071">Enter this code in ZELOS to finish creating your account.</p><div style="margin:28px 0;padding:20px;text-align:center;background:#f2efff;border:1px solid #ddd5ff;border-radius:12px;font-size:36px;font-weight:800;letter-spacing:10px;color:#28165e">${code}</div><p>This code expires in <strong>15 minutes</strong>.</p><p style="font-size:12px;color:#758094">If you did not create a ZELOS account, you can safely ignore this email.</p></div>`
  });
}


export async function sendPasswordResetCode(recipient, code) {
  return sendEmail({
    recipient,
    subject: 'Your ZELOS password reset code',
    text: `Your ZELOS password reset code is ${code}. Enter this six-digit code in ZELOS to choose a new password. It expires in 15 minutes. If you did not request a password reset, you can ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:28px;color:#172033"><div style="font-size:13px;font-weight:800;letter-spacing:3px;color:#7650d8">ZELOS</div><h1 style="font-size:25px;margin:22px 0 8px">Reset your password</h1><p style="color:#526071">Enter this code in ZELOS to choose a new password.</p><div style="margin:28px 0;padding:20px;text-align:center;background:#f2efff;border:1px solid #ddd5ff;border-radius:12px;font-size:36px;font-weight:800;letter-spacing:10px;color:#28165e">${code}</div><p>This code expires in <strong>15 minutes</strong>.</p><p style="font-size:12px;color:#758094">If you did not request a password reset, you can safely ignore this email.</p></div>`
  });
}
