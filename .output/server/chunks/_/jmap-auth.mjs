import { q as requireSession, n as deleteSessionById, o as clearSessionCookie, c as createError } from '../nitro/nitro.mjs';
import { r as resolveAccessTokenForSession, d as discoverJmapSession, J as JmapClient, a as JmapError, j as jmapErrorToStatus } from './client.mjs';

async function useJmap(event) {
  const session = await requireSession(event);
  try {
    const accessToken = await resolveAccessTokenForSession(session.sid);
    const jmapSession = await discoverJmapSession(accessToken, session.sid);
    const client = new JmapClient(jmapSession.apiUrl, accessToken);
    return { session, jmapSession, client, accessToken };
  } catch (err) {
    throw await handleJmapAuthError(event, err, session.sid);
  }
}
async function withJmap(event, fn) {
  const ctx = await useJmap(event);
  try {
    return await fn(ctx);
  } catch (err) {
    throw await handleJmapAuthError(event, err, ctx.session.sid);
  }
}
async function handleJmapAuthError(event, err, sid) {
  var _a, _b, _c, _d, _e;
  if (isH3Error(err)) throw err;
  if (err instanceof JmapError) {
    if (err.type === "authenticationFailed" || err.status === 401) {
      if (sid) await deleteSessionById(sid);
      clearSessionCookie(event);
      throw createError({
        statusCode: 401,
        statusMessage: "Session expired \u2014 please sign in again"
      });
    }
    throw createError({
      statusCode: (_a = err.status) != null ? _a : jmapErrorToStatus(err.type),
      statusMessage: (_b = err.description) != null ? _b : err.type
    });
  }
  const status = err;
  const code = (_e = (_c = status == null ? void 0 : status.statusCode) != null ? _c : status == null ? void 0 : status.status) != null ? _e : (_d = status == null ? void 0 : status.response) == null ? void 0 : _d.status;
  if (code === 401 || code === 400) {
    if (sid) await deleteSessionById(sid);
    clearSessionCookie(event);
    throw createError({
      statusCode: 401,
      statusMessage: "Session expired \u2014 please sign in again"
    });
  }
  throw err instanceof Error ? createError({ statusCode: 502, statusMessage: err.message }) : createError({ statusCode: 502, statusMessage: "Upstream mail server error" });
}
function isH3Error(err) {
  return !!err && typeof err === "object" && "statusCode" in err && typeof err.statusCode === "number";
}

export { withJmap as w };
//# sourceMappingURL=jmap-auth.mjs.map
