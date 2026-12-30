import { c as createError, l as createSession } from '../nitro/nitro.mjs';
import { d as discoverJmapSession, J as JmapClient } from './client.mjs';

async function establishSession(event, tokens, fallbackEmail) {
  var _a;
  let jmapSession;
  const normalisedFallback = (fallbackEmail != null ? fallbackEmail : "").trim().toLowerCase();
  try {
    jmapSession = await discoverJmapSession(tokens.accessToken);
  } catch (err) {
    console.error("[auth] JMAP session discovery failed during login:", err);
    throw createError({
      statusCode: 502,
      statusMessage: "Signed in, but could not discover your mailbox session on the mail server"
    });
  }
  let username = normalisedFallback || "";
  let displayName = normalisedFallback || "";
  let email = normalisedFallback || "";
  try {
    const client = new JmapClient(jmapSession.apiUrl, tokens.accessToken);
    const response = await client.request([
      ["Identity/get", { accountId: jmapSession.accountId, ids: null }, "identities"]
    ]);
    const args = client.getResponse(response, "identities");
    const identities = (_a = args.list) != null ? _a : [];
    const matched = normalisedFallback ? identities.find((i) => {
      var _a2;
      return ((_a2 = i.email) == null ? void 0 : _a2.toLowerCase()) === normalisedFallback;
    }) : void 0;
    const identity = matched != null ? matched : identities[0];
    if (identity == null ? void 0 : identity.email) {
      username = identity.email;
      displayName = (identity.name || identity.email).trim() || identity.email;
      email = identity.email;
    }
  } catch (err) {
    console.warn("[auth] Identity/get failed during login; /api/session will retry:", err);
  }
  if (!username) {
    username = `acct:${jmapSession.accountId}`;
  }
  if (!displayName) {
    displayName = email || "User";
  }
  await createSession(event, {
    username,
    displayName,
    email,
    tokens,
    jmapSession
  });
}

export { establishSession as e };
//# sourceMappingURL=establish-session.mjs.map
