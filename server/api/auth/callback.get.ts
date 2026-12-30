/**
 * GET /api/auth/callback
 *
 * Step 2 of the OAuth flow.
 * Validates CSRF state in constant time, reads the PKCE verifier,
 * exchanges the authorization code server-side, and creates an isolated session.
 */
import { timingSafeEqual } from 'node:crypto'
import {
  discoverOAuthMetadata,
  exchangeCodeForTokens,
} from '../../services/stalwart/oauth'
import { establishSession } from '../../utils/establish-session'
import { getAuthCookieOptions } from '../../utils/auth'

const PKCE_COOKIE  = 'nm_pkce'
const STATE_COOKIE = 'nm_state'

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function clearFlowCookie(event: Parameters<typeof deleteCookie>[0], name: string) {
  const opts = getAuthCookieOptions(event, 0, true)
  deleteCookie(event, name, {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure: opts.secure,
    path: opts.path,
  })
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const query  = getQuery(event)

  const code          = query.code  as string | undefined
  const returnedState = query.state as string | undefined
  const errorParam    = query.error as string | undefined

  if (errorParam) {
    return sendRedirect(event, `/login?error=${encodeURIComponent(errorParam)}`, 302)
  }

  if (!code) {
    throw createError({ statusCode: 400, statusMessage: 'Missing authorization code' })
  }

  const savedState   = getCookie(event, STATE_COOKIE)
  const pkceVerifier = getCookie(event, PKCE_COOKIE)

  // Always clean up short-lived flow cookies immediately
  clearFlowCookie(event, PKCE_COOKIE)
  clearFlowCookie(event, STATE_COOKIE)

  if (!savedState || !returnedState || !safeEqual(savedState, returnedState)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid state parameter — possible CSRF attempt' })
  }

  if (!pkceVerifier) {
    throw createError({ statusCode: 400, statusMessage: 'Missing PKCE verifier' })
  }

  const metadata = await discoverOAuthMetadata(config.jmapBaseUrl)

  let tokens
  try {
    tokens = await exchangeCodeForTokens({
      tokenEndpoint: metadata.token_endpoint,
      clientId:      config.oauthClientId,
      clientSecret:  config.oauthClientSecret,
      redirectUri:   config.oauthRedirectUri,
      code,
      codeVerifier:  pkceVerifier,
    })
  }
  catch {
    throw createError({
      statusCode: 401,
      statusMessage: 'Token exchange failed — invalid code or client credentials',
    })
  }

  await establishSession(event, tokens)
  return sendRedirect(event, '/mail/inbox', 302)
})
