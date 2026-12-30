import type { H3Event } from 'h3'
import type { JmapSession, OAuthTokens } from '../../shared/types'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// ---------------------------------------------------------------------------
// Session shape — stored strictly server-side, never sent to the browser.
// Only a small signed opaque session ID (sid.hmac) is stored in the cookie.
// ---------------------------------------------------------------------------
export interface SessionData {
  sid: string
  username: string
  displayName: string
  email: string
  /** OAuth tokens — kept server-side only; no password is ever stored */
  tokens: OAuthTokens
  /** Per-session JMAP discovery cache (never shared across users/logins) */
  jmapSession?: JmapSession
  jmapSessionCachedAt?: number
  createdAt: number
  updatedAt: number
  expiresAt: number
}

export const SESSION_COOKIE_NAME = 'nm_session'
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7 // 7 days
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000
const SESSION_PREFIX = 'auth-session:'

// Ephemeral per-process fallback secret if SESSION_SECRET is unset/empty.
// Never uses a hardcoded literal string.
let ephemeralSecret: string | null = null

export function getSessionSecret(): string {
  const config = useRuntimeConfig()
  const configured = (config.sessionSecret || process.env.SESSION_SECRET || '').trim()
  if (configured && configured.length >= 16) return configured
  if (!ephemeralSecret) {
    ephemeralSecret = randomBytes(32).toString('base64url')
    console.warn('[auth] SESSION_SECRET is not set (or too short). Using an ephemeral in-memory secret; sessions will reset on restart.')
  }
  return ephemeralSecret
}

// ---------------------------------------------------------------------------
// Signing helpers (HMAC-SHA256 with constant-time verification)
// ---------------------------------------------------------------------------

function signValue(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url')
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function signSessionId(sid: string, secret: string): string {
  const sig = signValue(sid, secret)
  return `${sid}.${sig}`
}

export function verifySessionCookie(token: string, secret: string): string | null {
  const dot = token.lastIndexOf('.')
  if (dot <= 0) return null
  const sid = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  if (!sid || !sig) return null
  const expected = signValue(sid, secret)
  if (!safeEqual(expected, sig)) return null
  return sid
}

// ---------------------------------------------------------------------------
// Request protocol & cookie attribute helpers
// ---------------------------------------------------------------------------

export function isSecureRequest(event: H3Event): boolean {
  const forwardedProto = (getHeader(event, 'x-forwarded-proto') ?? '').split(',')[0]?.trim().toLowerCase()
  if (forwardedProto) return forwardedProto === 'https'
  const forwarded = getHeader(event, 'forwarded') ?? ''
  if (/proto=https/i.test(forwarded)) return true
  try {
    return getRequestURL(event).protocol === 'https:'
  }
  catch {
    return false
  }
}

export function getAuthCookieOptions(event: H3Event, maxAge: number, forOAuthFlow = false) {
  const secure = isSecureRequest(event)
  return {
    httpOnly: true,
    // Over HTTPS, SameSite=None + Partitioned works in both top-level tabs and embedded iframes/OAuth redirects.
    // Over plain HTTP (e.g. localhost dev), browsers reject SameSite=None without Secure, so fall back to Lax.
    sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
    secure,
    path: '/',
    maxAge,
    ...(secure && !forOAuthFlow ? { partitioned: true } : {}),
  }
}

export function setSessionCookieId(event: H3Event, sid: string): void {
  const token = signSessionId(sid, getSessionSecret())
  setCookie(event, SESSION_COOKIE_NAME, token, getAuthCookieOptions(event, SESSION_TTL_SECONDS))
}

export function clearSessionCookie(event: H3Event): void {
  const opts = getAuthCookieOptions(event, 0)
  deleteCookie(event, SESSION_COOKIE_NAME, {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure: opts.secure,
    path: opts.path,
    ...(opts.partitioned ? { partitioned: true } : {}),
  })
}

// ---------------------------------------------------------------------------
// Server-side session storage helpers (strictly isolated by random sid)
// ---------------------------------------------------------------------------

function sessionStorageKey(sid: string): string {
  return `${SESSION_PREFIX}${sid}`
}

export async function createSession(
  event: H3Event,
  input: {
    username: string
    displayName: string
    email: string
    tokens: OAuthTokens
    jmapSession?: JmapSession
  },
): Promise<SessionData> {
  // Always revoke any previous session bound to this browser cookie on fresh login
  const previousSid = readVerifiedSessionId(event)
  if (previousSid) {
    await deleteSessionById(previousSid)
  }

  const now = Date.now()
  const sid = randomBytes(32).toString('base64url')
  const session: SessionData = {
    sid,
    username: input.username,
    displayName: input.displayName,
    email: input.email,
    tokens: input.tokens,
    jmapSession: input.jmapSession,
    jmapSessionCachedAt: input.jmapSession ? now : undefined,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + SESSION_TTL_MS,
  }

  const storage = useStorage('session-cache')
  await storage.setItem(sessionStorageKey(sid), session)
  setSessionCookieId(event, sid)
  return session
}

export async function getSessionById(sid: string): Promise<SessionData | null> {
  if (!sid) return null
  const storage = useStorage('session-cache')
  const session = await storage.getItem<SessionData>(sessionStorageKey(sid))
  if (!session) return null
  if (Date.now() > session.expiresAt) {
    await storage.removeItem(sessionStorageKey(sid))
    return null
  }
  return session
}

export async function updateSessionById(
  sid: string,
  patch: Partial<Omit<SessionData, 'sid' | 'createdAt'>>,
): Promise<SessionData | null> {
  const existing = await getSessionById(sid)
  if (!existing) return null
  const updated: SessionData = {
    ...existing,
    ...patch,
    sid: existing.sid,
    createdAt: existing.createdAt,
    updatedAt: Date.now(),
  }
  const storage = useStorage('session-cache')
  await storage.setItem(sessionStorageKey(sid), updated)
  return updated
}

export async function deleteSessionById(sid: string): Promise<void> {
  if (!sid) return
  const storage = useStorage('session-cache')
  await storage.removeItem(sessionStorageKey(sid))
}

export function readVerifiedSessionId(event: H3Event): string | null {
  const raw = getCookie(event, SESSION_COOKIE_NAME)
  if (!raw) return null
  return verifySessionCookie(raw, getSessionSecret())
}

export function readVerifiedSessionIdFromCookieHeader(cookieHeader: string): string | null {
  const match = cookieHeader.match(/(?:^|;\s*)nm_session=([^;]+)/)
  if (!match?.[1]) return null
  try {
    return verifySessionCookie(decodeURIComponent(match[1]), getSessionSecret())
  }
  catch {
    return null
  }
}

/** Reads and validates the session from cookie + server store. Returns null if missing/expired. */
export async function getSession(event: H3Event): Promise<SessionData | null> {
  const sid = readVerifiedSessionId(event)
  if (!sid) return null
  return getSessionById(sid)
}

/** Reads and validates the session, throwing 401 and clearing cookie if invalid/expired. */
export async function requireSession(event: H3Event): Promise<SessionData> {
  const sid = readVerifiedSessionId(event)
  if (!sid) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorised' })
  }
  const session = await getSessionById(sid)
  if (!session) {
    clearSessionCookie(event)
    throw createError({ statusCode: 401, statusMessage: 'Session expired — please sign in again' })
  }
  return session
}

/**
 * Updates just the token portion of an existing server-side session.
 * Called after a successful token refresh.
 */
export async function refreshSessionTokens(sid: string, tokens: OAuthTokens): Promise<void> {
  await updateSessionById(sid, { tokens })
}
