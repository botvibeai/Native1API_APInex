import { getSetting, setSetting } from './db.js';
import { sanitizeSiteLink } from '../shared/siteLinks.js';
const KEYS = {
    telegram: 'link_telegram',
    x: 'link_x',
    telegramSupport: 'link_telegram_support',
};
async function stored(kind) {
    const raw = await getSetting(KEYS[kind], '');
    if (!raw.trim())
        return '';
    try {
        return sanitizeSiteLink(kind, raw);
    }
    catch {
        return '';
    }
}
export async function getSiteLinks() {
    return {
        telegram: await stored('telegram'),
        x: await stored('x'),
        telegramSupport: await stored('telegramSupport'),
    };
}
export async function saveSiteLinks(input) {
    for (const kind of Object.keys(KEYS)) {
        if (input[kind] == null)
            continue;
        await setSetting(KEYS[kind], sanitizeSiteLink(kind, input[kind]));
    }
    return getSiteLinks();
}
