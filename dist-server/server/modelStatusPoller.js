export function setModelHealthOverride(_modelId, _status) { }
export function matchStatuses(_parsed, _catalog) {
    return { byModelId: {}, matched: 0 };
}
export async function refreshAllModelStatuses(_force = false) { }
export async function refreshModelStatuses(_force = false) { }
export function rematchCachedStatuses() { }
export function getTelemetryModelStatuses() {
    return {};
}
export function getModelStatusMap() {
    return {};
}
export function getModelStatusMeta() {
    return { checkedAt: null, source: null, rawCount: 0, matchedCount: 0 };
}
export function startModelStatusPoller() { }
