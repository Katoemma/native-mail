import { JmapError, extractJmapError } from '../../utils/jmap-error'
import type { OAuthTokens } from '../../../shared/types'
import { isTokenExpired, refreshAccessToken, discoverOAuthMetadata } from '../stalwart/oauth'
import { getSessionById, refreshSessionTokens } from '../../utils/auth'

const JMAP_USING = [
  'urn:ietf:params:jmap:core',
  'urn:ietf:params:jmap:mail',
  'urn:ietf:params:jmap:submission',
]

// Single-flight refresh lock keyed by server session ID (sid).
// Prevents concurrent HTTP + WebSocket requests from racing on rotated refresh tokens.
const refreshInFlight = new Map<string, Promise<OAuthTokens>>()

export interface JmapResponse {
  methodResponses: [string, Record<string, unknown>, string][]
  sessionState: string
}

/**
 * Core JMAP HTTP transport layer.
 * Uses Bearer token auth (OAuth 2.0) — never Basic Auth.
 */
export class JmapClient {
  constructor(
    private readonly apiUrl: string,
    /** The OAuth access token for this user */
    private accessToken: string,
  ) {}

  async request(methodCalls: unknown[][], using: string[] = JMAP_USING): Promise<JmapResponse> {
    const body = {
      using,
      methodCalls,
    }

    let raw: unknown
    try {
      raw = await $fetch<unknown>(this.apiUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    }
    catch (err: unknown) {
      const status = (err as { response?: { status?: number }; statusCode?: number })?.response?.status
        ?? (err as { statusCode?: number })?.statusCode
      if (status === 401) {
        throw new JmapError('authenticationFailed', 'Token invalid or expired', undefined, 401)
      }
      throw new JmapError('serverFail', `JMAP request failed: ${String(err)}`, undefined, 500)
    }

    const response = raw as JmapResponse
    const jmapErr  = extractJmapError(response.methodResponses)
    if (jmapErr) throw jmapErr

    return response
  }

  getResponse<T = Record<string, unknown>>(response: JmapResponse, callId: string): T {
    const found = response.methodResponses.find(r => r[2] === callId)
    if (!found) {
      throw new JmapError('notFound', `No response for callId "${callId}"`)
    }
    return found[1] as T
  }
}

/**
 * Returns a valid access token for the given session ID.
 * Uses single-flight locking so parallel HTTP + WS requests share one token refresh
 * and never overwrite/invalidate rotated refresh tokens.
 */
export async function resolveAccessTokenForSession(sid: string): Promise<string> {
  const current = await getSessionById(sid)
  if (!current) {
    throw new JmapError('authenticationFailed', 'Session expired — please sign in again', undefined, 401)
  }

  if (!isTokenExpired(current.tokens)) {
    return current.tokens.accessToken
  }

  let promise = refreshInFlight.get(sid)
  if (!promise) {
    promise = (async () => {
      // Re-check latest stored tokens in case another caller just finished refreshing
      const latest = await getSessionById(sid)
      if (!latest) {
        throw new JmapError('authenticationFailed', 'Session expired — please sign in again', undefined, 401)
      }
      if (!isTokenExpired(latest.tokens)) {
        return latest.tokens
      }
      if (!latest.tokens.refreshToken) {
        throw new JmapError('authenticationFailed', 'Access token expired and no refresh token available', undefined, 401)
      }

      const config = useRuntimeConfig()
      const metadata = await discoverOAuthMetadata(config.jmapBaseUrl)

      try {
        const refreshed = await refreshAccessToken({
          tokenEndpoint: metadata.token_endpoint,
          clientId:      config.oauthClientId,
          clientSecret:  config.oauthClientSecret,
          refreshToken:  latest.tokens.refreshToken,
        })
        await refreshSessionTokens(sid, refreshed)
        return refreshed
      }
      catch (err: unknown) {
        const errObj = err as { statusCode?: number; status?: number; response?: { status?: number } }
        const code = errObj?.statusCode ?? errObj?.status ?? errObj?.response?.status
        if (code === 400 || code === 401) {
          throw new JmapError(
            'authenticationFailed',
            'Refresh token rejected — please sign in again',
            undefined,
            401,
          )
        }
        throw err
      }
    })().finally(() => {
      refreshInFlight.delete(sid)
    })

    refreshInFlight.set(sid, promise)
  }

  const tokens = await promise
  return tokens.accessToken
}

/** Backwards-compatible wrapper for callers passing tokens without a session ID. */
export async function resolveAccessToken(
  tokens: OAuthTokens,
  sid?: string,
): Promise<string> {
  if (sid) return resolveAccessTokenForSession(sid)
  if (!isTokenExpired(tokens)) return tokens.accessToken
  if (!tokens.refreshToken) {
    throw new JmapError('authenticationFailed', 'Access token expired and no refresh token available', undefined, 401)
  }
  const config = useRuntimeConfig()
  const metadata = await discoverOAuthMetadata(config.jmapBaseUrl)
  const refreshed = await refreshAccessToken({
    tokenEndpoint: metadata.token_endpoint,
    clientId:      config.oauthClientId,
    clientSecret:  config.oauthClientSecret,
    refreshToken:  tokens.refreshToken,
  })
  tokens.accessToken  = refreshed.accessToken
  tokens.refreshToken = refreshed.refreshToken
  tokens.expiresAt    = refreshed.expiresAt
  tokens.tokenType    = refreshed.tokenType
  tokens.scope        = refreshed.scope
  return refreshed.accessToken
}

/**
 * Factory — builds a JmapClient from a validated session ID.
 */
export async function createJmapClient(
  tokens: OAuthTokens,
  apiUrl: string,
  sid?: string,
): Promise<JmapClient> {
  const accessToken = await resolveAccessToken(tokens, sid)
  return new JmapClient(apiUrl, accessToken)
}
