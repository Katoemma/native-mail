import { d as defineEventHandler, q as requireSession, n as deleteSessionById, o as clearSessionCookie, c as createError, t as updateSessionById } from '../../nitro/nitro.mjs';
import { r as resolveAccessTokenForSession, a as JmapError, d as discoverJmapSession, J as JmapClient } from '../../_/client.mjs';
import { g as getIdentities } from '../../_/identity.mjs';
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

const session_get = defineEventHandler(async (event) => {
  var _a;
  const session = await requireSession(event);
  let { username, displayName, email } = session;
  let accessToken = session.tokens.accessToken;
  try {
    accessToken = await resolveAccessTokenForSession(session.sid);
  } catch (err) {
    if (err instanceof JmapError && (err.type === "authenticationFailed" || err.status === 401)) {
      await deleteSessionById(session.sid);
      clearSessionCookie(event);
      throw createError({
        statusCode: 401,
        statusMessage: "Session expired \u2014 please sign in again"
      });
    }
  }
  const needsHeal = !(displayName == null ? void 0 : displayName.trim()) || !(email == null ? void 0 : email.trim()) || username === "unknown" || username === "user" || username.startsWith("acct:");
  if (needsHeal) {
    try {
      const jmapSession = await discoverJmapSession(accessToken, session.sid);
      const client = new JmapClient(jmapSession.apiUrl, accessToken);
      const identities = await getIdentities(client, jmapSession.accountId);
      const identity = email ? (_a = identities.find((i) => {
        var _a2;
        return ((_a2 = i.email) == null ? void 0 : _a2.toLowerCase()) === email.toLowerCase();
      })) != null ? _a : identities[0] : identities[0];
      if (identity == null ? void 0 : identity.email) {
        username = identity.email;
        displayName = (identity.name || identity.email).trim() || identity.email;
        email = identity.email;
        await updateSessionById(session.sid, {
          username,
          displayName,
          email
        });
      }
    } catch {
    }
  }
  return {
    username: username || email || "user",
    displayName: (displayName || email || username || "User").trim(),
    email: (email || "").trim()
  };
});

export { session_get as default };
//# sourceMappingURL=session.get.mjs.map
