import { db, id, nowIso } from './db.js';
import { chargeTokens, isFreeWeight } from '../shared/billing.js';
import { debitApiTokens, debitRegularTokens } from './restrictedCredits.js';
import { releaseFreeTierReservation, settleFreeTierReservation, tryReserveFreeTierTokens, } from './subscriptions.js';
/** Default max output when client omits max_tokens / max_output_tokens. */
const DEFAULT_MAX_OUTPUT_TOKENS = 4_096;
/** Floor for estimated input tokens (provider overhead / system tools). */
const MIN_INPUT_RESERVE_TOKENS = 2_048;
/** Safety buffer on top of estimated cost (ceil). */
const RESERVE_BUFFER_RATIO = 0.08;
/** Open reservations auto-release after this TTL (covers crashes / stuck streams). */
export const RESERVATION_TTL_MS = 15 * 60 * 1000;
const reservationAbortCleanups = new Map();
function textCharCount(value) {
    if (typeof value === 'string')
        return value.length;
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value).length;
    if (Array.isArray(value))
        return value.reduce((sum, item) => sum + textCharCount(item), 0);
    if (value && typeof value === 'object') {
        const row = value;
        if (typeof row.text === 'string')
            return row.text.length;
        if (typeof row.content === 'string' ||
            Array.isArray(row.content) ||
            (row.content && typeof row.content === 'object')) {
            return textCharCount(row.content);
        }
        if ('input' in row)
            return textCharCount(row.input);
        if ('messages' in row)
            return textCharCount(row.messages);
        if ('system' in row)
            return textCharCount(row.system);
        if ('prompt' in row)
            return textCharCount(row.prompt);
    }
    return 0;
}
function charsToTokens(chars) {
    return Math.max(1, Math.ceil(Math.max(0, chars) / 4));
}
/**
 * Upper-bound token cost for a model call (input estimate + max output × weight).
 * Used only for pre-authorization — final charge uses real usage.
 */
export function estimateModelReservationTokens(body, weight) {
    const inputChars = textCharCount(body.messages) +
        textCharCount(body.input) +
        textCharCount(body.state) +
        (body.questions ? JSON.stringify(body.questions).length : 0) +
        textCharCount(body.prompt) +
        textCharCount(body.system);
    const inputTokens = Math.max(charsToTokens(Math.max(inputChars, 16)), MIN_INPUT_RESERVE_TOKENS);
    const rawMax = Number(body.max_tokens ?? body.max_output_tokens ?? body.max_completion_tokens ?? 0);
    let outputTokens = DEFAULT_MAX_OUTPUT_TOKENS;
    if (Number.isFinite(rawMax) && rawMax > 0) {
        outputTokens = Math.max(1, Math.floor(rawMax));
    }
    if (isFreeWeight(weight)) {
        return { inputTokens, outputTokens, costTokens: 0 };
    }
    const base = chargeTokens(inputTokens, outputTokens, weight);
    const buffered = Math.max(1, Math.ceil(base * (1 + RESERVE_BUFFER_RATIO)));
    return { inputTokens, outputTokens, costTokens: buffered };
}
export async function getOpenReservedTokensForUser(userId) {
    const row = (await db
        .prepare(`SELECT COALESCE(SUM(reserved_tokens - charged_tokens), 0) AS n
       FROM token_reservations
       WHERE user_id = ? AND status = 'open'`)
        .get(userId));
    return Math.max(0, Number(row?.n ?? 0));
}
export async function getOpenReservedTokensForKey(apiKeyId) {
    const row = (await db
        .prepare(`SELECT COALESCE(SUM(reserved_tokens - charged_tokens), 0) AS n
       FROM token_reservations
       WHERE api_key_id = ? AND status = 'open'`)
        .get(apiKeyId));
    return Math.max(0, Number(row?.n ?? 0));
}
export async function tryReserveTokens(input) {
    if (input.freeModel) {
        const reservationId = id('tres');
        const createdAt = nowIso();
        const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS).toISOString();
        const estimated = Math.max(1, Math.floor(Number(input.estimatedFreeTokens) || 0));
        const freeHold = await tryReserveFreeTierTokens(input.userId, estimated);
        if (!freeHold.ok) {
            return {
                ok: false,
                error: freeHold.error,
                status: 402,
            };
        }
        await db.prepare(`INSERT INTO token_reservations
        (id, user_id, api_key_id, model_id, path, reserved_tokens, charged_tokens, status, is_free_model, free_hold_type, free_target_id, free_period_key, created_at, updated_at, expires_at, settled_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'open', 1, ?, ?, ?, ?, ?, ?, NULL)`).run(reservationId, input.userId, input.apiKeyId, input.modelId ?? null, input.path ?? null, freeHold.reservedTokens, freeHold.holdType, freeHold.targetId, freeHold.periodKey ?? null, createdAt, createdAt, expiresAt);
        if (input.signal) {
            const onAbort = () => {
                void releaseReservation(reservationId).catch(() => { });
            };
            input.signal.addEventListener('abort', onAbort, { once: true });
            reservationAbortCleanups.set(reservationId, () => {
                input.signal?.removeEventListener('abort', onAbort);
            });
        }
        return { ok: true, reservationId, reservedTokens: freeHold.reservedTokens };
    }
    if (input.signal?.aborted) {
        return { ok: false, error: 'Request aborted', status: 402 };
    }
    const amount = Math.max(0, Math.floor(Number(input.amount) || 0));
    if (amount <= 0) {
        const reservationId = id('tres');
        const createdAt = nowIso();
        const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS).toISOString();
        await db.prepare(`INSERT INTO token_reservations
        (id, user_id, api_key_id, model_id, path, reserved_tokens, charged_tokens, status, created_at, updated_at, expires_at, settled_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 'open', ?, ?, ?, NULL)`).run(reservationId, input.userId, input.apiKeyId, input.modelId ?? null, input.path ?? null, createdAt, createdAt, expiresAt);
        if (input.signal) {
            const onAbort = () => {
                void releaseReservation(reservationId).catch(() => { });
            };
            input.signal.addEventListener('abort', onAbort, { once: true });
            reservationAbortCleanups.set(reservationId, () => {
                input.signal?.removeEventListener('abort', onAbort);
            });
        }
        return { ok: true, reservationId, reservedTokens: 0 };
    }
    return db.transaction(async () => {
        const user = (await db
            .prepare(`SELECT id, balance_tokens, COALESCE(restricted_tokens, 0) AS restricted_tokens,
                COALESCE(reserved_tokens, 0) AS reserved_tokens, status FROM users WHERE id = ?`)
            .get(input.userId));
        if (!user || user.status === 'suspended' || user.status === 'pending' || user.status !== 'active') {
            return {
                ok: false,
                error: user?.status === 'pending' ? 'Account pending activation' : 'Account suspended or missing',
                status: 402,
            };
        }
        if (user.balance_tokens < amount) {
            return {
                ok: false,
                error: `Insufficient balance. This request requires up to ${amount.toLocaleString('en-US')} tokens reserved.`,
                status: 402,
            };
        }
        const key = (await db
            .prepare(`SELECT id, spend_limit_tokens, spent_tokens, COALESCE(reserved_tokens, 0) AS reserved_tokens, status
         FROM api_keys WHERE id = ?`)
            .get(input.apiKeyId));
        if (!key || key.status !== 'active') {
            return { ok: false, error: 'Invalid API key', status: 402 };
        }
        if (key.spend_limit_tokens !== null) {
            const projected = key.spent_tokens + key.reserved_tokens + amount;
            if (projected > key.spend_limit_tokens) {
                return { ok: false, error: 'API key spend limit would be exceeded', status: 402 };
            }
        }
        const restrictedReserved = Math.min(amount, Math.max(0, user.restricted_tokens));
        const debit = await db
            .prepare(`UPDATE users
         SET balance_tokens = balance_tokens - ?,
             restricted_tokens = MAX(0, COALESCE(restricted_tokens, 0) - ?),
             reserved_tokens = COALESCE(reserved_tokens, 0) + ?
         WHERE id = ? AND balance_tokens >= ?`)
            .run(amount, restrictedReserved, amount, input.userId, amount);
        if (debit.changes !== 1) {
            return {
                ok: false,
                error: `Insufficient balance. This request requires up to ${amount.toLocaleString('en-US')} tokens reserved.`,
                status: 402,
            };
        }
        await db.prepare(`UPDATE api_keys SET reserved_tokens = COALESCE(reserved_tokens, 0) + ? WHERE id = ?`).run(amount, input.apiKeyId);
        const reservationId = id('tres');
        const createdAt = nowIso();
        const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS).toISOString();
        await db.prepare(`INSERT INTO token_reservations
        (id, user_id, api_key_id, model_id, path, reserved_tokens, reserved_restricted_tokens, restricted_credits_allowed, charged_tokens, status, created_at, updated_at, expires_at, settled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, ?, NULL)`).run(reservationId, input.userId, input.apiKeyId, input.modelId ?? null, input.path ?? null, amount, restrictedReserved, 1, createdAt, createdAt, expiresAt);
        const result = { ok: true, reservationId, reservedTokens: amount };
        if (input.signal) {
            const onAbort = () => {
                void releaseReservation(reservationId).catch(() => { });
            };
            input.signal.addEventListener('abort', onAbort, { once: true });
            reservationAbortCleanups.set(reservationId, () => {
                input.signal?.removeEventListener('abort', onAbort);
            });
        }
        return result;
    })();
}
async function loadReservation(reservationId) {
    const row = (await db
        .prepare(`SELECT * FROM token_reservations WHERE id = ?`)
        .get(reservationId));
    return row ?? null;
}
async function loadOpenReservation(reservationId) {
    const row = await loadReservation(reservationId);
    if (!row || row.status !== 'open')
        return null;
    return row;
}
export async function settleReservation(reservationId, chargedTokens) {
    const charge = Math.max(0, Math.floor(Number(chargedTokens) || 0));
    return db.transaction(async () => {
        const row = await loadReservation(reservationId);
        if (!row)
            return { ok: false, charged: 0, refunded: 0 };
        if (row.status === 'settled') {
            const reserved = Math.max(0, row.reserved_tokens);
            const charged = Math.max(0, row.charged_tokens);
            const refunded = Math.max(0, reserved - Math.min(charged, reserved));
            return { ok: true, charged, refunded };
        }
        if (row.status !== 'open')
            return { ok: false, charged: 0, refunded: 0 };
        const updatedAt = nowIso();
        const reserved = Math.max(0, row.reserved_tokens);
        if (row.is_free_model) {
            await settleFreeTierReservation({
                userId: row.user_id,
                holdType: (row.free_hold_type || 'free_tier'),
                targetId: row.free_target_id || row.user_id,
                periodKey: row.free_period_key || undefined,
                reservedTokens: row.reserved_tokens,
                actualTokens: charge,
            });
            await db.prepare(`UPDATE token_reservations
         SET status = 'settled',
             charged_tokens = ?,
             updated_at = ?,
             settled_at = ?
         WHERE id = ? AND status = 'open'`).run(charge, updatedAt, updatedAt, reservationId);
            const cleanup = reservationAbortCleanups.get(reservationId);
            if (cleanup) {
                reservationAbortCleanups.delete(reservationId);
                try {
                    cleanup();
                }
                catch { /* ignore */ }
            }
            return { ok: true, charged: charge, refunded: Math.max(0, row.reserved_tokens - charge) };
        }
        const applied = Math.min(charge, reserved);
        const refund = Math.max(0, reserved - applied);
        const overage = Math.max(0, charge - reserved);
        const restrictedReserved = Math.max(0, row.reserved_restricted_tokens || 0);
        const restrictedApplied = Math.min(applied, restrictedReserved);
        const restrictedRefund = Math.max(0, restrictedReserved - restrictedApplied);
        if (refund > 0) {
            await db.prepare(`UPDATE users
         SET balance_tokens = balance_tokens + ?,
             restricted_tokens = COALESCE(restricted_tokens, 0) + ?,
             reserved_tokens = MAX(0, COALESCE(reserved_tokens, 0) - ?)
         WHERE id = ?`).run(refund, restrictedRefund, reserved, row.user_id);
        }
        else {
            await db.prepare(`UPDATE users
         SET reserved_tokens = MAX(0, COALESCE(reserved_tokens, 0) - ?)
         WHERE id = ?`).run(reserved, row.user_id);
        }
        if (overage > 0) {
            const debitRes = row.restricted_credits_allowed === 0
                ? await debitRegularTokens(row.user_id, overage)
                : await debitApiTokens(row.user_id, overage);
            if (!debitRes.ok) {
                await db.prepare(`UPDATE users
           SET balance_tokens = balance_tokens - ?,
               restricted_tokens = 0
           WHERE id = ?`).run(overage, row.user_id);
            }
        }
        await db.prepare(`UPDATE api_keys
       SET reserved_tokens = MAX(0, COALESCE(reserved_tokens, 0) - ?),
           spent_tokens = spent_tokens + ?
       WHERE id = ?`).run(reserved, charge, row.api_key_id);
        await db.prepare(`UPDATE token_reservations
       SET status = 'settled',
           charged_tokens = ?,
           updated_at = ?,
           settled_at = ?
       WHERE id = ? AND status = 'open'`).run(charge, updatedAt, updatedAt, reservationId);
        const cleanup = reservationAbortCleanups.get(reservationId);
        if (cleanup) {
            reservationAbortCleanups.delete(reservationId);
            try {
                cleanup();
            }
            catch { /* ignore */ }
        }
        return { ok: true, charged: charge, refunded: refund };
    })();
}
export async function releaseReservation(reservationId) {
    return db.transaction(async () => {
        const row = await loadReservation(reservationId);
        if (!row)
            return { ok: false, refunded: 0 };
        if (row.status === 'released' || row.status === 'expired') {
            return { ok: true, refunded: Math.max(0, row.reserved_tokens) };
        }
        if (row.status !== 'open')
            return { ok: false, refunded: 0 };
        const updatedAt = nowIso();
        const reserved = Math.max(0, row.reserved_tokens);
        if (row.is_free_model) {
            await releaseFreeTierReservation({
                userId: row.user_id,
                holdType: (row.free_hold_type || 'free_tier'),
                targetId: row.free_target_id || row.user_id,
                periodKey: row.free_period_key || undefined,
                reservedTokens: row.reserved_tokens,
            });
            await db.prepare(`UPDATE token_reservations
         SET status = 'released',
             charged_tokens = 0,
             updated_at = ?,
             settled_at = ?
         WHERE id = ? AND status = 'open'`).run(updatedAt, updatedAt, reservationId);
            const cleanup = reservationAbortCleanups.get(reservationId);
            if (cleanup) {
                reservationAbortCleanups.delete(reservationId);
                try {
                    cleanup();
                }
                catch { /* ignore */ }
            }
            return { ok: true, refunded: Math.max(0, row.reserved_tokens) };
        }
        const restrictedReserved = Math.max(0, row.reserved_restricted_tokens || 0);
        if (reserved > 0) {
            await db.prepare(`UPDATE users
         SET balance_tokens = balance_tokens + ?,
             restricted_tokens = COALESCE(restricted_tokens, 0) + ?,
             reserved_tokens = MAX(0, COALESCE(reserved_tokens, 0) - ?)
         WHERE id = ?`).run(reserved, restrictedReserved, reserved, row.user_id);
            await db.prepare(`UPDATE api_keys
         SET reserved_tokens = MAX(0, COALESCE(reserved_tokens, 0) - ?)
         WHERE id = ?`).run(reserved, row.api_key_id);
        }
        await db.prepare(`UPDATE token_reservations
       SET status = 'released',
           charged_tokens = 0,
           updated_at = ?,
           settled_at = ?
       WHERE id = ? AND status = 'open'`).run(updatedAt, updatedAt, reservationId);
        const cleanup = reservationAbortCleanups.get(reservationId);
        if (cleanup) {
            reservationAbortCleanups.delete(reservationId);
            try {
                cleanup();
            }
            catch { /* ignore */ }
        }
        return { ok: true, refunded: reserved };
    })();
}
export const settleTokens = settleReservation;
export const releaseTokens = releaseReservation;
export async function expireOpenReservations(now = new Date()) {
    const nowIsoStr = now.toISOString();
    let totalExpired = 0;
    while (true) {
        const open = (await db
            .prepare(`SELECT id FROM token_reservations WHERE status = 'open' AND expires_at <= ? LIMIT 200`)
            .all(nowIsoStr));
        if (open.length === 0)
            break;
        let batchCount = 0;
        for (const row of open) {
            const expired = await db.transaction(async () => {
                const full = await loadOpenReservation(row.id);
                if (!full)
                    return false;
                const reserved = Math.max(0, full.reserved_tokens);
                const restrictedReserved = Math.max(0, full.reserved_restricted_tokens || 0);
                const updatedAt = nowIso();
                if (reserved > 0) {
                    await db.prepare(`UPDATE users
             SET balance_tokens = balance_tokens + ?,
                 restricted_tokens = COALESCE(restricted_tokens, 0) + ?,
                 reserved_tokens = MAX(0, COALESCE(reserved_tokens, 0) - ?)
             WHERE id = ?`).run(reserved, restrictedReserved, reserved, full.user_id);
                    await db.prepare(`UPDATE api_keys
             SET reserved_tokens = MAX(0, COALESCE(reserved_tokens, 0) - ?)
             WHERE id = ?`).run(reserved, full.api_key_id);
                }
                await db.prepare(`UPDATE token_reservations
           SET status = 'expired',
               charged_tokens = 0,
               updated_at = ?,
               settled_at = ?
           WHERE id = ? AND status = 'open'`).run(updatedAt, updatedAt, row.id);
                return true;
            })();
            if (expired)
                batchCount += 1;
        }
        totalExpired += batchCount;
        if (open.length < 200 || batchCount === 0)
            break;
    }
    return totalExpired;
}
let expiryTimer = null;
export function startReservationExpiryJob() {
    if (expiryTimer)
        return;
    setTimeout(() => {
        void expireOpenReservations().catch((reason) => {
            console.error('token reservation expiry failed', reason);
        });
    }, 5_000).unref?.();
    expiryTimer = setInterval(() => {
        void expireOpenReservations().catch((reason) => {
            console.error('token reservation expiry failed', reason);
        });
    }, 60_000);
    expiryTimer.unref?.();
}
