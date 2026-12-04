import { resolveRouteSeo } from '../shared/seoRoutes.js';
function escapeHtmlAttr(value) {
    return value
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}
function escapeHtmlText(value) {
    return value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}
/**
 * Replaces or inserts a single HTML <meta> tag while stripping any duplicate
 * occurrences so crawlers never see multiple description/og/twitter tags.
 */
function upsertUniqueMetaTag(html, attrName, attrValue, content) {
    const escapedAttr = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`[ \\t]*<meta\\b[^>]*\\b${attrName}=["']${escapedAttr}["'][^>]*>\\r?\\n?`, 'gi');
    const tag = `    <meta ${attrName}="${attrValue}" content="${escapeHtmlAttr(content)}" />\n`;
    let replaced = false;
    const next = html.replace(regex, () => {
        if (replaced)
            return '';
        replaced = true;
        return tag;
    });
    if (replaced)
        return next;
    return next.replace('</head>', `${tag}  </head>`);
}
function upsertUniqueCanonical(html, href) {
    const regex = /[ \t]*<link\b[^>]*\brel=["']canonical["'][^>]*>\r?\n?/gi;
    const tag = `    <link rel="canonical" href="${escapeHtmlAttr(href)}" />\n`;
    let replaced = false;
    const next = html.replace(regex, () => {
        if (replaced)
            return '';
        replaced = true;
        return tag;
    });
    if (replaced)
        return next;
    return next.replace('</head>', `${tag}  </head>`);
}
export function applySeoToHtml(html, requestUrl, brandName = 'Native1API', siteUrl = 'https://native1api.com') {
    const seo = resolveRouteSeo(requestUrl, brandName, siteUrl);
    const safeBrand = brandName.trim() || 'Native1API';
    const safeSite = (siteUrl.trim() || 'https://native1api.com').replace(/\/+$/, '');
    let out = html;
    // Deduplicate and replace <title>
    let titleReplaced = false;
    const titleTag = `<title>${escapeHtmlText(seo.title)}</title>`;
    out = out.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, () => {
        if (titleReplaced)
            return '';
        titleReplaced = true;
        return titleTag;
    });
    if (!titleReplaced) {
        out = out.replace('</head>', `    ${titleTag}\n  </head>`);
    }
    out = upsertUniqueMetaTag(out, 'name', 'description', seo.description);
    out = upsertUniqueMetaTag(out, 'property', 'og:site_name', safeBrand);
    out = upsertUniqueMetaTag(out, 'property', 'og:title', seo.title);
    out = upsertUniqueMetaTag(out, 'property', 'og:description', seo.description);
    out = upsertUniqueMetaTag(out, 'property', 'og:url', seo.canonicalUrl);
    out = upsertUniqueMetaTag(out, 'property', 'og:image', `${safeSite}/brand/mark.png`);
    out = upsertUniqueCanonical(out, seo.canonicalUrl);
    out = upsertUniqueMetaTag(out, 'name', 'twitter:title', seo.title);
    out = upsertUniqueMetaTag(out, 'name', 'twitter:description', seo.description);
    out = upsertUniqueMetaTag(out, 'name', 'twitter:image', `${safeSite}/brand/mark.png`);
    if (seo.robots) {
        out = upsertUniqueMetaTag(out, 'name', 'robots', seo.robots);
    }
    else {
        out = out.replace(/[ \t]*<meta\b[^>]*\bname=["']robots["'][^>]*>\r?\n?/gi, '');
    }
    return out;
}
