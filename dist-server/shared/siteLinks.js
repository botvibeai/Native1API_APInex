export const SITE_LINK_DEFAULTS = {
    telegram: '',
    x: '',
    telegramSupport: '',
};
const ALLOWED_HOSTS = {
    telegram: ['t.me', 'telegram.me'],
    x: ['x.com', 'twitter.com'],
    telegramSupport: ['t.me', 'telegram.me'],
};
export function sanitizeSiteLink(kind, raw) {
    const value = String(raw ?? '').trim();
    if (!value)
        return '';
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new Error(`${kind} must be an https URL`);
    }
    if (url.protocol !== 'https:')
        throw new Error(`${kind} must start with https://`);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (!ALLOWED_HOSTS[kind].includes(host)) {
        throw new Error(`${kind} must be a ${ALLOWED_HOSTS[kind].join(' or ')} link`);
    }
    return url.toString();
}
