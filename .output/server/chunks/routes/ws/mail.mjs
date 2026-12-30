import { v as defineWebSocketHandler, w as readVerifiedSessionIdFromCookieHeader, x as getSessionById } from '../../nitro/nitro.mjs';
import { r as resolveAccessTokenForSession, d as discoverJmapSession } from '../../_/client.mjs';
import 'node:http';
import 'node:https';
import 'node:crypto';
import 'stream';
import 'events';
import 'http';
import 'crypto';
import 'buffer';
import 'zlib';
import 'https';
import 'net';
import 'tls';
import 'url';
import 'node:events';
import 'node:buffer';
import 'node:fs';
import 'node:path';
import 'node:url';
import '../../_/oauth.mjs';

const stalwartConnections = /* @__PURE__ */ new Map();
const mail = defineWebSocketHandler({
  async open(peer) {
    var _a, _b, _c;
    const request = peer.request;
    const cookieHeader = (_a = request.headers.get("cookie")) != null ? _a : "";
    const sid = readVerifiedSessionIdFromCookieHeader(cookieHeader);
    if (!sid) {
      peer.send(JSON.stringify({ type: "error", message: "Unauthorised" }));
      peer.close();
      return;
    }
    const session = await getSessionById(sid);
    if (!session) {
      peer.send(JSON.stringify({ type: "error", message: "Session expired" }));
      peer.close();
      return;
    }
    const { username } = session;
    let accessToken;
    try {
      accessToken = await resolveAccessTokenForSession(sid);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      peer.send(JSON.stringify({ type: "error", message: `Token refresh failed: ${msg}` }));
      peer.close();
      return;
    }
    let wsUrl;
    try {
      const jmapSession = await discoverJmapSession(accessToken, sid);
      const wsCap = (_b = jmapSession.capabilities) == null ? void 0 : _b["urn:ietf:params:jmap:websocket"];
      wsUrl = (_c = wsCap == null ? void 0 : wsCap.url) != null ? _c : jmapSession.apiUrl.replace(/^https/, "wss").replace(/^http/, "ws").replace(/\/jmap\/?$/, "/jmap/ws");
    } catch {
      peer.send(JSON.stringify({ type: "error", message: "JMAP discovery failed" }));
      peer.close();
      return;
    }
    try {
      const { WebSocket: NodeWS } = await import('ws');
      const stalwartWs = new NodeWS(wsUrl, ["jmap"], {
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      });
      stalwartConnections.set(peer.id, stalwartWs);
      stalwartWs.on("open", () => {
        stalwartWs.send(JSON.stringify({
          "@type": "WebSocketPushEnable",
          dataTypes: null,
          pushState: null
        }));
        peer.send(JSON.stringify({ type: "connected" }));
      });
      stalwartWs.on("message", (data) => {
        var _a2;
        try {
          const text = data.toString("utf8");
          const msg = JSON.parse(text);
          if (msg["@type"] === "StateChange") {
            peer.send(JSON.stringify({
              type: "StateChange",
              changed: (_a2 = msg.changed) != null ? _a2 : {}
            }));
          }
        } catch {
        }
      });
      stalwartWs.on("error", (err) => {
        console.error(`[ws/mail] Stalwart WS error for ${username}:`, err.message);
        peer.send(JSON.stringify({ type: "stalwart_error", message: err.message }));
      });
      stalwartWs.on("close", (code, reason) => {
        stalwartConnections.delete(peer.id);
        peer.send(JSON.stringify({
          type: "stalwart_closed",
          code,
          reason: reason.toString()
        }));
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[ws/mail] Failed to connect for ${username}:`, msg);
      peer.send(JSON.stringify({ type: "error", message: `Connect failed: ${msg}` }));
      peer.close();
    }
  },
  close(peer) {
    const stalwartWs = stalwartConnections.get(peer.id);
    if (stalwartWs) {
      stalwartWs.close();
      stalwartConnections.delete(peer.id);
    }
  },
  error(peer) {
    const stalwartWs = stalwartConnections.get(peer.id);
    if (stalwartWs) {
      stalwartWs.close();
      stalwartConnections.delete(peer.id);
    }
  }
});

export { mail as default };
//# sourceMappingURL=mail.mjs.map
