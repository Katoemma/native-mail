import { u as useRuntimeConfig } from '../nitro/nitro.mjs';
import { d as discoverJmapSession, s as setSessionCookie } from './session.mjs';
import { J as JmapClient } from './client.mjs';

async function establishSession(event, tokens) {
  var _a;
  const config = useRuntimeConfig();
  let username = "user";
  let displayName = "User";
  let email = "";
  try {
    const jmapSession = await discoverJmapSession(tokens.accessToken, "_login_");
    const client = new JmapClient(jmapSession.apiUrl, tokens.accessToken);
    const response = await client.request([
      ["Identity/get", { accountId: jmapSession.accountId, ids: null }, "identities"]
    ]);
    const args = client.getResponse(response, "identities");
    const identity = (_a = args.list) == null ? void 0 : _a[0];
    if (identity == null ? void 0 : identity.email) {
      username = identity.email;
      displayName = (identity.name || identity.email).trim() || identity.email;
      email = identity.email;
      await discoverJmapSession(tokens.accessToken, username);
    }
  } catch (err) {
    console.warn("[auth] Identity/get failed, session will heal on next /api/session:", err);
  }
  setSessionCookie(event, { username, displayName, email, tokens }, config.sessionSecret);
}

export { establishSession as e };
//# sourceMappingURL=establish-session.mjs.map
