import { SESSION_COOKIE_NAME } from '../utils/auth'

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Lightweight CSRF guard for cookie-authenticated state-changing API requests.
 * Checks that the Origin header (or Referer when Origin is absent) matches
 * the request Host / X-Forwarded-Host. Allows same-origin SPA and service worker calls.
 */
export default defineEventHandler((event) => {
  if (!event.path.startsWith('/api/')) return
  if (!STATE_CHANGING_METHODS.has(event.method)) return

  // Only enforce when a session cookie is sent on the request
  if (!getCookie(event, SESSION_COOKIE_NAME)) return

  const expectedHost = (
    getHeader(event, 'x-forwarded-host')
    || getHeader(event, 'host')
    || ''
  ).split(',')[0]?.trim().toLowerCase()

  if (!expectedHost) return

  const origin = getHeader(event, 'origin')
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase()
      if (originHost !== expectedHost) {
        throw createError({ statusCode: 403, statusMessage: 'Cross-origin request blocked' })
      }
      return
    }
    catch (err: unknown) {
      if ((err as { statusCode?: number })?.statusCode === 403) throw err
      throw createError({ statusCode: 403, statusMessage: 'Invalid request origin' })
    }
  }

  // Fallback when Origin is omitted by the client
  const secFetchSite = (getHeader(event, 'sec-fetch-site') ?? '').toLowerCase()
  if (secFetchSite === 'cross-site') {
    throw createError({ statusCode: 403, statusMessage: 'Cross-site request blocked' })
  }

  const referer = getHeader(event, 'referer')
  if (referer) {
    try {
      const refererHost = new URL(referer).host.toLowerCase()
      if (refererHost !== expectedHost) {
        throw createError({ statusCode: 403, statusMessage: 'Cross-origin request blocked' })
      }
    }
    catch (err: unknown) {
      if ((err as { statusCode?: number })?.statusCode === 403) throw err
      throw createError({ statusCode: 403, statusMessage: 'Invalid request referer' })
    }
  }
})
