import nodemailer from 'nodemailer';
import { env } from '../config/env.js';

export async function sendVerificationEmail(recipient, verificationUrl) {
  if (!env.smtpHost) throw new Error('SMTP_HOST is not configured.');
  const transport = nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    ...(env.smtpUser ? { auth: { user: env.smtpUser, pass: env.smtpPass } } : {})
  });
  await transport.sendMail({
    from: env.smtpFrom,
    to: recipient,
    subject: 'Verify your ZELOS account',
    text: `Welcome to ZELOS. Verify your email address using this link: ${verificationUrl}\n\nThis link expires in 24 hours.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#172033"><h1>Welcome to ZELOS</h1><p>Verify your email address to activate your account.</p><p><a href="${verificationUrl}" style="display:inline-block;padding:12px 20px;background:#d4af5f;color:#10151f;text-decoration:none;font-weight:bold;border-radius:6px">Verify email</a></p><p>This link expires in 24 hours. If you did not create this account, you can ignore this email.</p></div>`
  });
}

export async function sendPasswordResetEmail(recipient, resetUrl) {
  if (!env.smtpHost) throw new Error('SMTP_HOST is not configured.');
  const transport = nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    ...(env.smtpUser ? { auth: { user: env.smtpUser, pass: env.smtpPass } } : {})
  });
  await transport.sendMail({
    from: env.smtpFrom,
    to: recipient,
    subject: 'Reset your ZELOS password',
    text: `Reset your ZELOS password using this link: ${resetUrl}\n\nThis link expires in one hour. If you did not request a reset, ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#172033"><h1>Reset your ZELOS password</h1><p>Use the button below to choose a new password.</p><p><a href="${resetUrl}" style="display:inline-block;padding:12px 20px;background:#a3ff12;color:#10151f;text-decoration:none;font-weight:bold;border-radius:6px">Reset password</a></p><p>This link expires in one hour. If you did not request a reset, ignore this email.</p></div>`
  });
}
