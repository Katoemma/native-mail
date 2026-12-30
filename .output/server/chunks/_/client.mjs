import { x as getSessionById, u as useRuntimeConfig, t as updateSessionById, y as refreshSessionTokens } from '../nitro/nitro.mjs';
import { i as isTokenExpired, d as discoverOAuthMetadata, r as refreshAccessToken } from './oauth.mjs';

var __defProp$1 = Object.defineProperty;
var __defNormalProp$1 = (obj, key, value) => key in obj ? __defProp$1(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField$1 = (obj, key, value) => __defNormalProp$1(obj, typeof key !== "symbol" ? key + "" : key, value);
class JmapError extends Error {
  constructor(type, description, properties, status) {
    super(description != null ? description : type);
    __publicField$1(this, "type", type);
    __publicField$1(this, "description", description);
    __publicField$1(this, "properties", properties);
    __publicField$1(this, "status", status);
    this.name = "JmapError";
  }
}
function extractJmapError(methodResponses) {
  var _a;
  for (const response of methodResponses) {
    const [name, args] = response;
    if (name === "error") {
      return new JmapError(
        (_a = args.type) != null ? _a : "unknownError",
        args.description
      );
    }
  }
  return null;
}
function jmapErrorToStatus(type) {
  switch (type) {
    case "authenticationFailed":
      return 401;
    case "notFound":
      return 404;
    case "forbidden":
      return 403;
    case "accountNotFound":
      return 404;
    case "invalidArguments":
      return 400;
    case "invalidPatch":
      return 400;
    case "stateMismatch":
      return 409;
    case "serverFail":
      return 500;
    case "serverUnavailable":
      return 503;
    case "overQuota":
      return 507;
    case "tooLarge":
      return 413;
    case "rateLimit":
      return 429;
    default:
      return 500;
  }
}

const JMAP_SESSION_TTL_MS = 10 * 60 * 1e3;
async function discoverJmapSession(accessToken, sessionId) {
  var _a, _b, _c, _d, _e, _f, _g, _h;
  if (sessionId) {
    const existing = await getSessionById(sessionId);
    if ((existing == null ? void 0 : existing.jmapSession) && existing.jmapSessionCachedAt && Date.now() - existing.jmapSessionCachedAt < JMAP_SESSION_TTL_MS) {
      return existing.jmapSession;
    }
  }
  const config = useRuntimeConfig();
  const baseUrl = config.jmapBaseUrl.replace(/\/+$/, "");
  const discoveryUrl = `${baseUrl}/.well-known/jmap`;
  let raw;
  try {
    raw = await $fetch(discoveryUrl, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
  } catch (err) {
    const status = (_b = (_a = err == null ? void 0 : err.response) == null ? void 0 : _a.status) != null ? _b : err == null ? void 0 : err.statusCode;
    if (status === 401) {
      throw new JmapError("authenticationFailed", "Bearer token rejected by Stalwart", void 0, 401);
    }
    throw new JmapError("serverFail", `JMAP discovery failed: ${String(err)}`, void 0, 503);
  }
  const data = raw;
  const accountId = (_c = data.primaryAccounts) == null ? void 0 : _c["urn:ietf:params:jmap:mail"];
  if (!accountId) {
    throw new JmapError("accountNotFound", "Could not determine JMAP account ID from session");
  }
  const session = {
    apiUrl: (_d = data.apiUrl) != null ? _d : `${baseUrl}/jmap/`,
    uploadUrl: (_e = data.uploadUrl) != null ? _e : `${baseUrl}/jmap/upload/{accountId}/`,
    downloadUrl: (_f = data.downloadUrl) != null ? _f : `${baseUrl}/jmap/download/{accountId}/{blobId}/{name}`,
    eventSourceUrl: (_g = data.eventSourceUrl) != null ? _g : `${baseUrl}/jmap/eventsource/`,
    accountId,
    capabilities: (_h = data.capabilities) != null ? _h : {}
  };
  if (sessionId) {
    await updateSessionById(sessionId, {
      jmapSession: session,
      jmapSessionCachedAt: Date.now()
    });
  }
  return session;
}
function buildDownloadUrl(session, blobId, name) {
  return session.downloadUrl.replace("{accountId}", session.accountId).replace("{blobId}", encodeURIComponent(blobId)).replace("{name}", encodeURIComponent(name));
}
function buildUploadUrl(session) {
  return session.uploadUrl.replace("{accountId}", session.accountId);
}

var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
const JMAP_USING = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
  "urn:ietf:params:jmap:submission"
];
const refreshInFlight = /* @__PURE__ */ new Map();
class JmapClient {
  constructor(apiUrl, accessToken) {
    __publicField(this, "apiUrl", apiUrl);
    __publicField(this, "accessToken", accessToken);
  }
  async request(methodCalls, using = JMAP_USING) {
    var _a, _b;
    const body = {
      using,
      methodCalls
    };
    let raw;
    try {
      raw = await $fetch(this.apiUrl, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${this.accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
      });
    } catch (err) {
      const status = (_b = (_a = err == null ? void 0 : err.response) == null ? void 0 : _a.status) != null ? _b : err == null ? void 0 : err.statusCode;
      if (status === 401) {
        throw new JmapError("authenticationFailed", "Token invalid or expired", void 0, 401);
      }
      throw new JmapError("serverFail", `JMAP request failed: ${String(err)}`, void 0, 500);
    }
    const response = raw;
    const jmapErr = extractJmapError(response.methodResponses);
    if (jmapErr) throw jmapErr;
    return response;
  }
  getResponse(response, callId) {
    const found = response.methodResponses.find((r) => r[2] === callId);
    if (!found) {
      throw new JmapError("notFound", `No response for callId "${callId}"`);
    }
    return found[1];
  }
}
async function resolveAccessTokenForSession(sid) {
  const current = await getSessionById(sid);
  if (!current) {
    throw new JmapError("authenticationFailed", "Session expired \u2014 please sign in again", void 0, 401);
  }
  if (!isTokenExpired(current.tokens)) {
    return current.tokens.accessToken;
  }
  let promise = refreshInFlight.get(sid);
  if (!promise) {
    promise = (async () => {
      var _a, _b, _c;
      const latest = await getSessionById(sid);
      if (!latest) {
        throw new JmapError("authenticationFailed", "Session expired \u2014 please sign in again", void 0, 401);
      }
      if (!isTokenExpired(latest.tokens)) {
        return latest.tokens;
      }
      if (!latest.tokens.refreshToken) {
        throw new JmapError("authenticationFailed", "Access token expired and no refresh token available", void 0, 401);
      }
      const config = useRuntimeConfig();
      const metadata = await discoverOAuthMetadata(config.jmapBaseUrl);
      try {
        const refreshed = await refreshAccessToken({
          tokenEndpoint: metadata.token_endpoint,
          clientId: config.oauthClientId,
          clientSecret: config.oauthClientSecret,
          refreshToken: latest.tokens.refreshToken
        });
        await refreshSessionTokens(sid, refreshed);
        return refreshed;
      } catch (err) {
        const errObj = err;
        const code = (_c = (_a = errObj == null ? void 0 : errObj.statusCode) != null ? _a : errObj == null ? void 0 : errObj.status) != null ? _c : (_b = errObj == null ? void 0 : errObj.response) == null ? void 0 : _b.status;
        if (code === 400 || code === 401) {
          throw new JmapError(
            "authenticationFailed",
            "Refresh token rejected \u2014 please sign in again",
            void 0,
            401
          );
        }
        throw err;
      }
    })().finally(() => {
      refreshInFlight.delete(sid);
    });
    refreshInFlight.set(sid, promise);
  }
  const tokens = await promise;
  return tokens.accessToken;
}

export { JmapClient as J, JmapError as a, buildUploadUrl as b, buildDownloadUrl as c, discoverJmapSession as d, jmapErrorToStatus as j, resolveAccessTokenForSession as r };
//# sourceMappingURL=client.mjs.map
