/**
 * Rendering pipeline for inbound email bodies.
 *
 * All sender-controlled HTML passes through DOMPurify then CSS scoping before
 * it reaches v-html. Plain text is handled separately (see linkifyPlainText).
 *
 * CSS scoping strategy (same as Gmail / Outlook web):
 *   1. Allow <style> tags through DOMPurify — stripping them breaks styled
 *      transactional mail (cards, buttons, colors, layout).
 *   2. After sanitization, rewrite every CSS rule so its selector is prefixed
 *      with the message container class (.email-body), confining sender styles
 *      to the message pane and preventing leakage into the app UI.
 *   3. At-rules that apply globally (e.g. @font-face, @import) are dropped.
 *      Media queries and @keyframes are kept but their inner rules are scoped.
 */
import DOMPurify from 'dompurify'
import { marked } from 'marked'

marked.setOptions({ gfm: true, breaks: true, async: false })

/** Selector prefix applied to every sender rule. Must match the wrapper div's class. */
const SCOPE = '.email-body'

const SANITIZE_OPTIONS: Parameters<typeof DOMPurify.sanitize>[1] = {
  FORBID_TAGS: [
    // style is intentionally NOT here — we scope it instead of stripping it
    'script', 'iframe', 'frame', 'frameset', 'object', 'embed',
    'form', 'input', 'button', 'select', 'textarea', 'link', 'meta', 'base',
  ],
  FORBID_ATTR: ['srcset', 'ping', 'srcdoc', 'formaction'],
  ALLOW_DATA_ATTR: false,
  FORCE_BODY: true,
}

let hooksInstalled = false
function installHooks(): void {
  if (hooksInstalled || typeof window === 'undefined') return
  hooksInstalled = true

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof Element)) return

    if (node.tagName === 'A' && node.hasAttribute('href')) {
      const href = node.getAttribute('href') ?? ''
      if (href.startsWith('#')) return          // keep fragment links in-tab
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

// ---------------------------------------------------------------------------
// CSS scoping — prefix every rule's selector with SCOPE
// ---------------------------------------------------------------------------

/**
 * Walk a raw CSS string and prefix every selector with `scope`.
 * Handles:
 *   - Plain rules: .foo { }  →  .email-body .foo { }
 *   - @media / @supports blocks (recurse into inner rules)
 *   - @keyframes (kept as-is — no selector to scope)
 *   - @font-face / @import / @charset / @namespace — dropped (global leakage)
 *   - html/body selectors rewritten to the scope root itself
 */
function scopeCss(css: string, scope: string): string {
  // Remove CSS comments first so they don't confuse the parser
  css = css.replace(/\/\*[\s\S]*?\*\//g, '')

  const out: string[] = []
  let i = 0

  while (i < css.length) {
    // Skip whitespace
    while (i < css.length && /\s/.test(css[i])) i++
    if (i >= css.length) break

    if (css[i] === '@') {
      // At-rule — read the keyword
      const kw = css.slice(i).match(/^@([\w-]+)/)?.[1]?.toLowerCase() ?? ''

      if (kw === 'font-face' || kw === 'import' || kw === 'charset' || kw === 'namespace') {
        // Drop these — they affect the global document
        const semi = css.indexOf(';', i)
        const brace = css.indexOf('{', i)
        if (semi !== -1 && (brace === -1 || semi < brace)) {
          i = semi + 1
        }
        else if (brace !== -1) {
          i = skipBlock(css, brace) + 1
        }
        else {
          break
        }
        continue
      }

      if (kw === 'keyframes' || kw === '-webkit-keyframes' || kw === '-moz-keyframes') {
        // Keep keyframes intact — they don't have selectors to scope
        const brace = css.indexOf('{', i)
        if (brace === -1) break
        const end = skipBlock(css, brace)
        out.push(css.slice(i, end + 1))
        i = end + 1
        continue
      }

      // Drop sender dark-mode media queries — the email body is always light.
      // Keeping them would let the OS dark mode override the sender's light colors.
      if (kw === 'media') {
        const brace = css.indexOf('{', i)
        if (brace === -1) break
        const query = css.slice(i, brace).toLowerCase()
        const blockEnd = skipBlock(css, brace)
        if (query.includes('prefers-color-scheme') && query.includes('dark')) {
          // Drop this block entirely
          i = blockEnd + 1
          continue
        }
        // All other @media — scope inner rules and keep
        const atruleHeader = css.slice(i, brace + 1)
        const inner = css.slice(brace + 1, blockEnd)
        out.push(atruleHeader + scopeCss(inner, scope) + '}')
        i = blockEnd + 1
        continue
      }

      // @supports, @document, etc. — scope inner rules
      const brace = css.indexOf('{', i)
      if (brace === -1) break
      const atruleHeader = css.slice(i, brace + 1)
      const blockEnd = skipBlock(css, brace)
      const inner = css.slice(brace + 1, blockEnd)
      out.push(atruleHeader + scopeCss(inner, scope) + '}')
      i = blockEnd + 1
      continue
    }

    // Regular rule — read up to the opening brace
    const brace = css.indexOf('{', i)
    if (brace === -1) break
    const selPart = css.slice(i, brace).trim()
    const blockEnd = skipBlock(css, brace)
    const declarations = css.slice(brace, blockEnd + 1)

    // Scope each comma-separated selector
    const scoped = selPart
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => scopeSelector(s, scope))
      .join(', ')

    out.push(scoped + ' ' + declarations)
    i = blockEnd + 1
  }

  return out.join('\n')
}

/** Find the matching closing brace, honoring nesting. */
function skipBlock(css: string, openBrace: number): number {
  let depth = 0
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}') { depth--; if (depth === 0) return i }
  }
  return css.length - 1
}

/**
 * Prefix a single selector with scope, handling special cases:
 *   html / :root / body → scope itself (the wrapper div becomes the root)
 *   :root foo           → scope foo
 *   * (universal)       → scope *
 */
function scopeSelector(sel: string, scope: string): string {
  // Replace html/body/root references with the scope root.
  // Use word-boundary anchors and replace only once — do not chain replacements
  // that could match inside the already-substituted scope string.
  const isHtml  = /^html$/i.test(sel)
  const isBody  = /^body$/i.test(sel)
  const isRoot  = /^:root$/i.test(sel)

  if (isHtml || isBody || isRoot) return scope

  // Strip a leading html > / body > combinators so nested selectors also scope correctly
  sel = sel.replace(/^(?:html|body)\s*>\s*/i, '')

  if (sel.startsWith(scope)) return sel
  if (sel === '*') return `${scope} *`
  return `${scope} ${sel}`
}

/**
 * Scan the sanitized HTML, extract every <style> block, scope its CSS,
 * and return a single string with scoped <style> tags + the remaining HTML.
 */
function scopeEmailStyles(html: string, scope: string): string {
  if (!html.includes('<style')) return html

  const stylePattern = /<style[^>]*>([\s\S]*?)<\/style>/gi
  const collectedStyles: string[] = []

  const stripped = html.replace(stylePattern, (_, content: string) => {
    const scoped = scopeCss(content, scope)
    if (scoped.trim()) collectedStyles.push(scoped)
    return ''           // remove inline <style> from body HTML
  })

  if (!collectedStyles.length) return stripped

  // Re-inject as a single scoped <style> at the top
  return `<style>${collectedStyles.join('\n')}</style>${stripped}`
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Sanitize and CSS-scope sender HTML for safe v-html insertion. */
export function sanitizeEmailHtml(html: string): string {
  if (typeof window === 'undefined') return ''
  installHooks()
  const sanitized = DOMPurify.sanitize(html, SANITIZE_OPTIONS)
  return scopeEmailStyles(sanitized, SCOPE)
}

/** Render a text/markdown part to sanitized HTML. */
export function renderMarkdownBody(markdown: string): string {
  if (typeof window === 'undefined') return ''
  installHooks()
  // Markdown output never contains <style>; plain sanitize suffices
  return DOMPurify.sanitize(marked.parse(markdown) as string, {
    ...SANITIZE_OPTIONS,
    FORBID_TAGS: [...(SANITIZE_OPTIONS.FORBID_TAGS as string[]), 'style'],
  })
}
