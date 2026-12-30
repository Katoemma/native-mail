/**
 * Rendering pipeline for inbound email bodies.
 *
 * All sender-controlled HTML — whether it came from the wire (text/html) or
 * from our own Markdown renderer — passes through DOMPurify before it is
 * handed to v-html. Plain text never goes through here; callers escape it
 * themselves (see linkifyPlainText).
 */
import DOMPurify from 'dompurify'
import { marked } from 'marked'

// Configure the Markdown renderer once: GitHub-flavoured, line breaks matter.
marked.setOptions({ gfm: true, breaks: true, async: false })

const SANITIZE_OPTIONS = {
  // Layout-preserving tags/attrs stay allowed (tables, inline styles, img src,
  // background images) but nothing that executes code or escapes the document.
  FORBID_TAGS: [
    'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed',
    'form', 'input', 'button', 'select', 'textarea', 'link', 'meta', 'base',
  ],
  FORBID_ATTR: ['srcset', 'ping', 'srcdoc', 'formaction'],
  ALLOW_DATA_ATTR: false,
}

let hooksInstalled = false
function installHooks(): void {
  if (hooksInstalled || typeof window === 'undefined') return
  hooksInstalled = true

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof Element)) return

    if (node.tagName === 'A' && node.hasAttribute('href')) {
      const href = node.getAttribute('href') ?? ''
      // In-message fragment links must stay in-tab; javascript:/data: were stripped
      if (href.startsWith('#')) return
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }

    if (node.tagName === 'IMG') {
      node.setAttribute('loading', 'lazy')
      node.setAttribute('decoding', 'async')
      node.setAttribute('referrerpolicy', 'no-referrer')
    }
  })
}

/** Sanitize sender HTML for safe v-html insertion. */
export function sanitizeEmailHtml(html: string): string {
  if (typeof window === 'undefined') return ''
  installHooks()
  return DOMPurify.sanitize(html, SANITIZE_OPTIONS)
}

/** Render a text/markdown part to sanitized HTML. */
export function renderMarkdownBody(markdown: string): string {
  if (typeof window === 'undefined') return ''
  installHooks()
  return DOMPurify.sanitize(marked.parse(markdown) as string, SANITIZE_OPTIONS)
}

