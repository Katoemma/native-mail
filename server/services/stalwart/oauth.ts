/**
 * Stalwart OAuth 2.0 service
 *
 * Implements Authorization Code flow + PKCE (RFC 7636).
 *
 * Endpoints are discovered dynamically from:
 *   GET /.well-known/oauth-authorization-server  (RFC 8414)
 *
 * This means we never hard-code internal Stalwart paths.
 * Confirmed endpoints from official Stalwart docs:
 *   Token endpoint:        /auth/token
 *   Authorization endpoint: discovered via metadata
 *
 * Revocation: Stalwart does NOT expose a revocation endpoint.
 * Tokens expire naturally (default: access 1h, refresh 30d).
 * Logout simply clears the session cookie server-side.
 *
 * Docs: https://stalw.art/docs/auth/oauth/
 */

import { randomBytes, createHash } from 'node:crypto'
import type { OAuthTokens } from '../../../shared/types'

// ---------------------------------------------------------------------------
// OAuth Authorization Server Metadata (RFC 8414)
// ---------------------------------------------------------------------------

export interface OAuthServerMetadata {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  device_authorization_endpoint?: string
  introspection_endpoint?: string
  scopes_supported?: string[]
  response_types_supported?: string[]
  grant_types_supported?: string[]
  code_challenge_methods_supported?: string[]
}

/**
 * Discovers OAuth server metadata from /.well-known/oauth-authorization-server.
 * Results are cached in Nitro storage so we only fetch once per server process.
 */
export async function discoverOAuthMetadata(baseUrl: string): Promise<OAuthServerMetadata> {
  const storage  = useStorage('session-cache')
  const cacheKey = `oauth-metadata:${baseUrl}`

  const cached = await storage.getItem<OAuthServerMetadata>(cacheKey)
  if (cached) return cached

  const discoveryUrl = `${baseUrl}/.well-known/oauth-authorization-server`

  let raw: unknown
  try {
    raw = await $fetch<unknown>(discoveryUrl)
  }
  catch (err) {
    // If discovery fails, fall back to the documented default endpoints
    const fallback: OAuthServerMetadata = {
      issuer:                  baseUrl,
      authorization_endpoint:  `${baseUrl}/auth/authorize`,
      token_endpoint:          `${baseUrl}/auth/token`,
      device_authorization_endpoint: `${baseUrl}/auth/device`,
      introspection_endpoint:  `${baseUrl}/auth/introspect`,
      code_challenge_methods_supported: ['S256'],
    }
    await storage.setItem(cacheKey, fallback)
    return fallback
  }

  const metadata = raw as OAuthServerMetadata
  await storage.setItem(cacheKey, metadata)
  return metadata
}

/** Invalidates the cached OAuth metadata (e.g. after a config change). */
export async function invalidateOAuthMetadata(baseUrl: string): Promise<void> {
  const storage = useStorage('session-cache')
  await storage.removeItem(`oauth-metadata:${baseUrl}`)
}

// ---------------------------------------------------------------------------
// PKCE helpers (RFC 7636)
// ---------------------------------------------------------------------------

export interface PkceChallenge {
  verifier:  string
  challenge: string
  method:    'S256'
}

/** Generates a cryptographically random PKCE code_verifier + SHA-256 challenge. */
export function generatePkceChallenge(): PkceChallenge {
  const verifier  = randomBytes(48).toString('base64url')  // 64 url-safe chars
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge, method: 'S256' }
}

/** Generates a random state parameter to prevent CSRF. */
export function generateState(): string {
  return randomBytes(24).toString('base64url')
}

// ---------------------------------------------------------------------------
// Authorization URL builder — uses discovered authorization_endpoint
// ---------------------------------------------------------------------------

export function buildAuthorizationUrl(params: {
  authorizationEndpoint: string
  clientId:      string
  redirectUri:   string
  scope:         string
  state:         string
  codeChallenge: string
}): string {
  const url = new URL(params.authorizationEndpoint)
  url.searchParams.set('response_type',          'code')
  url.searchParams.set('client_id',              params.clientId)
  url.searchParams.set('redirect_uri',           params.redirectUri)
  url.searchParams.set('scope',                  params.scope)
  url.searchParams.set('state',                  params.state)
  url.searchParams.set('code_challenge',         params.codeChallenge)
  url.searchParams.set('code_challenge_method',  'S256')
  return url.toString()
}

// ---------------------------------------------------------------------------
// Token exchange — authorization code → access_token + refresh_token
// Uses the discovered token_endpoint (/auth/token per Stalwart docs)
// ---------------------------------------------------------------------------

export async function exchangeCodeForTokens(params: {
  tokenEndpoint: string
  clientId:      string
  clientSecret:  string
  redirectUri:   string
  code:          string
  codeVerifier:  string
}): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type:    'authorization_code',
    client_id:     params.clientId,
    redirect_uri:  params.redirectUri,
    code:          params.code,
    code_verifier: params.codeVerifier,
  })

  // Only include client_secret if one is configured.
  // Public clients (no secret) rely on PKCE alone — both are valid per docs.
  if (params.clientSecret) {
    body.set('client_secret', params.clientSecret)
  }

  const raw = await $fetch<{
    access_token:  string
    refresh_token?: string
    token_type:    string
    expires_in:    number
    scope?:        string
  }>(params.tokenEndpoint, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    body.toString(),
  })

  return normaliseTokenResponse(raw)
}

// ---------------------------------------------------------------------------
// Token refresh — uses the discovered token_endpoint
// Stalwart may rotate the refresh token when remaining lifetime < refreshTokenRenewal (default 4d)
// ---------------------------------------------------------------------------

export async function refreshAccessToken(params: {
  tokenEndpoint: string
  clientId:      string
  clientSecret:  string
  refreshToken:  string
}): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type:    'refresh_token',
    client_id:     params.clientId,
    refresh_token: params.refreshToken,
  })

  if (params.clientSecret) {
    body.set('client_secret', params.clientSecret)
  }

  const raw = await $fetch<{
    access_token:  string
    refresh_token?: string
    token_type:    string
    expires_in:    number
    scope?:        string
  }>(params.tokenEndpoint, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    body.toString(),
  })

  const tokens = normaliseTokenResponse(raw)
  // Stalwart often omits refresh_token on refresh unless rotating —
  // keep the previous one so the next expiry doesn't strand the session.
  if (!tokens.refreshToken) {
    tokens.refreshToken = params.refreshToken
  }
  return tokens
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normaliseTokenResponse(raw: {
  access_token:  string
  refresh_token?: string
  token_type:    string
  expires_in:    number
  scope?:        string
}): OAuthTokens {
  return {
    accessToken:  raw.access_token,
    refreshToken: raw.refresh_token ?? null,
    tokenType:    raw.token_type ?? 'Bearer',
    expiresAt:    Date.now() + (raw.expires_in ?? 3600) * 1000,
    scope:        raw.scope ?? '',
  }
}

/** Returns true if the access token has expired (with a 60 s safety buffer). */
export function isTokenExpired(tokens: OAuthTokens): boolean {
  return Date.now() > tokens.expiresAt - 60_000
}

// ---------------------------------------------------------------------------
// Password login — POST /api/auth (authCode) then exchange the client code
// Stalwart has no password grant. This is the same check their login page uses.
// The password is sent once and never stored.
// ---------------------------------------------------------------------------

export type PasswordLoginResult =
  | { kind: 'tokens'; tokens: OAuthTokens }
  | { kind: 'mfa' }
  | { kind: 'invalid' }
  | { kind: 'misconfigured'; reason: string }

interface AuthCodeLoginResponse {
  type?: string
  clientCode?: string
  client_code?: string
  state?: string
  error?: string
  error_description?: string
  message?: string
}

export async function loginWithPassword(params: {
  baseUrl: string
  clientId: string
  clientSecret: string
  redirectUri: string
  scope: string
  email: string
  password: string
  /** Present when a previous attempt returned mfaRequired */
  mfaToken?: string
}): Promise<PasswordLoginResult> {
  const cleanBaseUrl = params.baseUrl.replace(/\/+$/, '')
  const metadata = await discoverOAuthMetadata(cleanBaseUrl)
  const pkce = generatePkceChallenge()
  const state = generateState()

  const authUrl = new URL('/api/auth', `${cleanBaseUrl}/`)

  let raw: AuthCodeLoginResponse
  try {
    raw = await $fetch<AuthCodeLoginResponse>(authUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: {
        type: 'authCode',
        accountName: params.email,
        accountSecret: params.password,
        ...(params.mfaToken ? { mfaToken: params.mfaToken } : {}),
        clientId: params.clientId,
        redirectUri: params.redirectUri,
        scope: params.scope,
        state,
        codeChallenge: pkce.challenge,
        codeChallengeMethod: 'S256',
      },
    })
  }
  catch (err: unknown) {
    const status = (err as { statusCode?: number; response?: { status?: number } })?.statusCode
      ?? (err as { response?: { status?: number } })?.response?.status
    if (status === 401 || status === 403) return { kind: 'invalid' }
    if (status === 404) {
      return {
        kind: 'misconfigured',
        reason: 'Mail server /api/auth endpoint was not found — check JMAP_BASE_URL or use OAuth redirect sign-in',
      }
    }
    throw err
  }

  if (raw?.type === 'mfaRequired') return { kind: 'mfa' }
  if (raw?.type === 'failure') return { kind: 'invalid' }
  if (raw?.type !== 'authenticated') {
    const detail = raw?.error_description || raw?.error || raw?.message || raw?.type || 'unexpected response'
    return {
      kind: 'misconfigured',
      reason: `Mail server rejected login request (${detail}). Check OAUTH_CLIENT_ID and OAUTH_REDIRECT_URI.`,
    }
  }

  if (raw.state && raw.state !== state) {
    return {
      kind: 'misconfigured',
      reason: 'Mail server returned a mismatched OAuth state parameter',
    }
  }

  const code = raw.clientCode || raw.client_code
  if (!code) {
    return {
      kind: 'misconfigured',
      reason: 'Mail server authenticated credentials but did not issue an authorization code',
    }
  }

  try {
    const tokens = await exchangeCodeForTokens({
      tokenEndpoint: metadata.token_endpoint,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      redirectUri: params.redirectUri,
      code,
      codeVerifier: pkce.verifier,
    })
    return { kind: 'tokens', tokens }
  }
  catch (err: unknown) {
    const msg = (err as { data?: { error_description?: string; error?: string }; message?: string })
    const detail = msg?.data?.error_description || msg?.data?.error || msg?.message || 'token exchange failed'
    return {
      kind: 'misconfigured',
      reason: `OAuth token exchange failed (${detail}). Verify OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, and OAUTH_REDIRECT_URI.`,
    }
  }
}
