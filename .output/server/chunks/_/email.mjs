import { b as buildClientDownloadUrl, d as downloadAttachment } from './attachment.mjs';

const LIST_PROPERTIES = [
  "id",
  "threadId",
  "mailboxIds",
  "keywords",
  "receivedAt",
  "sentAt",
  "size",
  "from",
  "to",
  "cc",
  "replyTo",
  "subject",
  "preview",
  "hasAttachment"
];
function normaliseAddress(a) {
  return { name: a.name, email: a.email };
}
function normaliseList(raw) {
  var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n;
  return {
    id: raw.id,
    threadId: raw.threadId,
    mailboxIds: (_a = raw.mailboxIds) != null ? _a : {},
    keywords: (_b = raw.keywords) != null ? _b : {},
    receivedAt: (_c = raw.receivedAt) != null ? _c : null,
    sentAt: (_d = raw.sentAt) != null ? _d : null,
    size: (_e = raw.size) != null ? _e : 0,
    from: ((_f = raw.from) != null ? _f : []).map(normaliseAddress),
    to: ((_g = raw.to) != null ? _g : []).map(normaliseAddress),
    cc: ((_h = raw.cc) != null ? _h : []).map(normaliseAddress),
    replyTo: ((_i = raw.replyTo) != null ? _i : []).map(normaliseAddress),
    subject: (_j = raw.subject) != null ? _j : "(no subject)",
    preview: (_k = raw.preview) != null ? _k : "",
    hasAttachment: (_l = raw.hasAttachment) != null ? _l : false,
    isRead: "$seen" in ((_m = raw.keywords) != null ? _m : {}),
    isStarred: "$flagged" in ((_n = raw.keywords) != null ? _n : {})
  };
}
function collectBodyLeaves(part, out) {
  var _a, _b;
  if (!part) return;
  const type = ((_a = part.type) != null ? _a : "").toLowerCase();
  if ((_b = part.subParts) == null ? void 0 : _b.length) {
    for (const sub of part.subParts) collectBodyLeaves(sub, out);
    if (type.startsWith("multipart/") || type.startsWith("message/")) return;
  }
  if (!type && !part.partId && !part.blobId) return;
  out.push({
    type,
    partId: part.partId,
    blobId: part.blobId,
    cid: part.cid,
    name: part.name,
    disposition: part.disposition,
    charset: part.charset,
    size: part.size
  });
}
function normalizeCid(cid) {
  return cid.replace(/^<|>$/g, "").trim().toLowerCase();
}
async function resolveLeafValue(leaf, ctx) {
  var _a, _b, _c, _d;
  if (!leaf.partId) return null;
  const entry = ctx.bodyValues[leaf.partId];
  if (!(entry == null ? void 0 : entry.value)) return null;
  const completeWithoutBlob = !entry.isTruncated || entry.value.length >= ((_a = leaf.size) != null ? _a : Number.POSITIVE_INFINITY);
  if (completeWithoutBlob) return entry.value;
  if (!leaf.blobId || !ctx.accessToken || !ctx.jmapSession) return entry.value;
  if (((_b = leaf.size) != null ? _b : 0) > 10 * 1024 * 1024) return entry.value;
  try {
    const { data } = await downloadAttachment(
      ctx.accessToken,
      ctx.jmapSession,
      leaf.blobId,
      (_c = leaf.name) != null ? _c : "body"
    );
    const charset = ((_d = leaf.charset) != null ? _d : "").toLowerCase();
    const decodable = ["utf-8", "utf8", "us-ascii", "ascii", "iso-8859-1", "latin1"];
    return data.toString(decodable.includes(charset) ? charset : "utf-8");
  } catch {
    return entry.value;
  }
}
function rewriteCidImages(html, cidMap) {
  return html.replace(
    /(src|background)\s*=\s*["']cid:([^"']+)["']/gi,
    (match, attr, cid) => {
      const url = cidMap.get(normalizeCid(cid));
      return url ? `${attr}="${url}"` : match;
    }
  );
}
async function pickBestLeafValue(candidates, ctx) {
  if (!candidates.length) return null;
  const values = await Promise.all(candidates.map((l) => resolveLeafValue(l, ctx)));
  const present = values.filter((v) => !!v && v.trim().length > 0);
  if (!present.length) return null;
  return present.reduce((a, b) => b.length > a.length ? b : a);
}
async function normaliseFull(raw, opts) {
  var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j;
  const base = normaliseList(raw);
  const leaves = [];
  collectBodyLeaves(raw.bodyStructure, leaves);
  if (!leaves.length) {
    for (const part of [...(_a = raw.textBody) != null ? _a : [], ...(_b = raw.htmlBody) != null ? _b : []]) {
      collectBodyLeaves(part, leaves);
    }
  }
  const bodyCtx = {
    bodyValues: (_c = raw.bodyValues) != null ? _c : {},
    accessToken: opts == null ? void 0 : opts.accessToken,
    jmapSession: opts == null ? void 0 : opts.jmapSession
  };
  const bodyLeaves = leaves.filter((l) => !l.disposition || l.disposition === "inline");
  let htmlBody = null;
  let textBody = null;
  let markdownBody = null;
  [htmlBody, textBody, markdownBody] = await Promise.all([
    pickBestLeafValue(bodyLeaves.filter((l) => l.type === "text/html"), bodyCtx),
    pickBestLeafValue(bodyLeaves.filter((l) => l.type === "text/plain"), bodyCtx),
    pickBestLeafValue(
      bodyLeaves.filter((l) => l.type === "text/markdown" || l.type === "text/x-markdown"),
      bodyCtx
    )
  ]);
  if (!textBody && !htmlBody && !markdownBody) {
    for (const val of Object.values((_d = raw.bodyValues) != null ? _d : {})) {
      if (val == null ? void 0 : val.value) {
        if (!textBody) textBody = val.value;
        if (!htmlBody && /<\/?[a-z][\s\S]*>/i.test(val.value)) htmlBody = val.value;
      }
    }
  }
  let renderedHtml = htmlBody;
  if (renderedHtml) {
    const cidMap = /* @__PURE__ */ new Map();
    for (const leaf of leaves) {
      if (leaf.cid && leaf.blobId && leaf.type.startsWith("image/")) {
        const url = buildClientDownloadUrl(leaf.blobId, (_e = leaf.name) != null ? _e : "inline-image");
        cidMap.set(normalizeCid(leaf.cid), `${url}&inline=1`);
      }
    }
    if (cidMap.size) renderedHtml = rewriteCidImages(renderedHtml, cidMap);
  }
  const attachments = ((_f = raw.attachments) != null ? _f : []).filter((p) => p.blobId && p.disposition !== "inline").map((p) => {
    var _a2, _b2, _c2, _d2;
    return {
      blobId: p.blobId,
      name: (_a2 = p.name) != null ? _a2 : "attachment",
      type: (_b2 = p.type) != null ? _b2 : "application/octet-stream",
      size: (_c2 = p.size) != null ? _c2 : 0,
      downloadUrl: buildClientDownloadUrl(p.blobId, (_d2 = p.name) != null ? _d2 : "attachment")
    };
  });
  const headers = {};
  for (const h of (_g = raw.headers) != null ? _g : []) {
    headers[h.name.toLowerCase()] = h.value.trim();
  }
  return {
    ...base,
    htmlBody: renderedHtml,
    textBody,
    markdownBody,
    attachments,
    headers,
    inReplyTo: (_h = headers["in-reply-to"]) != null ? _h : null,
    messageId: (_i = headers["message-id"]) != null ? _i : null,
    references: (_j = headers["references"]) != null ? _j : null
  };
}
async function queryEmails(client, accountId, filter, position = 0, limit = 20) {
  var _a, _b, _c;
  const jmapFilter = typeof filter === "string" ? { inMailbox: filter } : filter;
  const response = await client.request([
    [
      "Email/query",
      {
        accountId,
        filter: jmapFilter,
        sort: [{ property: "receivedAt", isAscending: false }],
        position,
        limit,
        calculateTotal: true
      },
      "email-query"
    ]
  ]);
  const args = client.getResponse(
    response,
    "email-query"
  );
  return { ids: (_a = args.ids) != null ? _a : [], total: (_b = args.total) != null ? _b : 0, queryState: (_c = args.queryState) != null ? _c : "" };
}
async function getEmailList(client, accountId, ids) {
  var _a, _b;
  const response = await client.request([
    [
      "Email/get",
      { accountId, ids, properties: LIST_PROPERTIES },
      "email-list"
    ]
  ]);
  const args = client.getResponse(response, "email-list");
  return {
    emails: ((_a = args.list) != null ? _a : []).map(normaliseList),
    state: (_b = args.state) != null ? _b : ""
  };
}
async function getEmailFull(client, accountId, id, opts) {
  var _a;
  const response = await client.request([
    [
      "Email/get",
      {
        accountId,
        ids: [id],
        properties: [
          ...LIST_PROPERTIES,
          "bodyStructure",
          "bodyValues",
          "htmlBody",
          "textBody",
          "attachments",
          "headers"
        ],
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
        maxBodyValueBytes: 1024 * 1024
      },
      "email-full"
    ]
  ]);
  const args = client.getResponse(response, "email-full");
  const raw = (_a = args.list) == null ? void 0 : _a[0];
  if (!raw) throw new Error(`Email ${id} not found`);
  return normaliseFull(raw, opts);
}
async function setEmailKeyword(client, accountId, id, keyword, value) {
  await client.request([
    [
      "Email/set",
      {
        accountId,
        update: { [id]: { [`keywords/${keyword}`]: value } }
      },
      "kw-set"
    ]
  ]);
}
async function moveEmail(client, accountId, id, mailboxId) {
  await client.request([
    [
      "Email/set",
      {
        accountId,
        update: { [id]: { mailboxIds: { [mailboxId]: true } } }
      },
      "move"
    ]
  ]);
}
async function destroyEmail(client, accountId, id) {
  await client.request([
    ["Email/set", { accountId, destroy: [id] }, "destroy"]
  ]);
}
async function createDraft(client, accountId, draftsMailboxId, draft) {
  var _a, _b, _c, _d, _e, _f, _g;
  const bodyValues = {};
  let innerStructure;
  if (draft.htmlBody && draft.textBody) {
    bodyValues["1"] = { value: draft.textBody, charset: "utf-8" };
    bodyValues["2"] = { value: draft.htmlBody, charset: "utf-8" };
    innerStructure = {
      type: "multipart/alternative",
      subParts: [
        { partId: "1", type: "text/plain" },
        { partId: "2", type: "text/html" }
      ]
    };
  } else if (draft.htmlBody) {
    bodyValues["1"] = { value: draft.htmlBody, charset: "utf-8" };
    innerStructure = { partId: "1", type: "text/html" };
  } else {
    const text = (_a = draft.textBody) != null ? _a : "";
    bodyValues["1"] = { value: text, charset: "utf-8" };
    innerStructure = { partId: "1", type: "text/plain" };
  }
  const attachmentParts = ((_b = draft.attachments) != null ? _b : []).map((att) => ({
    blobId: att.blobId,
    type: att.type || "application/octet-stream",
    name: att.name,
    disposition: "attachment",
    ...typeof att.size === "number" ? { size: att.size } : {}
  }));
  const bodyStructure = attachmentParts.length ? {
    type: "multipart/mixed",
    subParts: [innerStructure, ...attachmentParts]
  } : innerStructure;
  const emailCreate = {
    mailboxIds: { [draftsMailboxId]: true },
    keywords: { $draft: true },
    from: [{ name: draft.from.name, email: draft.from.email }],
    to: draft.to,
    cc: (_c = draft.cc) != null ? _c : [],
    bcc: (_d = draft.bcc) != null ? _d : [],
    subject: draft.subject,
    bodyValues,
    bodyStructure
  };
  if (draft.references) emailCreate["header:References:asText"] = draft.references;
  if (draft.inReplyTo) emailCreate["header:In-Reply-To:asText"] = draft.inReplyTo;
  const response = await client.request([
    [
      "Email/set",
      { accountId, create: { draft: emailCreate } },
      "create-draft"
    ]
  ]);
  const args = client.getResponse(response, "create-draft");
  if ((_e = args.notCreated) == null ? void 0 : _e.draft) {
    const err = args.notCreated.draft;
    throw new Error(`Draft creation failed: ${err.type} \u2014 ${(_f = err.description) != null ? _f : ""}`);
  }
  const created = (_g = args.created) == null ? void 0 : _g.draft;
  if (!(created == null ? void 0 : created.id)) throw new Error("Draft creation failed: no id returned");
  return created.id;
}
async function updateDraft(client, accountId, emailId, patch) {
  await client.request([
    ["Email/set", { accountId, update: { [emailId]: patch } }, "update-draft"]
  ]);
}
async function getEmailChanges(client, accountId, sinceState) {
  const response = await client.request([
    ["Email/changes", { accountId, sinceState, maxChanges: 100 }, "email-changes"]
  ]);
  const args = client.getResponse(response, "email-changes");
  return args;
}

export { getEmailChanges as a, getEmailList as b, createDraft as c, destroyEmail as d, getEmailFull as g, moveEmail as m, queryEmails as q, setEmailKeyword as s, updateDraft as u };
//# sourceMappingURL=email.mjs.map
