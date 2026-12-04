function env(key) {
    const proc = globalThis.process;
    const value = proc?.env?.[key];
    return typeof value === 'string' ? value.trim() : '';
}
function strip(url) {
    return url.replace(/\/+$/, '');
}
export function siteName() {
    return env('SITE_NAME') || 'Native1API';
}
export function brandSlug() {
    const slug = siteName().toLowerCase().replace(/[^a-z0-9]+/g, '');
    return slug || 'native1api';
}
export function siteUrl() {
    return strip(env('SITE_URL') || 'https://native1api.com');
}
export function apiBaseUrl() {
    const explicit = env('API_BASE_URL');
    if (explicit)
        return strip(explicit);
    const origin = strip(env('API_ORIGIN') || 'https://api.native1api.com');
    return origin.endsWith('/v1') ? origin : `${origin}/v1`;
}
export function apiOrigin() {
    return apiBaseUrl().replace(/\/v1$/, '');
}
export function contactEmail() {
    const explicit = env('CONTACT_EMAIL') || env('SITE_EMAIL');
    if (explicit)
        return explicit;
    try {
        return `support@${new URL(siteUrl()).hostname.replace(/^www\./, '')}`;
    }
    catch {
        return 'support@native1api.com';
    }
}
export function publicBrand() {
    return {
        name: siteName(),
        slug: brandSlug(),
        siteUrl: siteUrl(),
        apiBaseUrl: apiBaseUrl(),
        apiOrigin: apiOrigin(),
        contactEmail: contactEmail(),
    };
}
