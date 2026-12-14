import { routing } from '@/i18n/routing'

/**
 * Public site origin (canonical, Open Graph, sitemap, robots).
 *
 * Production builds MUST set NEXT_PUBLIC_SITE_URL explicitly to the deployed
 * origin (a `*.vercel.app` domain for now — no production domain is hardcoded
 * here). It must be an absolute HTTPS URL; plain HTTP is accepted only for
 * loopback hosts used by local Docker/E2E production-mode builds. There is
 * deliberately no production fallback: a missing/invalid value fails fast
 * with an actionable configuration error instead of emitting canonical URLs
 * for an unrelated domain. Non-production environments fall back to the
 * local dev origin so `next dev` keeps working without the variable.
 */
function resolveSiteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim()
  if (!raw) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '[config] NEXT_PUBLIC_SITE_URL is required in production. ' +
          'Set it in the build environment to the deployed storefront origin ' +
          '(e.g. https://<storefront-domain>) — see apps/storefront/.env.example.',
      )
    }
    return 'http://localhost:3000'
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(
      '[config] NEXT_PUBLIC_SITE_URL must be an absolute URL (e.g. https://<storefront-domain>).',
    )
  }
  const isLoopback =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new Error(
      '[config] NEXT_PUBLIC_SITE_URL must use HTTPS in production ' +
        '(plain HTTP is only allowed for loopback hosts in local Docker/E2E builds).',
    )
  }
  return raw.replace(/\/+$/, '')
}

export const SITE_URL = resolveSiteUrl()

export const SITE_NAME = 'NewsHub'

export function getLocalePrefix(locale: string): string {
  return locale === routing.defaultLocale ? '' : `/${locale}`
}

export function getOgLocale(locale: string): string {
  const map: Record<string, string> = {
    es: 'es_DO',
    en: 'en_US',
  }
  return map[locale] ?? 'es_DO'
}
