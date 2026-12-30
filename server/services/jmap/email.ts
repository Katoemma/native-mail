import type { JmapSession, MailMessage, MailMessageFull, MailAttachment } from '../../../shared/types'
import { JmapClient } from './client'
import { buildClientDownloadUrl, downloadAttachment } from './attachment'

// ---------------------------------------------------------------------------
// Internal JMAP shapes
// ---------------------------------------------------------------------------
interface JmapAddress { name?: string; email: string }

interface JmapEmailList {
  id: string
  threadId: string
  mailboxIds: Record<string, boolean>
  keywords: Record<string, boolean>
  receivedAt: string | null
  sentAt: string | null
  size: number
  from: JmapAddress[] | null
  to: JmapAddress[] | null
  cc: JmapAddress[] | null
  replyTo: JmapAddress[] | null
  subject: string | null
  preview: string | null
  hasAttachment: boolean
}

interface JmapBodyPart {
  partId?: string
  blobId?: string
  size?: number
  name?: string
  type?: string
  charset?: string
  disposition?: string
  cid?: string
  language?: string[]
  location?: string
  subParts?: JmapBodyPart[]
}

interface JmapEmailFull extends JmapEmailList {
  bodyStructure: JmapBodyPart | null
  bodyValues: Record<string, { value: string; isEncodingProblem?: boolean; isTruncated?: boolean }>
  htmlBody: JmapBodyPart[] | null
  textBody: JmapBodyPart[] | null
  attachments: JmapBodyPart[] | null
  headers: Array<{ name: string; value: string }> | null
}

// ---------------------------------------------------------------------------
// Properties used for list view (lightweight)
// ---------------------------------------------------------------------------
const LIST_PROPERTIES = [
  'id', 'threadId', 'mailboxIds', 'keywords',
  'receivedAt', 'sentAt', 'size',
  'from', 'to', 'cc', 'replyTo',
  'subject', 'preview', 'hasAttachment',
]

// ---------------------------------------------------------------------------
// Normalise helpers
// ---------------------------------------------------------------------------
function normaliseAddress(a: JmapAddress) {
  return { name: a.name, email: a.email }
}

function normaliseList(raw: JmapEmailList): MailMessage {
  return {
    id: raw.id,
    threadId: raw.threadId,
    mailboxIds: raw.mailboxIds ?? {},
    keywords: raw.keywords ?? {},
    receivedAt: raw.receivedAt ?? null,
    sentAt: raw.sentAt ?? null,
    size: raw.size ?? 0,
    from: (raw.from ?? []).map(normaliseAddress),
    to: (raw.to ?? []).map(normaliseAddress),
    cc: (raw.cc ?? []).map(normaliseAddress),
    replyTo: (raw.replyTo ?? []).map(normaliseAddress),
    subject: raw.subject ?? '(no subject)',
    preview: raw.preview ?? '',
    hasAttachment: raw.hasAttachment ?? false,
    isRead: '$seen' in (raw.keywords ?? {}),
    isStarred: '$flagged' in (raw.keywords ?? {}),
  }
}

// ---------------------------------------------------------------------------
// Body structure traversal — supports every inbound MIME layout
//
// Emails arrive as arbitrarily nested MIME trees:
//   multipart/alternative  → pick the richest renderable leaf
//   multipart/mixed        → text leaves + attachments
//   multipart/related      → text leaf + cid:-referenced inline images
//   message/rfc822         → forwarded message nested as sub-parts
//
// We walk the whole bodyStructure tree, collect every leaf, and select bodies
// by MIME type rather than trusting htmlBody[0] / textBody[0].
// ---------------------------------------------------------------------------

interface BodyLeaf {
  type: string
  partId?: string
  blobId?: string
  cid?: string
  name?: string
  disposition?: string
  charset?: string
  size?: number
}

interface BodyContext {
  bodyValues: Record<string, { value: string; isTruncated?: boolean }>
  accessToken?: string
  jmapSession?: JmapSession
}

/** Depth-first walk collecting every non-container leaf part. */
function collectBodyLeaves(part: JmapBodyPart | null | undefined, out: BodyLeaf[]): void {
  if (!part) return
  const type = (part.type ?? '').toLowerCase()

  if (part.subParts?.length) {
    for (const sub of part.subParts) collectBodyLeaves(sub, out)
    // Containers (multipart/*, message/*) carry no body of their own
    if (type.startsWith('multipart/') || type.startsWith('message/')) return
  }

  if (!type && !part.partId && !part.blobId) return
  out.push({
    type,
    partId: part.partId,
    blobId: part.blobId,
    cid: part.cid,
    name: part.name,
    disposition: part.disposition,
    charset: part.charset,
    size: part.size,
  })
}

/** Bare cid value — senders may emit cid:<id> or cid:<id@host>. */
function normalizeCid(cid: string): string {
  return cid.replace(/^<|>$/g, '').trim().toLowerCase()
}

/**
 * Resolve a leaf's decoded text. bodyValues entries can be truncated by
 * maxBodyValueBytes; when they are (and the blob is addressable), fetch the
 * full body straight from the server's blob store.
 */
async function resolveLeafValue(leaf: BodyLeaf, ctx: BodyContext): Promise<string | null> {
  if (!leaf.partId) return null
  const entry = ctx.bodyValues[leaf.partId]
  if (!entry?.value) return null

  const completeWithoutBlob
    = !entry.isTruncated
      || entry.value.length >= (leaf.size ?? Number.POSITIVE_INFINITY)
  if (completeWithoutBlob) return entry.value

  // Truncated — best-effort full fetch via the blob endpoint
  if (!leaf.blobId || !ctx.accessToken || !ctx.jmapSession) return entry.value
  if ((leaf.size ?? 0) > 10 * 1024 * 1024) return entry.value

  try {
    const { data } = await downloadAttachment(
      ctx.accessToken,
      ctx.jmapSession,
      leaf.blobId,
      leaf.name ?? 'body',
    )
    const charset = (leaf.charset ?? '').toLowerCase()
    const decodable = ['utf-8', 'utf8', 'us-ascii', 'ascii', 'iso-8859-1', 'latin1']
    return data.toString(decodable.includes(charset) ? charset : 'utf-8')
  }
  catch {
    return entry.value
  }
}

/** Point cid: references at our authenticated blob proxy so inline images render. */
function rewriteCidImages(html: string, cidMap: Map<string, string>): string {
  return html.replace(
    /(src|background)\s*=\s*["']cid:([^"']+)["']/gi,
    (match, attr: string, cid: string) => {
      const url = cidMap.get(normalizeCid(cid))
      return url ? `${attr}="${url}"` : match
    },
  )
}

/** Await all candidate leaves, then keep the longest non-empty value per role. */
async function pickBestLeafValue(candidates: BodyLeaf[], ctx: BodyContext): Promise<string | null> {
  if (!candidates.length) return null
  const values = await Promise.all(candidates.map(l => resolveLeafValue(l, ctx)))
  const present = values.filter((v): v is string => !!v && v.trim().length > 0)
  if (!present.length) return null
  return present.reduce((a, b) => (b.length > a.length ? b : a))
}

async function normaliseFull(
  raw: JmapEmailFull,
  opts?: { accessToken?: string; jmapSession?: JmapSession },
): Promise<MailMessageFull> {
  const base = normaliseList(raw)

  // --- Body extraction ---
  const leaves: BodyLeaf[] = []
  collectBodyLeaves(raw.bodyStructure, leaves)

  // Some servers omit bodyStructure; fall back to the typed body part arrays
  if (!leaves.length) {
    for (const part of [...(raw.textBody ?? []), ...(raw.htmlBody ?? [])]) {
      collectBodyLeaves(part, leaves)
    }
  }

  const bodyCtx: BodyContext = {
    bodyValues: raw.bodyValues ?? {},
    accessToken: opts?.accessToken,
    jmapSession: opts?.jmapSession,
  }

  // Only body-like parts — never render an attachment part as the message
  const bodyLeaves = leaves.filter(l => !l.disposition || l.disposition === 'inline')

  let htmlBody: string | null = null
  let textBody: string | null = null
  let markdownBody: string | null = null
  ;([htmlBody, textBody, markdownBody] = await Promise.all([
    pickBestLeafValue(bodyLeaves.filter(l => l.type === 'text/html'), bodyCtx),
    pickBestLeafValue(bodyLeaves.filter(l => l.type === 'text/plain'), bodyCtx),
    pickBestLeafValue(
      bodyLeaves.filter(l => l.type === 'text/markdown' || l.type === 'text/x-markdown'),
      bodyCtx,
    ),
  ]))

  // Last resort for servers that return neither bodyStructure nor typed arrays:
  // take whatever decoded values exist.
  if (!textBody && !htmlBody && !markdownBody) {
    for (const val of Object.values(raw.bodyValues ?? {})) {
      if (val?.value) {
        if (!textBody) textBody = val.value
        if (!htmlBody && /<\/?[a-z][\s\S]*>/i.test(val.value)) htmlBody = val.value
      }
    }
  }

  // --- Inline images (multipart/related) ---
  let renderedHtml: string | null = htmlBody
  if (renderedHtml) {
    const cidMap = new Map<string, string>()
    for (const leaf of leaves) {
      if (leaf.cid && leaf.blobId && leaf.type.startsWith('image/')) {
        const url = buildClientDownloadUrl(leaf.blobId, leaf.name ?? 'inline-image')
        cidMap.set(normalizeCid(leaf.cid), `${url}&inline=1`)
      }
    }
    if (cidMap.size) renderedHtml = rewriteCidImages(renderedHtml, cidMap)
  }

  // --- Attachments ---
  const attachments: MailAttachment[] = (raw.attachments ?? [])
    .filter(p => p.blobId && p.disposition !== 'inline')
    .map(p => ({
      blobId: p.blobId!,
      name: p.name ?? 'attachment',
      type: p.type ?? 'application/octet-stream',
      size: p.size ?? 0,
      downloadUrl: buildClientDownloadUrl(p.blobId!, p.name ?? 'attachment'),
    }))

  // --- Headers ---
  const headers: Record<string, string> = {}
  for (const h of raw.headers ?? []) {
    headers[h.name.toLowerCase()] = h.value.trim()
  }

  return {
    ...base,
    htmlBody: renderedHtml,
    textBody,
    markdownBody,
    attachments,
    headers,
    inReplyTo:  headers['in-reply-to']  ?? null,
    messageId:  headers['message-id']   ?? null,
    references: headers['references']   ?? null,
  }
}

// ---------------------------------------------------------------------------
// Public service functions
// ---------------------------------------------------------------------------

export type EmailQueryFilter =
  | { inMailbox: string }
  | { hasKeyword: string }

export async function queryEmails(
  client: JmapClient,
  accountId: string,
  filter: EmailQueryFilter | string,
  position = 0,
  limit = 20,
): Promise<{ ids: string[]; total: number; queryState: string }> {
  // Back-compat: plain mailbox id string
  const jmapFilter: EmailQueryFilter =
    typeof filter === 'string' ? { inMailbox: filter } : filter

  const response = await client.request([
    [
      'Email/query',
      {
        accountId,
        filter: jmapFilter,
        sort: [{ property: 'receivedAt', isAscending: false }],
        position,
        limit,
        calculateTotal: true,
      },
      'email-query',
    ],
  ])
  const args = client.getResponse<{ ids: string[]; total: number; queryState: string }>(
    response, 'email-query',
  )
  return { ids: args.ids ?? [], total: args.total ?? 0, queryState: args.queryState ?? '' }
}

export async function getEmailList(
  client: JmapClient,
  accountId: string,
  ids: string[],
): Promise<{ emails: MailMessage[]; state: string }> {
  // Always call Email/get (even with empty ids) so we get the account-wide
  // `state` token needed for Email/changes push sync.
  const response = await client.request([
    [
      'Email/get',
      { accountId, ids, properties: LIST_PROPERTIES },
      'email-list',
    ],
  ])
  const args = client.getResponse<{ list: JmapEmailList[]; state: string }>(response, 'email-list')
  return {
    emails: (args.list ?? []).map(normaliseList),
    state:  args.state ?? '',
  }
}

export async function getEmailFull(
  client: JmapClient,
  accountId: string,
  id: string,
  opts?: { accessToken?: string; jmapSession?: JmapSession },
): Promise<MailMessageFull> {
  const response = await client.request([
    [
      'Email/get',
      {
        accountId,
        ids: [id],
        properties: [
          ...LIST_PROPERTIES,
          'bodyStructure', 'bodyValues', 'htmlBody', 'textBody', 'attachments', 'headers',
        ],
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
        maxBodyValueBytes: 1024 * 1024,
      },
      'email-full',
    ],
  ])
  const args = client.getResponse<{ list: JmapEmailFull[] }>(response, 'email-full')
  const raw = args.list?.[0]
  if (!raw) throw new Error(`Email ${id} not found`)

  return normaliseFull(raw, opts)
}

export async function setEmailKeyword(
  client: JmapClient,
  accountId: string,
  id: string,
  keyword: string,
  value: boolean | null,
): Promise<void> {
  await client.request([
    [
      'Email/set',
      {
        accountId,
        update: { [id]: { [`keywords/${keyword}`]: value } },
      },
      'kw-set',
    ],
  ])
}

export async function moveEmail(
  client: JmapClient,
  accountId: string,
  id: string,
  mailboxId: string,
): Promise<void> {
  await client.request([
    [
      'Email/set',
      {
        accountId,
        update: { [id]: { mailboxIds: { [mailboxId]: true } } },
      },
      'move',
    ],
  ])
}

export async function destroyEmail(
  client: JmapClient,
  accountId: string,
  id: string,
): Promise<void> {
  await client.request([
    ['Email/set', { accountId, destroy: [id] }, 'destroy'],
  ])
}

export async function createDraft(
  client: JmapClient,
  accountId: string,
  draftsMailboxId: string,
  draft: {
    from: JmapAddress                 // required — must be the user's real identity email
    to: JmapAddress[]
    cc?: JmapAddress[]
    bcc?: JmapAddress[]
    subject: string
    textBody?: string
    htmlBody?: string
    attachments?: Array<{ blobId: string; name: string; type: string; size?: number }>
    inReplyToEmailId?: string
    references?: string
    inReplyTo?: string
  },
): Promise<string> {
  // Build bodyValues and bodyStructure correctly.
  //
  // Rules:
  //  - Plain text only  → bodyStructure type = "text/plain", partId = "1"
  //  - HTML only        → bodyStructure type = "text/html",  partId = "1"
  //  - Both             → multipart/alternative with two subParts
  //  - With attachments → wrap the above in multipart/mixed
  //
  // Attachment parts MUST include type + name + disposition (RFC 8621).
  // Without type, servers may emit the blob as raw body text (garbled JFIF).

  const bodyValues: Record<string, { value: string; charset?: string }> = {}
  let innerStructure: JmapBodyPart

  if (draft.htmlBody && draft.textBody) {
    bodyValues['1'] = { value: draft.textBody, charset: 'utf-8' }
    bodyValues['2'] = { value: draft.htmlBody, charset: 'utf-8' }
    innerStructure = {
      type: 'multipart/alternative',
      subParts: [
        { partId: '1', type: 'text/plain' },
        { partId: '2', type: 'text/html' },
      ],
    }
  }
  else if (draft.htmlBody) {
    bodyValues['1'] = { value: draft.htmlBody, charset: 'utf-8' }
    innerStructure = { partId: '1', type: 'text/html' }
  }
  else {
    // Plain text (default) — always populate even if body is empty
    const text = draft.textBody ?? ''
    bodyValues['1'] = { value: text, charset: 'utf-8' }
    innerStructure = { partId: '1', type: 'text/plain' }
  }

  // Wrap in multipart/mixed if there are attachments
  const attachmentParts: JmapBodyPart[] = (draft.attachments ?? []).map(att => ({
    blobId: att.blobId,
    type: att.type || 'application/octet-stream',
    name: att.name,
    disposition: 'attachment',
    ...(typeof att.size === 'number' ? { size: att.size } : {}),
  }))

  const bodyStructure: JmapBodyPart = attachmentParts.length
    ? {
        type: 'multipart/mixed',
        subParts: [innerStructure, ...attachmentParts],
      }
    : innerStructure

  const emailCreate: Record<string, unknown> = {
    mailboxIds: { [draftsMailboxId]: true },
    keywords:   { $draft: true },
    from:       [{ name: draft.from.name, email: draft.from.email }],
    to:         draft.to,
    cc:         draft.cc ?? [],
    bcc:        draft.bcc ?? [],
    subject:    draft.subject,
    bodyValues,
    bodyStructure,
  }

  if (draft.references) emailCreate['header:References:asText'] = draft.references
  if (draft.inReplyTo)  emailCreate['header:In-Reply-To:asText'] = draft.inReplyTo
  // NOTE: do NOT set emailCreate.threadId — it is read-only in JMAP.
  // Stalwart assigns the thread automatically by matching In-Reply-To / References headers.

  const response = await client.request([
    [
      'Email/set',
      { accountId, create: { draft: emailCreate } },
      'create-draft',
    ],
  ])
  const args = client.getResponse<{
    created: Record<string, { id: string }>
    notCreated?: Record<string, { type: string; description?: string }>
  }>(response, 'create-draft')

  // Surface JMAP creation errors explicitly
  if (args.notCreated?.draft) {
    const err = args.notCreated.draft
    throw new Error(`Draft creation failed: ${err.type} — ${err.description ?? ''}`)
  }

  const created = args.created?.draft
  if (!created?.id) throw new Error('Draft creation failed: no id returned')
  return created.id
}

export async function updateDraft(
  client: JmapClient,
  accountId: string,
  emailId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await client.request([
    ['Email/set', { accountId, update: { [emailId]: patch } }, 'update-draft'],
  ])
}

export async function getEmailChanges(
  client: JmapClient,
  accountId: string,
  sinceState: string,
): Promise<{
  oldState: string
  created: string[]
  updated: string[]
  destroyed: string[]
  newState: string
  hasMoreChanges: boolean
}> {
  const response = await client.request([
    ['Email/changes', { accountId, sinceState, maxChanges: 100 }, 'email-changes'],
  ])
  const args = client.getResponse<{
    oldState: string
    created: string[]
    updated: string[]
    destroyed: string[]
    newState: string
    hasMoreChanges: boolean
  }>(response, 'email-changes')
  return args
}

