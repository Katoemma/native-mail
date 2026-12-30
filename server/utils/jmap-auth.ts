/**
 * Authenticated JMAP context for API routes.
 *
 * Refreshes the OAuth access token via a per-session single-flight lock,
 * then discovers the JMAP session strictly scoped to the user's sid.
 * Auth failures revoke the server-side session + clear the cookie and return 401.
 */
import type { H3Event } from 'h3'
import type { JmapSession } from '../../shared/types'
import { requireSession, clearSessionCookie, deleteSessionById, type SessionData } from './auth'
import { discoverJmapSession } from '../services/jmap/session'
import { JmapClient, resolveAccessTokenForSession } from '../services/jmap/client'
import { JmapError, jmapErrorToStatus } from './jmap-error'

export interface JmapContext {
  session: SessionData
  jmapSession: JmapSession
  client: JmapClient
  accessToken: string
}

export async function useJmap(event: H3Event): Promise<JmapContext> {
  const session = await requireSession(event)

  try {
    // 1. Refresh access token with single-flight lock keyed by session.sid
    const accessToken = await resolveAccessTokenForSession(session.sid)

    // 2. Discover JMAP endpoints scoped strictly to this session.sid
    const jmapSession = await discoverJmapSession(accessToken, session.sid)

    // 3. Client ready for JMAP method calls
    const client = new JmapClient(jmapSession.apiUrl, accessToken)

    return { session, jmapSession, client, accessToken }
  }
  catch (err: unknown) {
    throw await handleJmapAuthError(event, err, session.sid)
  }
}

/** Run a JMAP-backed handler; maps auth failures to 401 + cleared session. */
export async function withJmap<T>(
  event: H3Event,
  fn: (ctx: JmapContext) => Promise<T>,
): Promise<T> {
  const ctx = await useJmap(event)
  try {
    return await fn(ctx)
  }
  catch (err: unknown) {
    throw await handleJmapAuthError(event, err, ctx.session.sid)
  }
}

/** Convert JmapError / refresh failures into H3 errors; revoke session on auth loss. */
export async function handleJmapAuthError(event: H3Event, err: unknown, sid?: string): Promise<never> {
  // Already an H3 error (e.g. createError 404 from a route) — pass through
  if (isH3Error(err)) throw err

  if (err instanceof JmapError) {
    if (err.type === 'authenticationFailed' || err.status === 401) {
      if (sid) await deleteSessionById(sid)
      clearSessionCookie(event)
      throw createError({
        statusCode: 401,
        statusMessage: 'Session expired — please sign in again',
      })
    }
    throw createError({
      statusCode: err.status ?? jmapErrorToStatus(err.type),
      statusMessage: err.description ?? err.type,
    })
  }

  // Fetch/ofetch errors from token refresh
  const status = (err as { statusCode?: number; status?: number; response?: { status?: number } })
  const code = status?.statusCode ?? status?.status ?? status?.response?.status
  if (code === 401 || code === 400) {
    if (sid) await deleteSessionById(sid)
    clearSessionCookie(event)
    throw createError({
      statusCode: 401,
      statusMessage: 'Session expired — please sign in again',
    })
  }

  throw err instanceof Error
    ? createError({ statusCode: 502, statusMessage: err.message })
    : createError({ statusCode: 502, statusMessage: 'Upstream mail server error' })
}

function isH3Error(err: unknown): boolean {
  return !!err
    && typeof err === 'object'
    && 'statusCode' in err
    && typeof (err as { statusCode: unknown }).statusCode === 'number'
}
