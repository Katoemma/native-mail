import type { JmapSession } from '../../../shared/types'
import { JmapError } from '../../utils/jmap-error'
import { getSessionById, updateSessionById } from '../../utils/auth'

const JMAP_SESSION_TTL_MS = 10 * 60 * 1000 // 10 minutes

/**
 * Discovers the JMAP session from /.well-known/jmap using a Bearer token.
 *
 * Caching is STRICTLY scoped to a unique server session ID (sid) with a TTL —
 * never keyed by a shared string like "_login_" or mutable username.
 * When `sessionId` is omitted (e.g. during login), discovery always hits Stalwart fresh.
 */
export async function discoverJmapSession(
  accessToken: string,
  sessionId?: string,
): Promise<JmapSession> {
  if (sessionId) {
    const existing = await getSessionById(sessionId)
    if (
      existing?.jmapSession
      && existing.jmapSessionCachedAt
      && Date.now() - existing.jmapSessionCachedAt < JMAP_SESSION_TTL_MS
    ) {
      return existing.jmapSession
    }
  }

  const config       = useRuntimeConfig()
  const baseUrl      = config.jmapBaseUrl.replace(/\/+$/, '')
  const discoveryUrl = `${baseUrl}/.well-known/jmap`

  let raw: unknown
  try {
    raw = await $fetch<unknown>(discoveryUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  }
  catch (err: unknown) {
    const status = (err as { response?: { status?: number }; statusCode?: number })?.response?.status
      ?? (err as { statusCode?: number })?.statusCode
    if (status === 401) {
      throw new JmapError('authenticationFailed', 'Bearer token rejected by Stalwart', undefined, 401)
    }
    throw new JmapError('serverFail', `JMAP discovery failed: ${String(err)}`, undefined, 503)
  }

  const data = raw as {
    apiUrl?: string
    uploadUrl?: string
    downloadUrl?: string
    eventSourceUrl?: string
    primaryAccounts?: Record<string, string>
    capabilities?: Record<string, unknown>
  }

  const accountId = data.primaryAccounts?.['urn:ietf:params:jmap:mail']
  if (!accountId) {
    throw new JmapError('accountNotFound', 'Could not determine JMAP account ID from session')
  }

  const session: JmapSession = {
    apiUrl:         data.apiUrl         ?? `${baseUrl}/jmap/`,
    uploadUrl:      data.uploadUrl      ?? `${baseUrl}/jmap/upload/{accountId}/`,
    downloadUrl:    data.downloadUrl    ?? `${baseUrl}/jmap/download/{accountId}/{blobId}/{name}`,
    eventSourceUrl: data.eventSourceUrl ?? `${baseUrl}/jmap/eventsource/`,
    accountId,
    capabilities: data.capabilities ?? {},
  }

  if (sessionId) {
    await updateSessionById(sessionId, {
      jmapSession: session,
      jmapSessionCachedAt: Date.now(),
    })
  }

  return session
}

export function buildDownloadUrl(session: JmapSession, blobId: string, name: string): string {
  return session.downloadUrl
    .replace('{accountId}', session.accountId)
    .replace('{blobId}',    encodeURIComponent(blobId))
    .replace('{name}',      encodeURIComponent(name))
}

export function buildUploadUrl(session: JmapSession): string {
  return session.uploadUrl.replace('{accountId}', session.accountId)
}
