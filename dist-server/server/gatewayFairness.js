import { getSetting, setSetting } from './db.js';
export const DEFAULT_FAIRNESS = {
    rpmFree: 5,
    rpmSubscription: 30,
    subscriberPriority: true,
};
const MIN_RPM = 1;
const MAX_RPM = 600;
function clampRpm(value, fallback) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(MAX_RPM, Math.max(MIN_RPM, n));
}
export async function getGatewayFairnessSettings() {
    return {
        rpmFree: clampRpm(await getSetting('gateway_rpm_free', String(DEFAULT_FAIRNESS.rpmFree)), DEFAULT_FAIRNESS.rpmFree),
        rpmSubscription: clampRpm(await getSetting('gateway_rpm_subscription', String(DEFAULT_FAIRNESS.rpmSubscription)), DEFAULT_FAIRNESS.rpmSubscription),
        subscriberPriority: (await getSetting('gateway_subscriber_priority', '1')) === '1',
    };
}
export async function setGatewayFairnessSettings(input) {
    const current = await getGatewayFairnessSettings();
    const next = {
        rpmFree: input.rpmFree !== undefined ? clampRpm(input.rpmFree, current.rpmFree) : current.rpmFree,
        rpmSubscription: input.rpmSubscription !== undefined
            ? clampRpm(input.rpmSubscription, current.rpmSubscription)
            : current.rpmSubscription,
        subscriberPriority: input.subscriberPriority !== undefined ? Boolean(input.subscriberPriority) : current.subscriberPriority,
    };
    // Subscription RPM must never be lower than the free tier limit.
    next.rpmSubscription = Math.max(next.rpmSubscription, next.rpmFree);
    await setSetting('gateway_rpm_free', String(next.rpmFree));
    await setSetting('gateway_rpm_subscription', String(next.rpmSubscription));
    await setSetting('gateway_subscriber_priority', next.subscriberPriority ? '1' : '0');
    return next;
}
