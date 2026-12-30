import {
  requireSession,
  updateSessionById,
  deleteSessionById,
  clearSessionCookie,
} from '../utils/auth'
import { resolveAccessTokenForSession, JmapClient } from '../services/jmap/client'
import { discoverJmapSession } from '../services/jmap/session'
import { getIdentities } from '../services/jmap/identity'
import { JmapError } from '../utils/jmap-error'
import type { ApiSessionResponse } from '../../shared/types'

/**
 * Returns safe user info for the browser.
 *
 * Proactively refreshes the Stalwart access token via the shared single-flight lock.
 * Auth failures revoke the server session, clear the cookie, and return 401.
 * Transient Stalwart outages still return the active server session (soft).
 */
export default defineEventHandler(async (event): Promise<ApiSessionResponse> => {
  const session = await requireSession(event)

  let { username, displayName, email } = session
  let accessToken = session.tokens.accessToken

  // Keep Stalwart token fresh — hard fail only on auth rejection
  try {
    accessToken = await resolveAccessTokenForSession(session.sid)
  }
  catch (err: unknown) {
    if (err instanceof JmapError && (err.type === 'authenticationFailed' || err.status === 401)) {
      await deleteSessionById(session.sid)
      clearSessionCookie(event)
      throw createError({
        statusCode: 401,
        statusMessage: 'Session expired — please sign in again',
      })
    }
    // Network / upstream blip — continue with existing server session
  }

  const needsHeal =
    !displayName?.trim()
    || !email?.trim()
    || username === 'unknown'
    || username === 'user'
    || username.startsWith('acct:')

  if (needsHeal) {
    try {
      const jmapSession = await discoverJmapSession(accessToken, session.sid)
      const client      = new JmapClient(jmapSession.apiUrl, accessToken)
      const identities  = await getIdentities(client, jmapSession.accountId)
      const identity    = email
        ? identities.find(i => i.email?.toLowerCase() === email.toLowerCase()) ?? identities[0]
        : identities[0]

      if (identity?.email) {
        username    = identity.email
        displayName = (identity.name || identity.email).trim() || identity.email
        email       = identity.email

        await updateSessionById(session.sid, {
          username,
          displayName,
          email,
        })
      }
    }
    catch {
      // Non-fatal
    }
  }

  return {
    username:    username || email || 'user',
    displayName: (displayName || email || username || 'User').trim(),
    email:       (email || '').trim(),
  }
})
