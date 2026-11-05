import { defineStore } from 'pinia'

interface SessionState {
  username: string | null
  displayName: string | null
  email: string | null
  loggedIn: boolean
  loading: boolean
  error: string | null
  /** True once the first fetchSession() has completed, regardless of outcome */
  initialized: boolean
}

export const useSessionStore = defineStore('session', {
  state: (): SessionState => ({
    username: null,
    displayName: null,
    email: null,
    loggedIn: false,
    loading: false,
    error: null,
    initialized: false,
  }),

  actions: {
    /**
     * Signs in with the mailbox email and password.
     * Credentials go to our server, which exchanges them with Stalwart.
     * The password is not kept in the session.
     */
    async login(email: string, password: string, otp?: string) {
      this.loading = true
      this.error = null
      try {
        await $fetch('/api/auth/login', {
          method: 'POST',
          body: { email, password, otp: otp || undefined },
        })
        await this.fetchSession()
        if (!this.loggedIn) {
          this.error = 'Signed in, but the session could not be loaded'
          return 'error' as const
        }
        await navigateTo('/mail/inbox')
        return 'ok' as const
      }
      catch (err: unknown) {
        const body = (err as { data?: { code?: string; statusMessage?: string; data?: { code?: string } } })?.data
        const code = body?.data?.code ?? body?.code
        const message = body?.statusMessage
          ?? (err as { statusMessage?: string })?.statusMessage
          ?? 'Sign-in failed'
        if (code === 'mfa_required') {
          this.error = message
          return 'mfa' as const
        }
        this.error = message
        this.loggedIn = false
        return 'error' as const
      }
      finally {
        this.loading = false
      }
    },

    async logout() {
      // Drop Stalwart push subscription before clearing the session cookie
      await teardownWebPush().catch(() => {})
      await $fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})
      this.$reset()
      await navigateTo('/login')
    },

    /** Rehydrates from the server-side session cookie on app boot. */
    async fetchSession() {
      this.loading = true
      try {
        const res = await $fetch<{ username: string; displayName: string; email: string }>(
          '/api/session',
        )
        this.username    = res.username
        this.displayName = res.displayName
        this.email       = res.email
        this.loggedIn    = true
      }
      catch {
        this.loggedIn = false
      }
      finally {
        this.loading     = false
        this.initialized = true
      }
    },
  },
})
