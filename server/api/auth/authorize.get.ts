/**
 * GET /api/auth/authorize
 *
 * Step 1 of the OAuth flow.
 * Stores PKCE verifier + random CSRF state in short-lived httpOnly cookies
 * using request-aware security attributes, then redirects to Stalwart.
 */
import {
  discoverOAuthMetadata,
  generatePkceChallenge,
  generateState,
  buildAuthorizationUrl,
} from '../../services/stalwart/oauth'
import { getAuthCookieOptions } from '../../utils/auth'

const PKCE_COOKIE  = 'nm_pkce'
const STATE_COOKIE = 'nm_state'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const metadata = await discoverOAuthMetadata(config.jmapBaseUrl)

  const pkce  = generatePkceChallenge()
  const state = generateState()

  // Short-lived (5 min) cookies with protocol-aware Secure/SameSite flags
  const cookieOptions = getAuthCookieOptions(event, 300, true)
  setCookie(event, PKCE_COOKIE,  pkce.verifier, cookieOptions)
  setCookie(event, STATE_COOKIE, state,         cookieOptions)

  const authUrl = buildAuthorizationUrl({
    authorizationEndpoint: metadata.authorization_endpoint,
    clientId:              config.oauthClientId,
    redirectUri:           config.oauthRedirectUri,
    scope:                 config.oauthScope,
    state,
    codeChallenge:         pkce.challenge,
  })

  return sendRedirect(event, authUrl, 302)
})
