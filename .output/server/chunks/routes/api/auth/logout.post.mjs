import { d as defineEventHandler, m as readVerifiedSessionId, n as deleteSessionById, o as clearSessionCookie } from '../../../nitro/nitro.mjs';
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

const logout_post = defineEventHandler(async (event) => {
  const sid = readVerifiedSessionId(event);
  if (sid) {
    await deleteSessionById(sid);
  }
  clearSessionCookie(event);
  return { ok: true };
});

export { logout_post as default };
//# sourceMappingURL=logout.post.mjs.map
