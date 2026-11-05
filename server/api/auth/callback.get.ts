/**
 * GET /api/auth/callback
 *
 * Step 2 of the OAuth flow.
 * Stalwart redirects the browser here after the user authenticates.
 *
 * 1. Validates the state parameter (CSRF protection)
 * 2. Reads the PKCE verifier from the short-lived cookie
 * 3. Discovers the Stalwart token endpoint via /.well-known/oauth-authorization-server
 * 4. Exchanges the authorization code for tokens (server-side, never in browser)
 * 5. Discovers the JMAP session → resolves accountId + display name via Identity/get
 * 6. Sets the signed httpOnly session cookie
 * 7. Redirects the browser to /mail/inbox
 */
import {
  discoverOAuthMetadata,
  exchangeCodeForTokens,
} from '../../services/stalwart/oauth'
import { establishSession } from '../../utils/establish-session'

const PKCE_COOKIE  = 'nm_pkce'
const STATE_COOKIE = 'nm_state'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const query  = getQuery(event)

  const code          = query.code  as string | undefined
  const returnedState = query.state as string | undefined
  const errorParam    = query.error as string | undefined

  // ── OAuth error returned by Stalwart (user denied, etc.) ─────────────────
  if (errorParam) {
    return sendRedirect(event, `/login?error=${encodeURIComponent(errorParam)}`, 302)
  }

  if (!code) {
    throw createError({ statusCode: 400, statusMessage: 'Missing authorization code' })
  }

  // ── CSRF: validate state ──────────────────────────────────────────────────
  const savedState   = getCookie(event, STATE_COOKIE)
  const pkceVerifier = getCookie(event, PKCE_COOKIE)

  // Debug: log all cookies received (remove after confirming flow works)
  console.log('[callback] cookies received:', event.headers.get('cookie'))
  console.log('[callback] savedState:', savedState, '| returnedState:', returnedState)
  console.log('[callback] pkceVerifier present:', !!pkceVerifier)

  if (!savedState || savedState !== returnedState) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid state parameter — possible CSRF attempt' })
  }

  // ── PKCE verifier ─────────────────────────────────────────────────────────
  const codeVerifier = pkceVerifier
  if (!codeVerifier) {
    throw createError({ statusCode: 400, statusMessage: 'Missing PKCE verifier' })
  }

  // Clean up the short-lived cookies immediately
  deleteCookie(event, PKCE_COOKIE,  { path: '/' })
  deleteCookie(event, STATE_COOKIE, { path: '/' })

  const metadata = await discoverOAuthMetadata(config.jmapBaseUrl)

  let tokens
  try {
    tokens = await exchangeCodeForTokens({
      tokenEndpoint: metadata.token_endpoint,
      clientId:      config.oauthClientId,
      clientSecret:  config.oauthClientSecret,
      redirectUri:   config.oauthRedirectUri,
      code,
      codeVerifier,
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
