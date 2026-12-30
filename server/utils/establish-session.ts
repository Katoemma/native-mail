import type { H3Event } from 'h3'
import type { OAuthTokens, Identity, JmapSession } from '../../shared/types'
import { discoverJmapSession } from '../services/jmap/session'
import { JmapClient } from '../services/jmap/client'
import { createSession } from './auth'

/**
 * Resolves the mailbox identity freshly from Stalwart (no shared cache)
 * and creates an isolated server-side session bound to a new signed cookie.
 */
export async function establishSession(
  event: H3Event,
  tokens: OAuthTokens,
  fallbackEmail?: string,
): Promise<void> {
  let jmapSession: JmapSession | undefined
  const normalisedFallback = (fallbackEmail ?? '').trim().toLowerCase()

  try {
    // Pass no sessionId so discovery ALWAYS calls Stalwart with this user's token
    jmapSession = await discoverJmapSession(tokens.accessToken)
  }
  catch (err) {
    console.error('[auth] JMAP session discovery failed during login:', err)
    throw createError({
      statusCode: 502,
      statusMessage: 'Signed in, but could not discover your mailbox session on the mail server',
    })
  }

  let username = normalisedFallback || ''
  let displayName = normalisedFallback || ''
  let email = normalisedFallback || ''

  try {
    const client = new JmapClient(jmapSession.apiUrl, tokens.accessToken)
    const response = await client.request([
      ['Identity/get', { accountId: jmapSession.accountId, ids: null }, 'identities'],
    ])
    const args = client.getResponse<{ list: Identity[] }>(response, 'identities')
    const identities = args.list ?? []

    // Prefer the identity matching the email used to sign in, if provided
    const matched = normalisedFallback
      ? identities.find(i => i.email?.toLowerCase() === normalisedFallback)
      : undefined
    const identity = matched ?? identities[0]

    if (identity?.email) {
      username = identity.email
      displayName = (identity.name || identity.email).trim() || identity.email
      email = identity.email
    }
  }
  catch (err) {
    console.warn('[auth] Identity/get failed during login; /api/session will retry:', err)
  }

  // Never fall back to a shared identifier like "user"
  if (!username) {
    username = `acct:${jmapSession.accountId}`
  }
  if (!displayName) {
    displayName = email || 'User'
  }

  await createSession(event, {
    username,
    displayName,
    email,
    tokens,
    jmapSession,
  })
}
