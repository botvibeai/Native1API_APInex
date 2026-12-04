import { getSetting, setSetting } from './db.js';
import { sanitizeSiteLink } from '../shared/siteLinks.js';
const KEYS = {
    telegram: 'link_telegram',
    x: 'link_x',
    telegramSupport: 'link_telegram_support',
};
function stored(kind) {
    const raw = getSetting(KEYS[kind], '');
    if (!raw.trim())
        return '';
    try {
        return sanitizeSiteLink(kind, raw);
    }
    catch {
        return '';
    }
}
export function getSiteLinks() {
    return {
        telegram: stored('telegram'),
        x: stored('x'),
        telegramSupport: stored('telegramSupport'),
    };
}
export function saveSiteLinks(input) {
    for (const kind of Object.keys(KEYS)) {
        if (input[kind] == null)
            continue;
        setSetting(KEYS[kind], sanitizeSiteLink(kind, input[kind]));
    }
    return getSiteLinks();
}
