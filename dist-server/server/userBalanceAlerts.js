export function maybeNotifyUserLowBalance(_userId) { }
export function onUserBalanceCredited(_userId) { }
export function clearUserLowBalanceNotice(_userId) { }
export function getUserLowBalanceSettings(_userId) {
    return { enabled: false, levels: [], budgetBaseTokens: 0, balanceTokens: 0, spentPercent: 0, notifiedLevel: 0 };
}
export function setUserLowBalanceSettings(_userId, _settings) {
    return { enabled: false, levels: [], budgetBaseTokens: 0, balanceTokens: 0, spentPercent: 0, notifiedLevel: 0 };
}
