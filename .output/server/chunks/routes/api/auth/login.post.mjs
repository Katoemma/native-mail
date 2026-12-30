import { d as defineEventHandler, k as readBody, c as createError, u as useRuntimeConfig } from '../../../nitro/nitro.mjs';
import { l as loginWithPassword } from '../../../_/oauth.mjs';
import { e as establishSession } from '../../../_/establish-session.mjs';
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
import '../../../_/client.mjs';

const login_post = defineEventHandler(async (event) => {
  var _a, _b, _c;
  const config = useRuntimeConfig();
  const body = await readBody(event);
  const email = ((_a = body == null ? void 0 : body.email) != null ? _a : "").trim();
  const password = (_b = body == null ? void 0 : body.password) != null ? _b : "";
  const otp = ((_c = body == null ? void 0 : body.otp) != null ? _c : "").trim();
  if (!email || !password) {
    throw createError({ statusCode: 400, statusMessage: "Email and password are required" });
  }
  let result;
  try {
    result = await loginWithPassword({
      baseUrl: config.jmapBaseUrl,
      clientId: config.oauthClientId,
      clientSecret: config.oauthClientSecret,
      redirectUri: config.oauthRedirectUri,
      scope: config.oauthScope,
      email,
      password,
      mfaToken: otp || void 0
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[auth/login] Upstream login error:", message);
    throw createError({
      statusCode: 502,
      statusMessage: message && message.length < 180 ? `Mail server sign-in error: ${message}` : "Could not reach the mail server"
    });
  }
  if (result.kind === "mfa") {
    throw createError({
      statusCode: 401,
      statusMessage: "Enter the code from your authenticator app",
      data: { code: "mfa_required" }
    });
  }
  if (result.kind === "misconfigured") {
    throw createError({
      statusCode: 502,
      statusMessage: result.reason
    });
  }
  if (result.kind === "invalid") {
    throw createError({
      statusCode: 401,
      statusMessage: "Invalid email or password"
    });
  }
  await establishSession(event, result.tokens, email);
  return { ok: true };
});

export { login_post as default };
//# sourceMappingURL=login.post.mjs.map
