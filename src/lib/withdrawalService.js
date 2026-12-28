/**
 * Automated pre-checks for withdrawal requests:
 * enforces configurable minimum withdrawal (default 0), checks ledger balance,
 * account verification/suspension status, and flags anomalies for admin review.
 */

export function evaluateWithdrawalPrecheck({
  amount,
  minWithdrawalAmount = 0,
  availableBalance,
  emailVerified = false,
  suspendedUntil = null,
  recentWithdrawalCount24h = 0,
  autoApproveMaxAmount = 50000,
  now = new Date(),
}) {
  const requested = Number(amount);
  const minAllowed = Number(minWithdrawalAmount ?? 0);
  const balance = Number(availableBalance ?? 0);

  if (!Number.isFinite(requested) || requested <= 0) {
    return {
      allowed: false,
      ai_precheck_status: 'rejected',
      withdrawal_status: 'rejected',
      reason: 'Withdrawal amount must be greater than zero.',
    };
  }

  if (requested < minAllowed) {
    return {
      allowed: false,
      ai_precheck_status: 'rejected',
      withdrawal_status: 'rejected',
      reason: `Withdrawal amount is below the configured minimum of ${minAllowed}.`,
    };
  }

  if (requested > balance) {
    return {
      allowed: false,
      ai_precheck_status: 'rejected',
      withdrawal_status: 'rejected',
      reason: 'Insufficient available wallet balance.',
    };
  }

  const flags = [];

  if (!emailVerified) {
    flags.push('Email address is not verified.');
  }

  if (suspendedUntil && new Date(suspendedUntil).getTime() > now.getTime()) {
    flags.push('Account currently has an active suspension.');
  }

  if (Number(recentWithdrawalCount24h) >= 5) {
    flags.push('High withdrawal frequency in the past 24 hours.');
  }

  if (requested > Number(autoApproveMaxAmount ?? 50000)) {
    flags.push('Amount exceeds automated approval threshold.');
  }

  if (flags.length > 0) {
    return {
      allowed: true,
      ai_precheck_status: 'flagged',
      withdrawal_status: 'flagged',
      reason: flags.join(' '),
    };
  }

  return {
    allowed: true,
    ai_precheck_status: 'passed',
    withdrawal_status: 'approved',
    reason: 'All automated pre-checks passed.',
  };
}
