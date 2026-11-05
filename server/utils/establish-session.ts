import type { H3Event } from 'h3'
import type { OAuthTokens, Identity } from '../../shared/types'
import { discoverJmapSession } from '../services/jmap/session'
import { JmapClient } from '../services/jmap/client'
import { setSessionCookie } from './auth'

/**
 * Resolves the mailbox identity and writes the signed session cookie.
 * Shared by the password login and the OAuth callback.
 */
export async function establishSession(event: H3Event, tokens: OAuthTokens): Promise<void> {
  const config = useRuntimeConfig()

  let username = 'user'
  let displayName = 'User'
  let email = ''

  try {
    const jmapSession = await discoverJmapSession(tokens.accessToken, '_login_')
    const client = new JmapClient(jmapSession.apiUrl, tokens.accessToken)

    const response = await client.request([
      ['Identity/get', { accountId: jmapSession.accountId, ids: null }, 'identities'],
    ])
    const args = client.getResponse<{ list: Identity[] }>(response, 'identities')
    const identity = args.list?.[0]

    if (identity?.email) {
      username = identity.email
      displayName = (identity.name || identity.email).trim() || identity.email
      email = identity.email
      await discoverJmapSession(tokens.accessToken, username)
    }
  }
  catch (err) {
    console.warn('[auth] Identity/get failed, session will heal on next /api/session:', err)
  }

  setSessionCookie(event, { username, displayName, email, tokens }, config.sessionSecret)
}
