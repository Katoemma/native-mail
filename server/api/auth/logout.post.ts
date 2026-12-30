import {
  readVerifiedSessionId,
  deleteSessionById,
  clearSessionCookie,
} from '../../utils/auth'

/**
 * POST /api/auth/logout
 *
 * Stalwart does not expose a token revocation endpoint.
 * Logout immediately deletes the server-side session record (including its
 * cached JMAP session and OAuth tokens) and clears the browser cookie.
 */
export default defineEventHandler(async (event) => {
  const sid = readVerifiedSessionId(event)
  if (sid) {
    await deleteSessionById(sid)
  }

  clearSessionCookie(event)
  return { ok: true }
})
