import { d as defineEventHandler, a as getQuery, h as sendRedirect, c as createError, i as getCookie, u as useRuntimeConfig, e as getAuthCookieOptions, j as deleteCookie } from '../../../nitro/nitro.mjs';
import { timingSafeEqual } from 'node:crypto';
import { d as discoverOAuthMetadata, e as exchangeCodeForTokens } from '../../../_/oauth.mjs';
import { e as establishSession } from '../../../_/establish-session.mjs';
import 'node:http';
import 'node:https';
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
import '../../../_/client.mjs';

const PKCE_COOKIE = "nm_pkce";
const STATE_COOKIE = "nm_state";
function safeEqual(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
function clearFlowCookie(event, name) {
  const opts = getAuthCookieOptions(event, 0, true);
  deleteCookie(event, name, {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure: opts.secure,
    path: opts.path
  });
}
const callback_get = defineEventHandler(async (event) => {
  const config = useRuntimeConfig();
  const query = getQuery(event);
  const code = query.code;
  const returnedState = query.state;
  const errorParam = query.error;
  if (errorParam) {
    return sendRedirect(event, `/login?error=${encodeURIComponent(errorParam)}`, 302);
  }
  if (!code) {
    throw createError({ statusCode: 400, statusMessage: "Missing authorization code" });
  }
  const savedState = getCookie(event, STATE_COOKIE);
  const pkceVerifier = getCookie(event, PKCE_COOKIE);
  clearFlowCookie(event, PKCE_COOKIE);
  clearFlowCookie(event, STATE_COOKIE);
  if (!savedState || !returnedState || !safeEqual(savedState, returnedState)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid state parameter \u2014 possible CSRF attempt" });
  }
  if (!pkceVerifier) {
    throw createError({ statusCode: 400, statusMessage: "Missing PKCE verifier" });
  }
  const metadata = await discoverOAuthMetadata(config.jmapBaseUrl);
  let tokens;
  try {
    tokens = await exchangeCodeForTokens({
      tokenEndpoint: metadata.token_endpoint,
      clientId: config.oauthClientId,
      clientSecret: config.oauthClientSecret,
      redirectUri: config.oauthRedirectUri,
      code,
      codeVerifier: pkceVerifier
    });
  } catch {
    throw createError({
      statusCode: 401,
      statusMessage: "Token exchange failed \u2014 invalid code or client credentials"
    });
  }
  await establishSession(event, tokens);
  return sendRedirect(event, "/mail/inbox", 302);
});

export { callback_get as default };
//# sourceMappingURL=callback.get.mjs.map
