import { db } from './db.js';
import { claimPaymentSignatureOrThrow } from './paymentSignatures.js';
import { timingSafeCompare } from './crypto.js';
const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]{87,88}$/;
/**
 * Validates a Solana transaction signature format (base58, 87-88 chars).
 */
export function isValidSolanaSignature(signature) {
    if (typeof signature !== 'string')
        return false;
    return BASE58_REGEX.test(signature.trim());
}
/**
 * Validates SOL amount, ensuring positive finite value within bounds.
 */
export function validateSolanaAmount(sol, minSol = 0.000001, maxSol) {
    const num = Number(sol);
    if (!Number.isFinite(num) || isNaN(num)) {
        throw new Error('SOL amount must be a valid finite number');
    }
    if (num <= 0) {
        throw new Error('SOL amount must be greater than zero');
    }
    if (num < minSol) {
        throw new Error(`SOL amount must be at least ${minSol}`);
    }
    if (maxSol != null && num > maxSol) {
        throw new Error(`SOL amount cannot exceed ${maxSol}`);
    }
    return num;
}
/**
 * Validates lamports amount, ensuring positive integer BigInt within bounds.
 */
export function validateSolanaLamports(lamports, minLamports = 1n, maxLamports) {
    let val;
    try {
        if (typeof lamports === 'bigint') {
            val = lamports;
        }
        else {
            const num = Number(lamports);
            if (!Number.isFinite(num) || isNaN(num) || num <= 0) {
                throw new Error('Invalid lamports');
            }
            val = BigInt(Math.round(num));
        }
    }
    catch {
        throw new Error('Lamports amount must be a valid positive integer');
    }
    if (val <= 0n) {
        throw new Error('Lamports amount must be greater than zero');
    }
    const min = BigInt(minLamports);
    if (val < min) {
        throw new Error(`Lamports amount must be at least ${min.toString()}`);
    }
    if (maxLamports != null && val > BigInt(maxLamports)) {
        throw new Error(`Lamports amount cannot exceed ${BigInt(maxLamports).toString()}`);
    }
    return val;
}
/**
 * Direct on-chain Solana transaction verification is disabled.
 */
export function verifySolanaTransactionSignature(_input) {
    throw new Error('Direct Solana transaction verification is disabled');
}
/**
 * Compare Solana public keys or addresses using constant-time comparison to prevent timing attacks.
 */
export function compareSolanaAddresses(a, b) {
    return timingSafeCompare(String(a || '').trim(), String(b || '').trim());
}
/**
 * Direct Solana payment processing is disabled.
 * Replay protection claims the signature across flows to prevent reuse, but
 * direct on-chain submission / automated confirmation is completely disabled.
 */
export function processSolanaPayment(input) {
    const lamports = validateSolanaLamports(input.amountLamports);
    if (input.expectedLamports != null) {
        const expected = validateSolanaLamports(input.expectedLamports);
        if (lamports < expected) {
            throw new Error(`Underpaid: received ${lamports.toString()} lamports, expected ${expected.toString()}`);
        }
    }
    const sig = String(input.signature || '').trim();
    if (!isValidSolanaSignature(sig)) {
        throw new Error('Invalid Solana transaction signature format');
    }
    const flow = input.flow ?? 'topup';
    return db.transaction(() => {
        // Replay protection: atomically claim the signature across all payment flows
        claimPaymentSignatureOrThrow({
            signature: sig,
            flow,
            paymentId: input.paymentId,
            userId: input.userId,
        });
        // Direct on-chain processing is disabled; do not auto-confirm crypto_payments
        return { ok: true, disabled: true, paymentId: input.paymentId, amountLamports: lamports };
    }).immediate();
}
