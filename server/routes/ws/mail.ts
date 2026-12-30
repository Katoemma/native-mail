/**
 * WebSocket BFF proxy — /ws/mail
 *
 * Browser connects here (authenticated via opaque signed session cookie).
 * Server resolves the session server-side, refreshes the OAuth token via
 * the shared single-flight lock (so WS never races with HTTP calls), and
 * proxies StateChange push events back to the browser.
 *
 * Security boundary: OAuth tokens never reach the browser.
 */

import {
  readVerifiedSessionIdFromCookieHeader,
  getSessionById,
} from '../../utils/auth'
import { discoverJmapSession } from '../../services/jmap/session'
import { resolveAccessTokenForSession } from '../../services/jmap/client'

// Map of peer.id → Stalwart WebSocket
const stalwartConnections = new Map<string, import('ws').WebSocket>()

export default defineWebSocketHandler({

  async open(peer) {
    // ── Auth ──────────────────────────────────────────────────────────────
    const request = peer.request as unknown as Request
    const cookieHeader = request.headers.get('cookie') ?? ''
    const sid = readVerifiedSessionIdFromCookieHeader(cookieHeader)
    if (!sid) {
      peer.send(JSON.stringify({ type: 'error', message: 'Unauthorised' }))
      peer.close()
      return
    }

    const session = await getSessionById(sid)
    if (!session) {
      peer.send(JSON.stringify({ type: 'error', message: 'Session expired' }))
      peer.close()
      return
    }

    const { username } = session

    // ── Refresh via shared single-flight lock (persists to server store) ──
    let accessToken: string
    try {
      accessToken = await resolveAccessTokenForSession(sid)
    }
    catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      peer.send(JSON.stringify({ type: 'error', message: `Token refresh failed: ${msg}` }))
      peer.close()
      return
    }

    // ── Get the JMAP WebSocket URL scoped strictly to this sid ────────────
    let wsUrl: string
    try {
      const jmapSession = await discoverJmapSession(accessToken, sid)

      const wsCap = jmapSession.capabilities?.['urn:ietf:params:jmap:websocket'] as
        | { url?: string }
        | undefined

      wsUrl = wsCap?.url
        ?? jmapSession.apiUrl
          .replace(/^https/, 'wss')
          .replace(/^http/, 'ws')
          .replace(/\/jmap\/?$/, '/jmap/ws')
    }
    catch {
      peer.send(JSON.stringify({ type: 'error', message: 'JMAP discovery failed' }))
      peer.close()
      return
    }

    // ── Connect to Stalwart JMAP WebSocket (server-side) ──────────────────
    try {
      const { WebSocket: NodeWS } = await import('ws')

      const stalwartWs = new NodeWS(wsUrl, ['jmap'], {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })

      stalwartConnections.set(peer.id, stalwartWs)

      stalwartWs.on('open', () => {
        stalwartWs.send(JSON.stringify({
          '@type':   'WebSocketPushEnable',
          dataTypes: null,
          pushState: null,
        }))
        peer.send(JSON.stringify({ type: 'connected' }))
      })

      stalwartWs.on('message', (data) => {
        try {
          const text = data.toString('utf8')
          const msg  = JSON.parse(text)

          if (msg['@type'] === 'StateChange') {
            peer.send(JSON.stringify({
              type:    'StateChange',
              changed: msg.changed ?? {},
            }))
          }
        }
        catch {
          // Ignore malformed messages
        }
      })

      stalwartWs.on('error', (err) => {
        console.error(`[ws/mail] Stalwart WS error for ${username}:`, err.message)
        peer.send(JSON.stringify({ type: 'stalwart_error', message: err.message }))
      })

      stalwartWs.on('close', (code, reason) => {
        stalwartConnections.delete(peer.id)
        peer.send(JSON.stringify({
          type:   'stalwart_closed',
          code,
          reason: reason.toString(),
        }))
      })
    }
    catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[ws/mail] Failed to connect for ${username}:`, msg)
      peer.send(JSON.stringify({ type: 'error', message: `Connect failed: ${msg}` }))
      peer.close()
    }
  },

  close(peer) {
    const stalwartWs = stalwartConnections.get(peer.id)
    if (stalwartWs) {
      stalwartWs.close()
      stalwartConnections.delete(peer.id)
    }
  },

  error(peer) {
    const stalwartWs = stalwartConnections.get(peer.id)
    if (stalwartWs) {
      stalwartWs.close()
      stalwartConnections.delete(peer.id)
    }
  },
})
