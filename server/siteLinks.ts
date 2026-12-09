import { getSetting, setSetting } from './db.js'
import { sanitizeSiteLink, type SiteLinks } from '../shared/siteLinks.js'

const KEYS: Record<keyof SiteLinks, string> = {
  telegram: 'link_telegram',
  x: 'link_x',
  telegramSupport: 'link_telegram_support',
}

async function stored(kind: keyof SiteLinks) {
  const raw = await getSetting(KEYS[kind], '')
  if (!raw.trim()) return ''
  try {
    return sanitizeSiteLink(kind, raw)
  } catch {
    return ''
  }
}

export async function getSiteLinks(): Promise<SiteLinks> {
  return {
    telegram: await stored('telegram'),
    x: await stored('x'),
    telegramSupport: await stored('telegramSupport'),
  }
}

export async function saveSiteLinks(input: Partial<SiteLinks>): Promise<SiteLinks> {
  for (const kind of Object.keys(KEYS) as Array<keyof SiteLinks>) {
    if (input[kind] == null) continue
    await setSetting(KEYS[kind], sanitizeSiteLink(kind, input[kind]))
  }
  return getSiteLinks()
}
