/** Human-readable crypto payment statuses for customer UI. */
export function normalizePaymentUiStatus(raw) {
    const s = String(raw ?? '').toLowerCase().trim();
    if (!s)
        return 'unknown';
    if (s === 'finished' || s === 'confirmed' || s === 'credited')
        return 'credited';
    if (s === 'confirming' || s === 'sending' || s === 'partially_paid')
        return 'confirming';
    if (s === 'waiting' || s === 'created' || s === 'pending')
        return 'pending';
    if (s === 'expired')
        return 'expired';
    if (s === 'failed' || s === 'refunded' || s === 'cancelled' || s === 'canceled' || s === 'rejected') {
        return 'failed';
    }
    return 'unknown';
}
export function paymentStatusLabel(raw) {
    switch (normalizePaymentUiStatus(raw)) {
        case 'pending':
            return 'Pending payment';
        case 'confirming':
            return 'Waiting for payment confirmation';
        case 'credited':
            return 'Credited';
        case 'expired':
            return 'Expired';
        case 'failed':
            return 'Failed';
        default:
            return 'Processing';
    }
}
export function isOpenPaymentStatus(raw) {
    const ui = normalizePaymentUiStatus(raw);
    return ui === 'pending' || ui === 'confirming';
}
