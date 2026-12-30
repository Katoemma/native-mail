/**
 * POST /api/auth/login
 *
 * Email + password on our form. The BFF forwards them to Stalwart
 * POST /api/auth, exchanges the authorization code, and creates an
 * isolated server-side session bound to a new signed cookie.
 * The password is never stored.
 */
import { loginWithPassword } from '../../services/stalwart/oauth'
import { establishSession } from '../../utils/establish-session'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const body = await readBody<{ email?: string; password?: string; otp?: string }>(event)

  const email = (body?.email ?? '').trim()
  const password = body?.password ?? ''
  const otp = (body?.otp ?? '').trim()

  if (!email || !password) {
    throw createError({ statusCode: 400, statusMessage: 'Email and password are required' })
  }

  let result
  try {
    result = await loginWithPassword({
      baseUrl: config.jmapBaseUrl,
      clientId: config.oauthClientId,
      clientSecret: config.oauthClientSecret,
      redirectUri: config.oauthRedirectUri,
      scope: config.oauthScope,
      email,
      password,
      mfaToken: otp || undefined,
    })
  }
  catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[auth/login] Upstream login error:', message)
    throw createError({
      statusCode: 502,
      statusMessage: message && message.length < 180
        ? `Mail server sign-in error: ${message}`
        : 'Could not reach the mail server',
    })
  }

  if (result.kind === 'mfa') {
    throw createError({
      statusCode: 401,
      statusMessage: 'Enter the code from your authenticator app',
      data: { code: 'mfa_required' },
    })
  }

  if (result.kind === 'misconfigured') {
    throw createError({
      statusCode: 502,
      statusMessage: result.reason,
    })
  }

  if (result.kind === 'invalid') {
    throw createError({
      statusCode: 401,
      statusMessage: 'Invalid email or password',
    })
  }

  await establishSession(event, result.tokens, email)
  return { ok: true }
})